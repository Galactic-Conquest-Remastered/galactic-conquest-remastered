//! Open sockets and what each one is sent: filtered events, its own view, chat it may read, and replies.

use std::collections::BTreeMap;
use std::sync::Arc;

use gc_content::{PerSide, Side};
use gc_domain::{Campaign, Event, Millis, PlayerId, Viewer};
use gc_protocol::{ChatLine, CloseReason, ServerMsg, playback_ms};
use tokio::sync::mpsc;
use tracing::warn;

use crate::inbox::ConnId;

/// One open socket.
#[derive(Debug)]
struct Conn {
    player: PlayerId,
    outbox: mpsc::Sender<Arc<str>>,
}

/// One applied step as the sockets are told about it.
#[derive(Debug)]
pub struct Change<'a> {
    /// The state version the step produced.
    pub version: u64,
    /// The step's events.
    pub events: &'a [Event],
    /// Ships per side the step revealed to the other side.
    pub revealed: PerSide<u64>,
    /// When the step ran.
    pub now: Millis,
}

impl Change<'_> {
    /// Animation time the busiest viewer needs; battles wait this long.
    #[must_use]
    pub fn longest_playback(&self) -> u64 {
        let reveal = Side::BOTH.into_iter().map(|side| self.revealed[side]).max().unwrap_or(0);
        playback_ms(self.events, reveal)
    }
}

/// Every open socket of a campaign.
#[derive(Debug)]
pub struct Fanout {
    next: ConnId,
    conns: BTreeMap<ConnId, Conn>,
    outbox_frames: usize,
}

impl Fanout {
    /// No sockets; each one opened later queues at most `outbox_frames` frames before it counts as stuck.
    #[must_use]
    pub fn new(outbox_frames: usize) -> Self {
        Self { next: 0, conns: BTreeMap::new(), outbox_frames }
    }

    /// Adds a socket for a seat and returns its id and frame queue.
    pub fn open(&mut self, player: PlayerId) -> (ConnId, mpsc::Receiver<Arc<str>>) {
        let (outbox, frames) = mpsc::channel(self.outbox_frames + 1);
        let id = self.next;
        self.next += 1;
        self.conns.insert(id, Conn { player, outbox });
        (id, frames)
    }

    /// Removes a socket; returns its seat when it was open.
    pub fn close(&mut self, id: ConnId) -> Option<PlayerId> {
        self.conns.remove(&id).map(|conn| conn.player)
    }

    /// Closes every socket of a seat with a reason.
    pub fn close_seat(&mut self, player: PlayerId, reason: CloseReason) -> Vec<ConnId> {
        let ids: Vec<ConnId> = self.conns.iter().filter(|(_, conn)| conn.player == player).map(|(id, _)| *id).collect();
        for id in &ids {
            self.send(*id, &ServerMsg::Closed { reason });
            self.conns.remove(id);
        }
        ids
    }

    /// Closes the seat's oldest socket as `replaced` when it already has `limit` open, making room for
    /// one more; returns the closed socket.
    pub fn replace_oldest(&mut self, player: PlayerId, limit: usize) -> Option<ConnId> {
        let mut open = self.conns.iter().filter(|(_, conn)| conn.player == player).map(|(id, _)| *id);
        let oldest = open.next()?;
        if open.count() + 1 < limit {
            return None;
        }
        self.send(oldest, &ServerMsg::Closed { reason: CloseReason::Replaced });
        self.conns.remove(&oldest);
        Some(oldest)
    }

    /// Closes every socket with a reason.
    pub fn close_all(&mut self, reason: CloseReason) {
        let ids: Vec<ConnId> = self.conns.keys().copied().collect();
        for id in ids {
            self.send(id, &ServerMsg::Closed { reason });
        }
        self.conns.clear();
    }

    /// Sends one message to one socket; returns the seat of the socket when it was dropped for being stuck. The
    /// outbox keeps its last slot for the `closed` frame, so a stuck client still learns why it was dropped.
    pub fn send(&mut self, id: ConnId, message: &ServerMsg) -> Option<PlayerId> {
        let conn = self.conns.get(&id)?;
        let frame = encode(message)?;
        let closing = matches!(message, ServerMsg::Closed { .. });
        if (closing || conn.outbox.capacity() > 1) && conn.outbox.try_send(frame).is_ok() {
            return None;
        }
        warn!(player = %conn.player, "campaign.socket.stuck");
        if let Some(closed) = encode(&ServerMsg::Closed { reason: CloseReason::Unavailable }) {
            let _ = conn.outbox.try_send(closed);
        }
        self.close(id)
    }

    /// Sends a socket its current view.
    pub fn send_snapshot(&mut self, id: ConnId, campaign: &Campaign, version: u64, now: Millis) -> Option<PlayerId> {
        let player = self.conns.get(&id)?.player;
        let view = campaign.view(Viewer::Seat(player), now);
        self.send(id, &ServerMsg::Snapshot { version, view: Box::new(view) })
    }

    /// Sends every socket the events it may see and its new view; returns the seat of every socket
    /// dropped for being stuck.
    pub fn broadcast(&mut self, campaign: &Campaign, change: &Change<'_>) -> Vec<PlayerId> {
        let ids: Vec<ConnId> = self.conns.keys().copied().collect();
        let mut dropped = Vec::new();
        for id in ids {
            let Some(player) = self.conns.get(&id).map(|conn| conn.player) else {
                continue;
            };
            let side = campaign.roster().get(player).and_then(|seat| seat.side);
            let visible: Vec<Event> = change.events.iter().filter(|event| event.visible_to(side)).cloned().collect();
            if !visible.is_empty() {
                let reveal = side.map_or(0, |side| change.revealed[side.opponent()]);
                let playback = playback_ms(&visible, reveal);
                dropped.extend(
                    self.send(id, &ServerMsg::Events { version: change.version, events: visible, playback_ms: playback }),
                );
            }
            dropped.extend(self.send_snapshot(id, campaign, change.version, change.now));
        }
        dropped
    }

    /// Sends a socket the chat lines it may read; sends nothing when there are none.
    pub fn send_chat(&mut self, id: ConnId, lines: Vec<ChatLine>) -> Option<PlayerId> {
        if lines.is_empty() {
            return None;
        }
        self.send(id, &ServerMsg::Chat { lines })
    }

    /// Sends a chat line to every socket whose seat may read it; returns the seat of every socket
    /// dropped for being stuck.
    pub fn broadcast_chat(&mut self, campaign: &Campaign, line: &ChatLine) -> Vec<PlayerId> {
        let message = ServerMsg::Chat { lines: vec![line.clone()] };
        let side_of = |player| campaign.roster().get(player).and_then(|seat| seat.side);
        let readers: Vec<ConnId> =
            self.conns.iter().filter(|(_, conn)| line.visible_to(side_of(conn.player))).map(|(id, _)| *id).collect();
        readers.into_iter().filter_map(|id| self.send(id, &message)).collect()
    }

    /// The seat a socket belongs to.
    #[must_use]
    pub fn player_of(&self, id: ConnId) -> Option<PlayerId> {
        self.conns.get(&id).map(|conn| conn.player)
    }

    /// True when the seat still has a socket open.
    #[must_use]
    pub fn has_seat(&self, player: PlayerId) -> bool {
        self.conns.values().any(|conn| conn.player == player)
    }
}

/// Encodes a message once as a shared text frame.
fn encode(message: &ServerMsg) -> Option<Arc<str>> {
    match serde_json::to_string(message) {
        Ok(text) => Some(Arc::from(text)),
        Err(err) => {
            warn!(error = %err, "campaign.socket.encode.failed");
            None
        }
    }
}
