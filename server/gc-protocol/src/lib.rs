//! The wire protocol: WebSocket messages, HTTP request and response bodies, and playback timing.
//!
//! One WebSocket per player carries [`ClientMsg`] up and [`ServerMsg`] down as JSON text frames.
//! HTTP covers joining, content catalogs, host login, battle tickets, and plugin events. Chat lines
//! ride the same socket but are not campaign state.

mod chat;
mod http;
mod playback;

use gc_domain::{CampaignView, Command, Event, Millis, PlayerId, Reject};
use serde::{Deserialize, Serialize};

pub use chat::{ChatChannel, ChatLine, ChatRefusal, MAX_CHAT_CHARS};
pub use http::{
    BattleTicket, CampaignList, ClientVersion, ContentProblem, ErrorBody, ErrorDetail, FactionList, FactionSummary, GalaxyList, GalaxySummary, HostSession,
    HostStatus, HostingMode, Info, InfoFaction, InfoGalaxy, JoinRequest, JoinResponse, LoginFinish, LoginFinished, LoginStart, LoginStarted, RegisterFinish,
    RegisterStart, RegisterStarted, SaveAction, SaveList, SaveSummary, SavesRequest, SeatProof,
};
pub use playback::{
    MOTION_MS_ARRIVAL, MOTION_MS_PER_CAPTURE, MOTION_MS_PER_DESTROY, MOTION_MS_PER_MOVE, MOTION_MS_PER_PURCHASE, MOTION_MS_PER_REGEN,
    MOTION_MS_PRE_JUMP, MOTION_MS_WINDUP, MOTION_PAD_MS, playback_ms,
};

/// Largest client frame the server reads; bigger frames close the socket.
pub const MAX_CLIENT_FRAME_BYTES: usize = 64 * 1024;

/// The wire protocol version; a client that speaks another one is told to update instead of misreading frames.
/// Raise it whenever a frame, view field, or enum value changes in a way an older client cannot read.
pub const PROTOCOL_VERSION: u32 = 5;

/// What an app that reports no protocol speaks: the releases before the version check, v0.1.0 among them.
pub const UNREPORTED_PROTOCOL_VERSION: u32 = 2;

/// A message from a client.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ClientMsg {
    /// The first frame: proves the seat with its credentials.
    Auth {
        /// The seat.
        player_id: PlayerId,
        /// The seat's credentials from the join response.
        credentials: String,
    },
    /// A command; answered by `ack` or `rejected` with the same id.
    Command {
        /// Client-chosen request id.
        id: u64,
        /// The command.
        command: Command,
    },
    /// A heartbeat and latency probe; answered by `pong`.
    Ping {
        /// Client clock when sent, echoed back.
        sent: f64,
        /// The client's last measured round trip, for connection health.
        #[serde(default)]
        rtt_ms: Option<u32>,
    },
    /// A chat line; answered by a `chat` frame to its readers, or `chatRefused` to the sender.
    Chat {
        /// Who may read it.
        channel: ChatChannel,
        /// The raw text; the server cleans it.
        text: String,
    },
}

/// A message to a client.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ServerMsg {
    /// Authentication succeeded.
    Welcome {
        /// The seat.
        player_id: PlayerId,
        /// The server's [`PROTOCOL_VERSION`].
        protocol_version: u32,
    },
    /// The full current view; `version` grows with every change.
    Snapshot {
        /// State version.
        version: u64,
        /// The view.
        view: Box<CampaignView>,
    },
    /// What changed in the step that produced `version`, for animation and notices.
    Events {
        /// State version these events produced.
        version: u64,
        /// The events this viewer may see, in order.
        events: Vec<Event>,
        /// Milliseconds of animation the events need.
        playback_ms: u64,
    },
    /// A command was applied.
    Ack {
        /// The request id.
        id: u64,
    },
    /// A command was refused; nothing changed.
    Rejected {
        /// The request id.
        id: u64,
        /// Why.
        reason: Reject,
    },
    /// Reply to a ping.
    Pong {
        /// The client's send time, echoed.
        sent: f64,
        /// The server clock.
        server_time: Millis,
    },
    /// Chat lines this seat may read, oldest first: the recent log on connect, then each new line.
    Chat {
        /// The lines.
        lines: Vec<ChatLine>,
    },
    /// The seat's last chat line was not taken.
    ChatRefused {
        /// Why.
        reason: ChatRefusal,
    },
    /// The server is closing this socket.
    Closed {
        /// Why.
        reason: CloseReason,
    },
}

/// Why the server closed a socket.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseReason {
    /// Wrong credentials or a bad first frame; retrying will not help.
    Unauthorized,
    /// The seat left or was removed.
    Removed,
    /// The local host ended the campaign.
    Ended,
    /// The server is shutting down.
    Shutdown,
    /// The client sent frames too fast.
    Flood,
    /// The client did not authenticate in time.
    AuthTimeout,
    /// The campaign could not take the socket right now.
    Unavailable,
    /// The client sent a frame that is not JSON.
    BadMessage,
    /// The seat opened another socket and this one was its oldest; the newer socket carries on.
    Replaced,
}

impl ServerMsg {
    /// The welcome frame for `player_id` at this build's protocol version.
    #[must_use]
    pub fn welcome(player_id: PlayerId) -> Self {
        Self::Welcome { player_id, protocol_version: PROTOCOL_VERSION }
    }
}