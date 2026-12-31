//! Why a command was refused; the client shows these, so each names one rule.

use serde::Serialize;

use crate::office::{CallBlock, HandOverBlock};

/// A refused command. The campaign is unchanged when a command is rejected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(tag = "code", content = "detail", rename_all = "kebab-case")]
pub enum Reject {
    /// The actor may not issue this command at all.
    #[error("not allowed")]
    NotAllowed,
    /// The command does not apply in the current phase.
    #[error("not available in this phase")]
    WrongPhase,
    /// The campaign has ended.
    #[error("the campaign has ended")]
    Ended,
    /// The seat has not joined.
    #[error("unknown player")]
    UnknownPlayer,
    /// The seat has already joined.
    #[error("already joined")]
    AlreadyJoined,
    /// No room for another player.
    #[error("the campaign is full")]
    Full,
    /// The side already holds half of max players.
    #[error("that side is full")]
    SideFull,
    /// The display name is empty, too long, or has control characters.
    #[error("invalid name")]
    BadName,
    /// The seat is not a connected player on a side.
    #[error("not playing on a side")]
    NotOnSide,
    /// Only the side's commander may do this.
    #[error("only the commander may do this")]
    NotCommander,
    /// The commander may not do this.
    #[error("the commander may not do this")]
    CommanderCannot,
    /// The side already ended its turn.
    #[error("the turn is already ended")]
    TurnEnded,
    /// The side has not ended its turn.
    #[error("the turn is still open")]
    TurnOpen,
    /// No such ship, or it is not on the board.
    #[error("unknown ship")]
    UnknownShip,
    /// The jump is not one hyperlane to an open planet.
    #[error("illegal jump")]
    IllegalJump,
    /// Another ship of the side already has a jump planned.
    #[error("another ship is already moving")]
    AnotherShipMoving,
    /// The side has no ship on the board.
    #[error("no ship on the board")]
    NoShip,
    /// The side has its maximum number of ships.
    #[error("ship limit reached")]
    ShipLimit,
    /// A high-income AI bought a ship too recently to buy another.
    #[error("ship purchase on cooldown")]
    ShipCooldown,
    /// Ships may only be built on an owned, empty, capturable planet.
    #[error("cannot build a ship there")]
    BadBuildPlanet,
    /// The treasury cannot pay.
    #[error("not enough credits")]
    NotEnoughCredits,
    /// The host turned the shop off for this campaign.
    #[error("the shop is turned off")]
    ShopDisabled,
    /// No such shop item.
    #[error("unknown shop item")]
    UnknownItem,
    /// The item is locked behind a planet the side does not own.
    #[error("locked until the side owns its planet")]
    ItemLocked,
    /// The item is unlocked or fully upgraded already.
    #[error("nothing left to buy")]
    ItemFinished,
    /// The vote target is not one hyperlane from the ship.
    #[error("invalid vote target")]
    BadVoteTarget,
    /// A petition cannot be called now.
    #[error("a petition cannot be called: {0}")]
    ElectionBlocked(CallBlock),
    /// The commander cannot hand over the office now.
    #[error("command cannot be handed over: {0}")]
    HandOverBlocked(HandOverBlock),
    /// The named successor is not a connected teammate.
    #[error("that player cannot take command")]
    BadSuccessor,
    /// No petition is open.
    #[error("no petition is open")]
    NoPetition,
    /// No ballot is open, or it has closed.
    #[error("no ballot is open")]
    NoBallot,
    /// The candidate is not on the ballot.
    #[error("not a candidate")]
    NotACandidate,
    /// The Kyber identity is malformed.
    #[error("invalid Kyber identity")]
    BadIdentity,
    /// Another seat already holds this Kyber user id.
    #[error("Kyber identity already in use")]
    IdentityTaken,
    /// The mod sync report does not match the campaign mod list.
    #[error("invalid mod sync report")]
    BadModSync,
    /// The mod list repeats a mod or has an invalid entry.
    #[error("invalid mod list: {0}")]
    BadMods(String),
    /// This server does not let the host change mods.
    #[error("mods are fixed on this server")]
    ModsLocked,
    /// The settings do not fit the loaded content.
    #[error("invalid settings: {0}")]
    BadSettings(String),
    /// The galaxy and factions are frozen once the campaign leaves the lobby.
    #[error("the galaxy and factions are fixed once the campaign starts")]
    SetupLocked,
    /// The campaign cannot start yet.
    #[error("not enough players to start")]
    NotEnoughPlayers,
    /// A named commander is not a member of that side.
    #[error("the named commander is not on that side")]
    BadCommanderPick,
    /// No battle is being fought.
    #[error("no battle is being fought")]
    NoBattle,
    /// The reported winner did not fight in this battle.
    #[error("that side is not fighting this battle")]
    NotAParticipant,
    /// A battle report has an impossible value, such as a negative duration.
    #[error("the battle report is invalid")]
    BadReport,
    /// The planning clock has not run out.
    #[error("the turn timer has not expired")]
    NotExpired,
    /// Surrender is only possible against the AI opponent.
    #[error("surrender is only possible against the AI")]
    NotSingleplayer,
    /// A co-op commander may give a battle up only while nobody else is in the match.
    #[error("surrender is only possible while you are alone in the match")]
    NotAlone,
    /// Winning a battle outright needs the battle cheats setting.
    #[error("battle cheats are off")]
    CheatsOff,
    /// Co-op seats go on the team's side only.
    #[error("the AI plays that side")]
    AiSide,
    /// The frame named a command id, but its command did not parse.
    #[error("the command could not be read: {0}")]
    Unreadable(String),
    /// Planning is paused until every side has a connected player.
    #[error("paused until both sides have a player")]
    WaitingForPlayers,
    /// The seat sent commands faster than the server takes them; the server refuses these, not the rules.
    #[error("too many commands; slow down")]
    RateLimited,
}
