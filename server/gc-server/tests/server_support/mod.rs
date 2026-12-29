//! A loopback server over a temp data dir and HTTP and WebSocket clients for it, shared by the server test files.

#![allow(dead_code, reason = "each test file uses a different subset of the harness")]

use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::{SinkExt as _, StreamExt as _};
use gc_server::auth::{SERVER_IDENTIFIER, Suite};
use gc_protocol::PROTOCOL_VERSION;
use gc_server::config::{self, Cli, ServerConfig, Tuning};
use gc_server::server::{self, Running};
use opaque_ke::{ClientLogin, ClientLoginFinishParameters, ClientRegistration, ClientRegistrationFinishParameters, Identifiers};
use rand_core06::OsRng;
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

/// The bootstrap token every test server accepts.
pub const TOKEN: &str = "bootstrap-token-0123456789";
/// The host password the tests register.
pub const PASSWORD: &[u8] = b"hunter22";
/// How long a test waits for one frame.
const FRAME_WITHIN: Duration = Duration::from_secs(5);

/// The repository's built-in content folder.
#[must_use]
pub fn content_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content")
}

/// The config of a loopback server on a free port over `data`, with `extra` merged over the defaults.
///
/// # Panics
/// When the config does not load.
#[must_use]
pub fn config(data: &Path, extra: Value) -> ServerConfig {
    let mut document = json!({
        "server": { "host": "127.0.0.1", "port": 0, "publicAddress": "127.0.0.1:0" },
        "dataDir": data,
        "auth": { "bootstrapToken": TOKEN },
        "campaign": { "maxPlayers": 8, "expandedMaps": false },
    });
    merge(&mut document, extra);
    config::load(&Cli::default(), &document.to_string(), &config::Env::default()).unwrap()
}

/// Starts a loopback server over `data` with the shipped tuning.
pub async fn start(data: &Path, extra: Value) -> Running {
    start_tuned(data, extra, Tuning::default()).await
}

/// Starts a loopback server over `data` with `tuning`.
///
/// # Panics
/// When the server does not start.
pub async fn start_tuned(data: &Path, extra: Value, tuning: Tuning) -> Running {
    let mut config = config(data, extra);
    config.tuning = tuning;
    server::start(config, &content_dir(), &config::Env::default()).await.unwrap()
}

/// Stops a server and waits until every campaign has saved.
pub async fn stop(running: Running) {
    running.shutdown.send_replace(true);
    running.done.await.unwrap();
}

/// Deep-merges `extra` into `base`.
fn merge(base: &mut Value, extra: Value) {
    match (base, extra) {
        (Value::Object(base), Value::Object(extra)) => {
            for (key, value) in extra {
                merge(base.entry(key).or_insert(Value::Null), value);
            }
        }
        (base, extra) => *base = extra,
    }
}

/// A seat's id and credentials.
pub type Seat = (String, String);

/// An HTTP client for one campaign of one server.
pub struct Client {
    /// The HTTP client.
    pub http: reqwest::Client,
    /// `http://127.0.0.1:<port>`.
    pub origin: String,
    /// The campaign id.
    pub campaign: String,
}

impl Client {
    /// A client for the server's latest campaign.
    #[must_use]
    pub fn new(running: &Running) -> Self {
        Self::over(running, reqwest::Client::new())
    }

    /// A client for the server's latest campaign whose connections come from `source`.
    ///
    /// # Panics
    /// When the HTTP client cannot be built.
    #[must_use]
    pub fn from_address(running: &Running, source: IpAddr) -> Self {
        Self::over(running, reqwest::Client::builder().local_address(source).build().unwrap())
    }

    /// A client for the server's latest campaign over `http`.
    fn over(running: &Running, http: reqwest::Client) -> Self {
        Self { http, origin: format!("http://127.0.0.1:{}", running.port), campaign: running.ready.match_id.clone() }
    }

    /// Posts JSON to `path`; returns the status and the JSON body (`null` when there is none).
    pub async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        let response = self.http.post(format!("{}{path}", self.origin)).json(&body).send().await.unwrap();
        let status = response.status().as_u16();
        (status, response.json().await.unwrap_or(Value::Null))
    }

    /// Posts one save action as `seat`; returns the status and body.
    pub async fn saves(&self, seat: &Seat, action: Value) -> (u16, Value) {
        let body = json!({ "playerID": seat.0, "credentials": seat.1, "action": action });
        self.post(&format!("/v1/campaigns/{}/saves", self.campaign), body).await
    }

    /// The join route as an app of this build calls it.
    #[must_use]
    pub fn join_path(&self) -> String {
        format!("/v1/campaigns/{}/join?protocol={PROTOCOL_VERSION}", self.campaign)
    }

    /// Posts a join for `name`; returns the status and body.
    pub async fn try_join(&self, name: &str) -> (u16, Value) {
        self.post(&self.join_path(), json!({ "name": name })).await
    }

    /// Joins a seat named `name`.
    ///
    /// # Panics
    /// When the join is refused.
    pub async fn join(&self, name: &str) -> Seat {
        let (status, body) = self.try_join(name).await;
        assert_eq!(status, 200, "{body}");
        (body["playerID"].as_str().unwrap().to_owned(), body["credentials"].as_str().unwrap().to_owned())
    }

    /// Registers the host with [`PASSWORD`], then logs in as `seat`.
    ///
    /// # Panics
    /// When registration fails.
    pub async fn register_and_login(&self, seat: &Seat) -> (u16, Value) {
        self.register().await;
        self.login(seat, PASSWORD).await
    }

    /// Registers the host with [`PASSWORD`].
    ///
    /// # Panics
    /// When registration fails.
    pub async fn register(&self) {
        let identifiers = Identifiers { client: None, server: Some(SERVER_IDENTIFIER.as_bytes()) };
        let registration = ClientRegistration::<Suite>::start(&mut OsRng, PASSWORD).unwrap();
        let started = self
            .http
            .post(format!("{}/v1/auth/host/register/start", self.origin))
            .header("x-gc-bootstrap-token", TOKEN)
            .json(&json!({ "userIdentifier": "host", "registrationRequest": encode(&registration.message.serialize()) }))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        let response = opaque_ke::RegistrationResponse::deserialize(&decode(&started["registrationResponse"])).unwrap();
        let finish = registration
            .state
            .finish(&mut OsRng, PASSWORD, response, ClientRegistrationFinishParameters::new(identifiers, None))
            .unwrap();
        let finished = self
            .http
            .post(format!("{}/v1/auth/host/register/finish", self.origin))
            .header("x-gc-bootstrap-token", TOKEN)
            .json(&json!({ "registrationRecord": encode(&finish.message.serialize()) }))
            .send()
            .await
            .unwrap();
        assert_eq!(finished.status().as_u16(), 204);
    }

    /// Logs in as the host with `password` and binds `seat`; returns the finish status and body.
    pub async fn login(&self, seat: &Seat, password: &[u8]) -> (u16, Value) {
        match self.login_start(password).await {
            Ok(started) => self.login_finish(started, seat).await,
            Err(refused) => refused,
        }
    }

    /// Starts a host login with `password`; the refusal's status and body when the server refuses it.
    pub async fn login_start(&self, password: &[u8]) -> Result<LoginStarted, (u16, Value)> {
        let login = ClientLogin::<Suite>::start(&mut OsRng, password).unwrap();
        let (status, started) = self
            .post("/v1/auth/host/login/start", json!({ "userIdentifier": "host", "startLoginRequest": encode(&login.message.serialize()) }))
            .await;
        if status != 200 {
            return Err((status, started));
        }
        Ok(LoginStarted { state: login.state, password: password.to_vec(), body: started })
    }

    /// Starts a host login and finishes it with a proof that is not one, as a stranger guessing would.
    ///
    /// # Panics
    /// When the server refuses the start.
    pub async fn login_with_bad_proof(&self, seat: &Seat) -> (u16, Value) {
        let started = self.login_start(b"a guess").await.unwrap();
        self.post(
            "/v1/auth/host/login/finish",
            json!({
                "loginId": started.body["loginId"], "finishLoginRequest": encode(&[0u8; 64]),
                "matchID": self.campaign, "playerID": seat.0, "credentials": seat.1,
            }),
        )
        .await
    }

    /// Finishes a started host login and binds `seat`; returns the status and body.
    pub async fn login_finish(&self, started: LoginStarted, seat: &Seat) -> (u16, Value) {
        let identifiers = Identifiers { client: None, server: Some(SERVER_IDENTIFIER.as_bytes()) };
        let response = opaque_ke::CredentialResponse::deserialize(&decode(&started.body["loginResponse"])).unwrap();
        let Ok(finish) =
            started.state.finish(&started.password, response, ClientLoginFinishParameters::new(None, identifiers, None))
        else {
            return (401, json!({ "error": { "code": "client_rejected_server" } }));
        };
        self.post(
            "/v1/auth/host/login/finish",
            json!({
                "loginId": started.body["loginId"], "finishLoginRequest": encode(&finish.message.serialize()),
                "matchID": self.campaign, "playerID": seat.0, "credentials": seat.1,
            }),
        )
        .await
    }

    /// Opens a socket for `seat` and sends its auth frame.
    ///
    /// # Panics
    /// When the socket does not open.
    pub async fn socket(&self, seat: &Seat) -> Socket {
        self.socket_as(seat, &format!("?protocol={PROTOCOL_VERSION}")).await
    }

    /// Opens a socket as an app whose version query is `query` (empty for one from before the version check).
    ///
    /// # Panics
    /// When the socket does not open.
    pub async fn socket_as(&self, seat: &Seat, query: &str) -> Socket {
        let port = self.origin.rsplit(':').next().unwrap();
        let url = format!("ws://127.0.0.1:{port}/v1/campaigns/{}/ws{query}", self.campaign);
        let (stream, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        let mut socket = Socket(stream);
        socket.send(&json!({ "type": "auth", "playerId": seat.0, "credentials": seat.1 })).await;
        socket
    }
}

/// A host login the server answered, waiting to be finished.
pub struct LoginStarted {
    state: ClientLogin<Suite>,
    password: Vec<u8>,
    body: Value,
}

/// A test WebSocket.
pub struct Socket(pub tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>);

impl Socket {
    /// The next frame of `kind`, skipping others.
    ///
    /// # Panics
    /// When none arrives in time or the socket closes first.
    pub async fn next_of(&mut self, kind: &str) -> Value {
        self.next_within(kind, FRAME_WITHIN).await.unwrap_or_else(|| panic!("timed out waiting for a {kind} frame"))
    }

    /// The next frame of `kind` within `within`, skipping others; `None` when none comes or the socket closes.
    pub async fn next_within(&mut self, kind: &str, within: Duration) -> Option<Value> {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let frame = tokio::time::timeout_at(deadline, self.0.next()).await.ok()??.ok()?;
            let Message::Text(text) = frame else { continue };
            let value: Value = serde_json::from_str(&text).unwrap();
            if value["type"] == kind {
                return Some(value);
            }
        }
    }

    /// The first snapshot within `within` that `wanted` accepts; `None` when none does.
    pub async fn snapshot_where(&mut self, within: Duration, wanted: impl Fn(&Value) -> bool) -> Option<Value> {
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            let snapshot = self.next_within("snapshot", left).await?;
            if wanted(&snapshot) {
                return Some(snapshot);
            }
        }
    }

    /// Every frame up to and including the `ack` or `rejected` for request `id`.
    ///
    /// # Panics
    /// When no reply arrives in time.
    pub async fn until_reply(&mut self, id: u64) -> Vec<Value> {
        let mut frames = Vec::new();
        loop {
            let frame = tokio::time::timeout(FRAME_WITHIN, self.0.next()).await.expect("timed out waiting for a reply").unwrap().unwrap();
            let Message::Text(text) = frame else { continue };
            let value: Value = serde_json::from_str(&text).unwrap();
            let reply = (value["type"] == "ack" || value["type"] == "rejected") && value["id"] == id;
            frames.push(value);
            if reply {
                return frames;
            }
        }
    }

    /// Every text frame that arrives within `within`, in order.
    pub async fn frames_within(&mut self, within: Duration) -> Vec<Value> {
        let deadline = tokio::time::Instant::now() + within;
        let mut frames = Vec::new();
        while let Ok(Some(Ok(frame))) = tokio::time::timeout_at(deadline, self.0.next()).await {
            if let Message::Text(text) = frame {
                frames.push(serde_json::from_str(&text).unwrap());
            }
        }
        frames
    }

    /// Sends a JSON frame.
    ///
    /// # Panics
    /// When the socket is closed.
    pub async fn send(&mut self, frame: &Value) {
        assert!(self.send_text(frame.to_string()).await, "the socket closed before a frame could be sent");
    }

    /// Sends a raw text frame; false when the socket is closed.
    pub async fn send_text(&mut self, text: String) -> bool {
        self.0.send(Message::Text(text)).await.is_ok()
    }

    /// Sends command `command` with request id `id`.
    pub async fn command(&mut self, id: u64, command: Value) {
        self.send(&json!({ "type": "command", "id": id, "command": command })).await;
    }

    /// Sends a chat line on `channel`.
    pub async fn say(&mut self, channel: &str, text: &str) {
        self.send(&json!({ "type": "chat", "channel": channel, "text": text })).await;
    }

    /// Sends a heartbeat.
    pub async fn ping(&mut self) {
        self.send(&json!({ "type": "ping", "sent": 1 })).await;
    }

    /// Closes the socket and waits for the server to see it go.
    pub async fn close(mut self) {
        let _ = self.0.close(None).await;
        while let Ok(Some(_)) = tokio::time::timeout(FRAME_WITHIN, self.0.next()).await {}
    }
}

/// The commander seat id of `side` in a snapshot; `None` when the office is empty.
#[must_use]
pub fn commander_of(snapshot: &Value, side: &str) -> Option<String> {
    snapshot["view"]["commanders"][side]["player"].as_str().map(str::to_owned)
}

/// The row of seat `id` in a snapshot's player list.
#[must_use]
pub fn player_row<'a>(snapshot: &'a Value, id: &str) -> Option<&'a Value> {
    snapshot["view"]["players"].as_array()?.iter().find(|row| row["id"] == id)
}

/// Unpadded base64url.
#[must_use]
pub fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Decodes an unpadded base64url JSON string.
///
/// # Panics
/// When the value is not base64url.
#[must_use]
pub fn decode(value: &Value) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(value.as_str().unwrap_or_else(|| panic!("not base64url: {value}"))).unwrap()
}
