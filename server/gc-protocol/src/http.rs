//! HTTP request and response bodies.

use gc_content::{PerSide, Slug};
use gc_domain::{PhaseName, Play, PlayerId};
use serde::{Deserialize, Serialize};

/// Longest release number a client's report is read to.
const MAX_RELEASE_CHARS: usize = 16;

/// What a client says it runs, as query parameters of `join` and `ws`. Query parameters, not the body: an older
/// server ignores them, while it would refuse a body with fields it does not know.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct ClientVersion {
    /// The client's wire protocol.
    #[serde(default)]
    pub protocol: Option<u32>,
    /// The client's release number, e.g. `0.1.1`.
    #[serde(default)]
    pub release: Option<String>,
}

impl ClientVersion {
    /// The protocol the client speaks.
    #[must_use]
    pub fn protocol(&self) -> u32 {
        self.protocol.unwrap_or(crate::UNREPORTED_PROTOCOL_VERSION)
    }

    /// The release number, when it looks like one; it is shown to other players, so nothing else gets through.
    #[must_use]
    pub fn release(&self) -> Option<&str> {
        let is_release = |text: &&str| {
            !text.is_empty() && text.len() <= MAX_RELEASE_CHARS && text.chars().all(|c| c.is_ascii_digit() || c == '.')
        };
        self.release.as_deref().filter(is_release)
    }
}

/// `POST /v1/campaigns/{id}/join` body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JoinRequest {
    /// Display name (trimmed, 1 to 32 characters).
    pub name: String,
    /// The join password, when the server has one.
    #[serde(default)]
    pub password: Option<String>,
}

/// `POST /v1/campaigns/{id}/join` response: a fresh seat and its credentials.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResponse {
    /// Campaign id.
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// The new seat.
    #[serde(rename = "playerID")]
    pub player_id: PlayerId,
    /// The seat's credentials; shown once, stored hashed.
    pub credentials: String,
}

/// A seat proving itself on campaign routes (`battle/ticket`, `host/leave`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeatProof {
    /// The seat.
    #[serde(rename = "playerID")]
    pub player_id: PlayerId,
    /// The seat's credentials.
    pub credentials: String,
}

/// `POST /v1/campaigns/{id}/saves`: the host reads or changes the campaign's saves. The reply lists them as they
/// are afterwards.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavesRequest {
    /// The host's seat.
    #[serde(rename = "playerID")]
    pub player_id: PlayerId,
    /// The seat's credentials.
    pub credentials: String,
    /// What to do.
    pub action: SaveAction,
}

/// What to do with a campaign's saves.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum SaveAction {
    /// Only lists them.
    List,
    /// Saves the campaign as it is now.
    Create {
        /// The save's name (trimmed, 1 to 64 characters).
        name: String,
    },
    /// Replaces a save with the campaign as it is now.
    Overwrite {
        /// The save.
        save_id: String,
        /// Its name from now on.
        name: String,
    },
    /// Renames a save; what it holds stays.
    Rename {
        /// The save.
        save_id: String,
        /// The new name.
        name: String,
    },
    /// Deletes a save.
    Delete {
        /// The save.
        save_id: String,
    },
    /// Takes the campaign back to a save. Singleplayer only.
    Load {
        /// The save.
        save_id: String,
    },
}

/// One save of a campaign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSummary {
    /// The save.
    pub id: String,
    /// The player's name for it.
    pub name: String,
    /// The campaign turn it holds.
    pub turn: u32,
    /// When it was written, in milliseconds since the Unix epoch.
    pub saved_at: u64,
}

/// The reply of the saves route, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveList {
    /// The campaign's saves.
    pub saves: Vec<SaveSummary>,
}

/// `POST /v1/campaigns/{id}/battle/ticket` response: how to join the live Kyber server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleTicket {
    /// Kyber server id.
    pub server_id: String,
    /// Server password.
    pub password: String,
    /// Per-match nonce.
    pub nonce: String,
}

/// A faction on `/v1/info`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InfoFaction {
    /// Faction id.
    pub id: Slug,
    /// Name.
    pub name: String,
}

/// The galaxy on `/v1/info`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoGalaxy {
    /// Name.
    pub name: String,
    /// Planets.
    pub planet_count: u32,
}

/// Where battle servers run; serialized as `local` or `dedicated`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostingMode {
    /// In the host's own game, through the desktop shell.
    #[default]
    Local,
    /// On a dedicated machine.
    Dedicated,
}

impl std::fmt::Display for HostingMode {
    /// Renders `local` or `dedicated`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            HostingMode::Local => "local",
            HostingMode::Dedicated => "dedicated",
        })
    }
}

/// `GET /v1/campaigns/{id}/info`: public facts about the campaign.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    /// The server's wire protocol; releases before the version check report none.
    pub protocol: u32,
    /// Campaign name.
    pub name: String,
    /// Factions per side.
    pub factions: PerSide<InfoFaction>,
    /// Campaign id.
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// Joined seats.
    pub players: u32,
    /// Most players.
    pub max: u32,
    /// Phase.
    pub phase: PhaseName,
    /// True when joining needs a password.
    pub join_password_required: bool,
    /// Where battle servers run.
    pub hosting_mode: HostingMode,
    /// Singleplayer, co-op or PvP.
    pub play: Play,
    /// True when the host may edit mods.
    pub mods_editable: bool,
    /// The galaxy.
    pub galaxy: InfoGalaxy,
}

/// The JSON error every failing route returns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    /// The error.
    pub error: ErrorDetail,
}

/// A machine code and a readable message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorDetail {
    /// Machine code, e.g. `unauthorized`.
    pub code: String,
    /// Readable message.
    pub message: String,
}

impl ErrorBody {
    /// Builds an error body.
    #[must_use]
    pub fn new(code: &str, message: &str) -> Self {
        Self { error: ErrorDetail { code: code.to_owned(), message: message.to_owned() } }
    }
}

/// A galaxy on `GET /v1/content/galaxies`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalaxySummary {
    /// Galaxy id.
    pub id: Slug,
    /// Name.
    pub name: String,
    /// Planets.
    pub planet_count: u32,
    /// True when the galaxy marks a capital for both sides.
    pub supports_capitals: bool,
    /// True for a galaxy shipped with the server.
    pub builtin: bool,
}

/// A faction on `GET /v1/content/factions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactionSummary {
    /// Faction id.
    pub id: Slug,
    /// Name.
    pub name: String,
    /// True for a faction shipped with the server.
    pub builtin: bool,
}

/// A host content file the server skipped, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContentProblem {
    /// File name.
    pub file: String,
    /// What was wrong.
    pub messages: Vec<String>,
}

/// `GET /v1/content/galaxies`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GalaxyList {
    /// Loaded galaxies.
    pub galaxies: Vec<GalaxySummary>,
    /// Skipped host files.
    pub errors: Vec<ContentProblem>,
}

/// `GET /v1/content/factions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FactionList {
    /// Loaded factions.
    pub factions: Vec<FactionSummary>,
    /// Skipped host files.
    pub errors: Vec<ContentProblem>,
}

/// `GET /v1/campaigns`: every campaign this server runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CampaignList {
    /// Each campaign's public facts.
    pub campaigns: Vec<Info>,
}

/// `GET /v1/auth/host/status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostStatus {
    /// True once a host has registered.
    pub registered: bool,
}

/// `POST /v1/auth/host/register/start` body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterStart {
    /// OPAQUE user identifier (normally `host`).
    pub user_identifier: String,
    /// Base64url OPAQUE registration request.
    pub registration_request: String,
}

/// `POST /v1/auth/host/register/start` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterStarted {
    /// Base64url OPAQUE registration response.
    pub registration_response: String,
}

/// `POST /v1/auth/host/register/finish` body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterFinish {
    /// Base64url OPAQUE registration upload.
    pub registration_record: String,
}

/// `POST /v1/auth/host/login/start` body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginStart {
    /// OPAQUE user identifier.
    pub user_identifier: String,
    /// Base64url OPAQUE credential request.
    pub start_login_request: String,
}

/// `POST /v1/auth/host/login/start` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStarted {
    /// Id to send with the finish.
    pub login_id: String,
    /// Base64url OPAQUE credential response.
    pub login_response: String,
}

/// `POST /v1/auth/host/login/finish` body: the OPAQUE proof plus the seat to make host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoginFinish {
    /// The id from the start.
    pub login_id: String,
    /// Base64url OPAQUE credential finalization.
    pub finish_login_request: String,
    /// Campaign id.
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// The host's seat.
    #[serde(rename = "playerID")]
    pub player_id: PlayerId,
    /// The seat's credentials.
    pub credentials: String,
}

/// `POST /v1/auth/host/login/finish` response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginFinished {
    /// The host session.
    pub session: HostSession,
}

/// A logged-in host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSession {
    /// Base64url OPAQUE session key.
    pub session_key: String,
    /// Campaign id.
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// The host's seat.
    #[serde(rename = "playerID")]
    pub player_id: PlayerId,
}
