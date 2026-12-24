//! One player's WebSocket: authenticate with the first frame, then relay commands up and frames down.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use futures_util::{Sink, SinkExt as _, Stream, StreamExt as _};
use gc_protocol::{ClientMsg, ClientVersion, CloseReason, MAX_CLIENT_FRAME_BYTES, ServerMsg};
use serde_json::Value;
use tokio::time::{Instant, timeout};
use tracing::debug;

use super::{ApiError, App};
use crate::actor::Handle;
use crate::clock::system_millis;
use crate::inbox::{Connection, Denied};
use crate::version::Mismatch;

/// Time a new socket has to authenticate.
const AUTH_WITHIN: Duration = Duration::from_secs(10);
/// A socket that sends nothing for this long is closed, however much the server sends it. The client
/// pings every few seconds, so this only catches dead links.
const IDLE_LIMIT: Duration = Duration::from_secs(30);
/// Most client frames per second before the socket counts as flooding.
const FRAMES_PER_SECOND: u32 = 40;

/// `GET /v1/campaigns/{id}/ws`.
pub async fn upgrade(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(client): Query<ClientVersion>,
    socket: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let handle = app.campaign(&id)?.clone();
    Ok(socket
        .max_message_size(MAX_CLIENT_FRAME_BYTES)
        .max_frame_size(MAX_CLIENT_FRAME_BYTES)
        .on_upgrade(move |socket| session(socket, handle, client))
        .into_response())
}

/// Runs one socket until either side closes it.
async fn session(mut socket: WebSocket, handle: Handle, client: ClientVersion) {
    let connection = match authenticate(&mut socket, &handle, client).await {
        Ok(connection) => connection,
        Err(last) => {
            let _ = socket.send(text(&last)).await;
            let _ = socket.close().await;
            return;
        }
    };
    let id = connection.id();
    let (sink, stream) = socket.split();
    Relay::new(&handle, connection).run(sink, stream).await;
    handle.disconnect(id).await;
}

/// Waits for the `auth` frame and opens the seat's connection. On failure returns the last frame to send: a
/// `closed` with `unauthorized` for wrong credentials or a bad first frame (final), `auth_timeout` or `unavailable`
/// when retrying may work; or, for an app on another protocol, a bare `welcome`, which every release reads to
/// tell which end is out of date.
async fn authenticate(socket: &mut WebSocket, handle: &Handle, client: ClientVersion) -> Result<Connection, ServerMsg> {
    let closed = |reason| ServerMsg::Closed { reason };
    let text = match timeout(AUTH_WITHIN, socket.recv()).await {
        Ok(Some(Ok(Message::Text(text)))) => text,
        Ok(_) => return Err(closed(CloseReason::Unauthorized)),
        Err(_) => return Err(closed(CloseReason::AuthTimeout)),
    };
    let Ok(ClientMsg::Auth { player_id, credentials }) = serde_json::from_str(&text) else {
        return Err(closed(CloseReason::Unauthorized));
    };
    if let Some(mismatch) = Mismatch::of(&client) {
        let known = handle.refused_seat(player_id, credentials, mismatch, client).await;
        return Err(if known { ServerMsg::welcome(player_id) } else { closed(CloseReason::Unauthorized) });
    }
    match handle.connect(player_id, credentials).await {
        Ok(connection) => Ok(connection),
        Err(Denied::Unauthorized) => Err(closed(CloseReason::Unauthorized)),
        Err(_) => Err(closed(CloseReason::Unavailable)),
    }
}

/// What to do after one client frame.
enum Next {
    /// Keep going, optionally replying first.
    Continue(Option<ServerMsg>),
    /// Close the socket, sending this message first when given.
    Close(Option<ServerMsg>),
}

/// The authenticated part of one socket: relays frames until either side stops.
struct Relay<'a> {
    handle: &'a Handle,
    connection: Connection,
    idle_limit: Duration,
    heard: Instant,
    window: (Instant, u32),
}

impl<'a> Relay<'a> {
    /// A relay for a connection opened on `handle`'s campaign.
    fn new(handle: &'a Handle, connection: Connection) -> Self {
        let now = Instant::now();
        Self { handle, connection, idle_limit: IDLE_LIMIT, heard: now, window: (now, 0) }
    }

    /// Sends queued frames down and forwards client frames up, until a side closes or the client
    /// has been silent for the idle limit.
    async fn run<S, R, E>(mut self, mut sink: S, mut stream: R)
    where
        S: Sink<Message> + Unpin,
        R: Stream<Item = Result<Message, E>> + Unpin,
    {
        loop {
            let silent_until = self.heard + self.idle_limit;
            let next = tokio::select! {
                frame = self.connection.next_frame() => match frame {
                    Some(frame) => Next::keep_if(sink.send(Message::Text(frame.to_string())).await.is_ok()),
                    None => Next::Close(None),
                },
                incoming = stream.next() => match incoming {
                    Some(Ok(message)) => self.on_message(message).await,
                    Some(Err(_)) | None => Next::Close(None),
                },
                () = tokio::time::sleep_until(silent_until) => Next::Close(None),
            };
            match next {
                Next::Continue(None) => {}
                Next::Continue(Some(reply)) => {
                    if sink.send(text(&reply)).await.is_err() {
                        break;
                    }
                }
                Next::Close(last) => {
                    if let Some(last) = last {
                        let _ = sink.send(text(&last)).await;
                    }
                    break;
                }
            }
        }
        let _ = sink.close().await;
    }

    /// Handles one client message.
    async fn on_message(&mut self, message: Message) -> Next {
        self.heard = Instant::now();
        if self.flooding() {
            return Next::Close(Some(ServerMsg::Closed { reason: CloseReason::Flood }));
        }
        match message {
            Message::Text(text) => self.on_text(&text).await,
            Message::Ping(_) | Message::Pong(_) => Next::Continue(None),
            Message::Binary(_) | Message::Close(_) => Next::Close(None),
        }
    }

    /// Handles one text frame. A frame that is not JSON closes the socket; a command whose id reads
    /// but whose body does not is refused; other unreadable JSON is ignored.
    async fn on_text(&self, text: &str) -> Next {
        let Ok(value) = serde_json::from_str::<Value>(text) else {
            return Next::Close(Some(ServerMsg::Closed { reason: CloseReason::BadMessage }));
        };
        let message = match serde_json::from_value::<ClientMsg>(value.clone()) {
            Ok(message) => message,
            Err(err) => return self.on_unreadable(&value, &err).await,
        };
        match message {
            ClientMsg::Command { id, command } => Next::keep_if(self.handle.command(self.connection.id(), id, command).await),
            ClientMsg::Ping { sent, rtt_ms } => {
                self.handle.heartbeat(self.connection.player(), rtt_ms);
                Next::Continue(Some(ServerMsg::Pong { sent, server_time: system_millis() }))
            }
            ClientMsg::Chat { channel, text } => Next::keep_if(self.handle.chat(self.connection.id(), channel, text).await),
            ClientMsg::Auth { .. } => Next::Continue(None),
        }
    }

    /// Refuses a command frame whose id can be read; ignores any other frame that does not parse.
    async fn on_unreadable(&self, value: &Value, err: &serde_json::Error) -> Next {
        let id = value.get("id").and_then(Value::as_u64).filter(|_| value.get("type").and_then(Value::as_str) == Some("command"));
        let Some(id) = id else {
            debug!(error = %err, "campaign.socket.frame.ignored");
            return Next::Continue(None);
        };
        Next::keep_if(self.handle.unreadable(self.connection.id(), id, err.to_string()).await)
    }

    /// Counts a frame in the current one-second window; true when the client sends too fast.
    fn flooding(&mut self) -> bool {
        if self.window.0.elapsed() >= Duration::from_secs(1) {
            self.window = (Instant::now(), 0);
        }
        self.window.1 += 1;
        self.window.1 > FRAMES_PER_SECOND
    }
}

impl Next {
    /// Keep going without a reply when `ok`, else close: the sink or the campaign has gone away.
    fn keep_if(ok: bool) -> Next {
        if ok { Next::Continue(None) } else { Next::Close(None) }
    }
}

/// Encodes a server message as a text frame.
fn text(message: &ServerMsg) -> Message {
    Message::Text(serde_json::to_string(message).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use std::convert::Infallible;

    use gc_domain::PlayerId;
    use tokio::sync::mpsc;

    use super::*;

    #[tokio::test]
    async fn a_socket_that_only_receives_is_closed_after_the_idle_limit() {
        let (handle, _requests) = Handle::detached("idle");
        let (frames, queued) = mpsc::channel(8);
        let mut relay = Relay::new(&handle, Connection::new(1, PlayerId::new(0), queued));
        relay.idle_limit = Duration::from_millis(300);
        let feeder = tokio::spawn(async move {
            while frames.send(Arc::from("{}")).await.is_ok() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        });
        let started = Instant::now();
        let silent = futures_util::stream::pending::<Result<Message, Infallible>>();
        let closed = timeout(Duration::from_secs(3), relay.run(futures_util::sink::drain(), silent)).await;
        feeder.abort();
        assert!(closed.is_ok(), "frames sent every 50 ms kept a silent socket open past its idle limit");
        assert!(started.elapsed() >= Duration::from_millis(300));
    }
}
