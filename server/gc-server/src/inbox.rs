//! What a campaign actor's inbox carries: requests, their refusals, and the socket handed to a session.
//!
//! The actor, the battle reconciler, the plugin ingest, and the HTTP routes all speak these types, so
//! they sit apart from the actor and none of those modules depends on another through them.

use std::sync::Arc;

use gc_battle::PluginEvent;
use gc_battle::link::Said;
use gc_domain::{Command, PlayerId, Reject};
use gc_protocol::{BattleTicket, ChatChannel, ClientVersion, Info, JoinResponse, SaveAction, SaveList};
use tokio::sync::{mpsc, oneshot};

use crate::link::LinkHandle;
use crate::version::Mismatch;

/// A socket's id within its campaign.
pub type ConnId = u64;

/// Why a request was refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Denied {
    /// The seat credentials are wrong.
    #[error("Invalid seat credentials")]
    Unauthorized,
    /// The rules refused the command.
    #[error("{0}")]
    Rejected(Reject),
    /// Singleplayer campaigns take one human.
    #[error("Singleplayer campaign only allows one player")]
    Singleplayer,
    /// No battle server is running.
    #[error("No battle is ready to join")]
    NoBattle,
    /// The seat's side is not in the battle.
    #[error("Your side is not in this battle")]
    NotParticipant,
    /// Only the host may do this.
    #[error("Only the host may do this")]
    NotHost,
    /// Only a locally hosted campaign may do this.
    #[error("Only a locally hosted campaign can be ended this way")]
    NotLocal,
    /// A campaign with other players can only load a save before it is hosted.
    #[error("Only a singleplayer campaign can load a save while it is running")]
    LoadNeedsSingleplayer,
    /// A campaign in its lobby has nothing to save yet.
    #[error("The campaign has not started yet")]
    NotStarted,
    /// The save is not there, or cannot be read.
    #[error("That save could not be read")]
    SaveMissing,
    /// The name is empty or too long.
    #[error("A save name has 1 to 64 characters")]
    BadSaveName,
    /// The disk refused.
    #[error("The save could not be written")]
    SaveFailed,
    /// The campaign already holds as many saves as it may.
    #[error("This campaign has too many saves. Delete some first.")]
    TooManySaves,
    /// The campaign is shutting down.
    #[error("The campaign is not running")]
    Unavailable,
}

/// A socket's frame queue, handed to its session task.
#[derive(Debug)]
pub struct Connection {
    id: ConnId,
    player: PlayerId,
    frames: mpsc::Receiver<Arc<str>>,
}

impl Connection {
    /// A socket of `player` that is sent `frames`.
    #[must_use]
    pub fn new(id: ConnId, player: PlayerId, frames: mpsc::Receiver<Arc<str>>) -> Self {
        Self { id, player, frames }
    }

    /// The socket's id within the campaign.
    #[must_use]
    pub fn id(&self) -> ConnId {
        self.id
    }

    /// The seat.
    #[must_use]
    pub fn player(&self) -> PlayerId {
        self.player
    }

    /// The next frame to send; `None` once the campaign dropped the socket.
    pub async fn next_frame(&mut self) -> Option<Arc<str>> {
        self.frames.recv().await
    }
}

/// A request to a campaign actor.
#[derive(Debug)]
pub enum Request {
    /// Issues a seat and joins it to the lobby.
    Join { name: String, reply: oneshot::Sender<Result<JoinResponse, Denied>> },
    /// Opens a socket for a seat.
    Connect { player: PlayerId, token: String, reply: oneshot::Sender<Result<Connection, Denied>> },
    /// A socket closed.
    Disconnect { conn: ConnId },
    /// A socket sent a command; the reply goes back on the socket.
    Command { conn: ConnId, id: u64, command: Command },
    /// A socket sent a chat line.
    Chat { conn: ConnId, channel: ChatChannel, text: String },
    /// A socket sent a command whose id reads but whose command does not; it is refused on the socket.
    Unreadable { conn: ConnId, id: u64, reason: String },
    /// A socket's heartbeat and measured round trip.
    Heartbeat { player: PlayerId, rtt_ms: Option<u32> },
    /// Checks seat credentials.
    VerifySeat { player: PlayerId, token: String, reply: oneshot::Sender<bool> },
    /// A join refused for the app's version, to report in chat.
    RefusedJoin { name: String, mismatch: Mismatch, client: ClientVersion },
    /// A returning seat refused for the app's version; replies whether the credentials were right.
    RefusedSeat { player: PlayerId, token: String, mismatch: Mismatch, client: ClientVersion, reply: oneshot::Sender<bool> },
    /// Binds a logged-in host to its seat.
    BindHost { player: PlayerId, token: String, reply: oneshot::Sender<Result<(), Denied>> },
    /// Asks for the running battle's join ticket.
    Ticket { player: PlayerId, token: String, reply: oneshot::Sender<Result<BattleTicket, Denied>> },
    /// The local host leaves, ending the campaign.
    HostLeave { player: PlayerId, token: String, reply: oneshot::Sender<Result<(), Denied>> },
    /// The host reads or changes the campaign's saves.
    Saves { player: PlayerId, token: String, action: SaveAction, reply: oneshot::Sender<Result<SaveList, Denied>> },
    /// Public campaign facts.
    Info { reply: oneshot::Sender<Info> },
    /// A verified event from the battle plugin.
    PluginEvent { event: Box<PluginEvent> },
    /// A battle plugin opened an authenticated link for an armed match.
    LinkOpened { match_key: String, link: LinkHandle },
    /// A player said a line in the battle.
    BattleChat { match_key: String, said: Said },
    /// Saves, closes every socket, and stops the actor.
    Stop,
}
