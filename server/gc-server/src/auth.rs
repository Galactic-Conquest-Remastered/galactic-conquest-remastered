//! Host login with OPAQUE: one host registers behind a bootstrap token, then logs in with lockouts.
//!
//! The wire format matches `@serenity-kit/opaque` 0.9 (opaque-ke 3, ristretto255, triple DH,
//! base64url without padding), so the existing client library keeps working.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::Context;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use opaque_ke::key_exchange::tripledh::TripleDh;
use opaque_ke::ksf::Identity;
use opaque_ke::{
    CipherSuite, CredentialFinalization, CredentialRequest, Identifiers, Ristretto255, ServerLogin, ServerLoginStartParameters,
    ServerRegistration, ServerSetup,
};
use rand_core06::OsRng;
use serde::{Deserialize, Serialize};

use crate::config::{AuthConfig, Secret};
use crate::ids::{random_token, secrets_match};
use crate::store::{read_json, write_json};

/// The server's OPAQUE identity, bound into every login.
pub const SERVER_IDENTIFIER: &str = "battlefront-conquest";
/// Header carrying the bootstrap token on registration.
pub const BOOTSTRAP_HEADER: &str = "x-gc-bootstrap-token";
/// How long a started login may be finished.
const LOGIN_TTL: Duration = Duration::from_secs(60);
/// Most logins waiting to be finished at once; a new one evicts the oldest.
const MAX_PENDING: usize = 256;
/// Most logins one user identifier may have waiting; a new one evicts its oldest.
const MAX_PENDING_PER_USER: usize = 4;
/// Longest accepted user identifier.
const MAX_USER_LEN: usize = 64;
/// Random bytes in a login id; 128 bits, so a pending login cannot be guessed and finished by someone else.
const LOGIN_ID_BYTES: usize = 16;

/// The OPAQUE suite serenity-kit uses; the server never stretches passwords, so its KSF is unused.
#[derive(Debug, Clone, Copy)]
pub struct Suite;

impl CipherSuite for Suite {
    type OprfCs = Ristretto255;
    type KeGroup = Ristretto255;
    type KeyExchange = TripleDh;
    type Ksf = Identity;
}

/// Why a host auth request failed; each maps to an HTTP status and a stable code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AuthError {
    /// A host is already registered.
    #[error("A host is already registered")]
    AlreadyRegistered,
    /// No bootstrap token is configured.
    #[error("Host registration is disabled (no bootstrap token configured)")]
    RegistrationDisabled,
    /// The bootstrap token is missing or wrong.
    #[error("Invalid bootstrap token")]
    BootstrapUnauthorized,
    /// A message did not decode.
    #[error("Invalid request body")]
    InvalidBody,
    /// The password, login id, or seat was wrong.
    #[error("Login failed")]
    InvalidLogin,
    /// Too many failures or too many logins in flight.
    #[error("Too many failed login attempts; try again later")]
    Locked,
}

impl AuthError {
    /// HTTP status for the error.
    #[must_use]
    pub fn status(self) -> u16 {
        match self {
            AuthError::AlreadyRegistered => 409,
            AuthError::RegistrationDisabled => 403,
            AuthError::BootstrapUnauthorized | AuthError::InvalidLogin => 401,
            AuthError::InvalidBody => 400,
            AuthError::Locked => 429,
        }
    }

    /// Stable machine code for the error.
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            AuthError::AlreadyRegistered => "already_registered",
            AuthError::RegistrationDisabled => "registration_disabled",
            AuthError::BootstrapUnauthorized => "bootstrap_unauthorized",
            AuthError::InvalidBody => "invalid_body",
            AuthError::InvalidLogin => "invalid_login",
            AuthError::Locked => "login_locked",
        }
    }
}

/// `auth/server-setup.json`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupFile {
    server_setup: String,
}

/// `auth/host.json`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostFile {
    registration_record: String,
    created_at: String,
}

/// A login between start and finish.
struct Pending {
    state: ServerLogin<Suite>,
    user: String,
    /// The user at the address that started the login; lockouts and the per-user pending cap count per holder.
    holder: String,
    expires: Instant,
}

/// Failed logins for one user identifier.
#[derive(Debug, Clone, Copy)]
struct Lockout {
    failures: u32,
    until: Instant,
}

/// A finished OPAQUE login whose seat still has to be checked.
#[derive(Debug)]
pub struct Proven {
    /// The user identifier that logged in.
    pub user: String,
    /// The user at the address that proved it, for [`HostAuth::settle`].
    pub holder: String,
    /// The shared session key, base64url.
    pub session_key: String,
}

/// Host registration and login state.
pub struct HostAuth {
    dir: PathBuf,
    setup: ServerSetup<Suite>,
    registration: Option<ServerRegistration<Suite>>,
    bootstrap: Option<Secret>,
    lockout_base: Duration,
    lockout_max: Duration,
    pending: HashMap<String, Pending>,
    lockouts: HashMap<String, Lockout>,
}

impl std::fmt::Debug for HostAuth {
    /// Shows whether a host is registered; keys and states stay hidden.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostAuth").field("registered", &self.registration.is_some()).finish_non_exhaustive()
    }
}

impl HostAuth {
    /// Opens `<dataDir>/auth`, creating the server setup on first run.
    ///
    /// # Errors
    /// Fails when the stored files are unreadable or invalid.
    pub fn open(data_dir: &Path, config: &AuthConfig) -> anyhow::Result<Self> {
        let dir = data_dir.join("auth");
        let setup_path = dir.join("server-setup.json");
        let setup = if let Some(file) = read_json::<SetupFile>(&setup_path)? {
            let bytes = decode(&file.server_setup).context("server-setup.json is not base64url")?;
            ServerSetup::<Suite>::deserialize(&bytes).map_err(|err| anyhow::anyhow!("server-setup.json is invalid: {err:?}"))?
        } else {
            let setup = ServerSetup::<Suite>::new(&mut OsRng);
            write_json(&setup_path, &SetupFile { server_setup: encode(&setup.serialize()) })?;
            setup
        };
        let registration = read_json::<HostFile>(&dir.join("host.json"))?
            .map(|file| {
                let bytes = decode(&file.registration_record).context("host.json is not base64url")?;
                ServerRegistration::<Suite>::deserialize(&bytes).map_err(|err| anyhow::anyhow!("host.json is invalid: {err:?}"))
            })
            .transpose()?;
        Ok(Self {
            dir,
            setup,
            registration,
            bootstrap: config.bootstrap_token.clone(),
            lockout_base: Duration::from_millis(config.login_lockout_base_ms),
            lockout_max: Duration::from_millis(config.login_lockout_max_ms),
            pending: HashMap::new(),
            lockouts: HashMap::new(),
        })
    }

    /// True once a host has registered.
    #[must_use]
    pub fn registered(&self) -> bool {
        self.registration.is_some()
    }

    /// Answers a registration request.
    ///
    /// # Errors
    /// Fails when a host exists, the token is wrong, or the request does not decode.
    pub fn register_start(&self, token: Option<&str>, user: &str, request: &str) -> Result<String, AuthError> {
        self.check_registration(token)?;
        let user = checked_user(user)?;
        let request = opaque_ke::RegistrationRequest::<Suite>::deserialize(&decode(request)?).map_err(invalid)?;
        let started = ServerRegistration::<Suite>::start(&self.setup, request, user.as_bytes()).map_err(invalid)?;
        Ok(encode(&started.message.serialize()))
    }

    /// Stores the finished registration.
    ///
    /// # Errors
    /// Fails when a host exists, the token is wrong, the record does not decode, or it cannot be saved.
    pub fn register_finish(&mut self, token: Option<&str>, record: &str, created_at: String) -> Result<(), AuthError> {
        self.check_registration(token)?;
        let upload = opaque_ke::RegistrationUpload::<Suite>::deserialize(&decode(record)?).map_err(invalid)?;
        let registration = ServerRegistration::<Suite>::finish(upload);
        let file = HostFile { registration_record: encode(&registration.serialize()), created_at };
        write_json(&self.dir.join("host.json"), &file).map_err(|err| {
            tracing::error!(error = %format_args!("{err:#}"), "auth.registration.save.failed");
            AuthError::InvalidBody
        })?;
        self.registration = Some(registration);
        Ok(())
    }

    /// Starts a login; returns the login id and the server's response.
    ///
    /// # Errors
    /// Fails when the user is locked out or the request does not decode.
    pub fn login_start(&mut self, user: &str, request: &str, now: Instant) -> Result<(String, String), AuthError> {
        self.login_start_from(user, request, "", now)
    }

    /// Starts a login from address `from`: another address's failures and pending logins never affect this one.
    ///
    /// # Errors
    /// Fails when the user is locked out at this address or the request does not decode.
    pub fn login_start_from(&mut self, user: &str, request: &str, from: &str, now: Instant) -> Result<(String, String), AuthError> {
        let user = checked_user(user)?.to_owned();
        let holder = format!("{user}@{from}");
        self.check_lockout(&holder, now)?;
        self.pending.retain(|_, pending| pending.expires > now);
        self.evict_oldest(|pending| pending.holder == holder, MAX_PENDING_PER_USER);
        self.evict_oldest(|_| true, MAX_PENDING);
        let request = CredentialRequest::<Suite>::deserialize(&decode(request)?).map_err(invalid)?;
        let parameters = ServerLoginStartParameters {
            context: None,
            identifiers: Identifiers { client: None, server: Some(SERVER_IDENTIFIER.as_bytes()) },
        };
        let started =
            ServerLogin::start(&mut OsRng, &self.setup, self.registration.clone(), request, user.as_bytes(), parameters)
                .map_err(invalid)?;
        let login_id = random_token(LOGIN_ID_BYTES);
        let response = encode(&started.message.serialize());
        self.pending.insert(login_id.clone(), Pending { state: started.state, user, holder, expires: now + LOGIN_TTL });
        Ok((login_id, response))
    }

    /// Finishes a login; the caller must still check the seat and then call [`HostAuth::settle`].
    ///
    /// # Errors
    /// Fails when the login id is unknown or expired, the user is locked out, or the proof is wrong.
    pub fn login_finish(&mut self, login_id: &str, finish: &str, now: Instant) -> Result<Proven, AuthError> {
        let pending = self.pending.remove(login_id).filter(|pending| pending.expires > now).ok_or(AuthError::InvalidLogin)?;
        self.check_lockout(&pending.holder, now)?;
        let finalization = decode(finish).ok().and_then(|bytes| CredentialFinalization::<Suite>::deserialize(&bytes).ok());
        let Some(finished) = finalization.and_then(|message| pending.state.finish(message).ok()) else {
            self.settle(&pending.holder, false, now);
            return Err(AuthError::InvalidLogin);
        };
        Ok(Proven { user: pending.user, holder: pending.holder, session_key: encode(&finished.session_key) })
    }

    /// Records the outcome of a login: success clears the user's failures, failure locks them out for longer.
    pub fn settle(&mut self, user: &str, ok: bool, now: Instant) {
        if ok {
            self.lockouts.remove(user);
            return;
        }
        self.forget_quiet_lockouts(now);
        let failures = self.lockouts.get(user).map_or(0, |lockout| lockout.failures).saturating_add(1);
        let factor = 2u32.saturating_pow(failures - 1);
        let delay = self.lockout_base.saturating_mul(factor).min(self.lockout_max);
        self.lockouts.insert(user.to_owned(), Lockout { failures, until: now + delay });
    }

    /// Forgets users whose last lockout ended more than the longest lockout ago: their failures have
    /// decayed, and the table does not keep every user identifier that ever failed.
    fn forget_quiet_lockouts(&mut self, now: Instant) {
        let quiet = self.lockout_max;
        self.lockouts.retain(|_, lockout| lockout.until + quiet > now);
    }

    /// Drops the oldest pending logins matching `which` until fewer than `limit` remain, making room for a new one.
    fn evict_oldest(&mut self, which: impl Fn(&Pending) -> bool, limit: usize) {
        loop {
            let matching = self.pending.iter().filter(|(_, pending)| which(pending));
            if matching.clone().count() < limit {
                return;
            }
            let Some(oldest) = matching.min_by_key(|(_, pending)| pending.expires).map(|(id, _)| id.clone()) else { return };
            self.pending.remove(&oldest);
        }
    }

    /// Refuses registration when a host exists or the bootstrap token does not match.
    fn check_registration(&self, token: Option<&str>) -> Result<(), AuthError> {
        if self.registered() {
            return Err(AuthError::AlreadyRegistered);
        }
        let expected = self.bootstrap.as_ref().ok_or(AuthError::RegistrationDisabled)?;
        match token {
            Some(token) if secrets_match(token, expected.expose()) => Ok(()),
            _ => Err(AuthError::BootstrapUnauthorized),
        }
    }

    /// Refuses a user inside a lockout window.
    fn check_lockout(&self, user: &str, now: Instant) -> Result<(), AuthError> {
        match self.lockouts.get(user) {
            Some(lockout) if lockout.until > now => Err(AuthError::Locked),
            _ => Ok(()),
        }
    }
}

/// Accepts user identifiers of 1 to 64 printable characters.
fn checked_user(user: &str) -> Result<&str, AuthError> {
    let ok = !user.is_empty() && user.len() <= MAX_USER_LEN && !user.chars().any(char::is_control);
    if ok { Ok(user) } else { Err(AuthError::InvalidBody) }
}

/// Maps any decoding or protocol error to a bad body; OPAQUE details are not shown to clients.
fn invalid<E>(_: E) -> AuthError {
    AuthError::InvalidBody
}

/// Unpadded base64url.
fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Decodes unpadded base64url.
fn decode(text: &str) -> Result<Vec<u8>, AuthError> {
    URL_SAFE_NO_PAD.decode(text.trim_end_matches('=')).map_err(invalid)
}

#[cfg(test)]
mod tests {
    use opaque_ke::{ClientLogin, ClientLoginFinishParameters, ClientRegistration, ClientRegistrationFinishParameters};

    use super::*;

    fn config() -> AuthConfig {
        serde_json::from_value(serde_json::json!({ "bootstrapToken": "0123456789abcdef", "loginLockoutBaseMs": 1000 })).unwrap()
    }

    fn identifiers() -> Identifiers<'static> {
        Identifiers { client: None, server: Some(SERVER_IDENTIFIER.as_bytes()) }
    }

    fn register(auth: &mut HostAuth, password: &[u8]) {
        let start = ClientRegistration::<Suite>::start(&mut OsRng, password).unwrap();
        let response = auth.register_start(Some("0123456789abcdef"), "host", &encode(&start.message.serialize())).unwrap();
        let response = opaque_ke::RegistrationResponse::deserialize(&decode(&response).unwrap()).unwrap();
        let params = ClientRegistrationFinishParameters::new(identifiers(), None);
        let finish = start.state.finish(&mut OsRng, password, response, params).unwrap();
        auth.register_finish(Some("0123456789abcdef"), &encode(&finish.message.serialize()), "now".into()).unwrap();
    }

    fn login(auth: &mut HostAuth, password: &[u8], now: Instant) -> Result<Proven, AuthError> {
        let start = ClientLogin::<Suite>::start(&mut OsRng, password).unwrap();
        let (id, response) = auth.login_start("host", &encode(&start.message.serialize()), now)?;
        let response = opaque_ke::CredentialResponse::deserialize(&decode(&response).unwrap()).unwrap();
        let params = ClientLoginFinishParameters::new(None, identifiers(), None);
        let finish = match start.state.finish(password, response, params) {
            Ok(finish) => encode(&finish.message.serialize()),
            Err(_) => encode(&[0u8; 64]),
        };
        auth.login_finish(&id, &finish, now)
    }

    #[test]
    fn a_registered_host_logs_in_and_a_wrong_password_locks_out() {
        let dir = tempfile::tempdir().unwrap();
        let mut auth = HostAuth::open(dir.path(), &config()).unwrap();
        register(&mut auth, b"hunter22");
        let now = Instant::now();
        assert!(login(&mut auth, b"hunter22", now).is_ok());
        assert_eq!(login(&mut auth, b"wrong", now).unwrap_err(), AuthError::InvalidLogin);
        assert_eq!(login(&mut auth, b"hunter22", now).unwrap_err(), AuthError::Locked);
        assert!(login(&mut auth, b"hunter22", now + Duration::from_secs(2)).is_ok());
    }

    #[test]
    fn registration_needs_the_token_and_happens_once() {
        let dir = tempfile::tempdir().unwrap();
        let mut auth = HostAuth::open(dir.path(), &config()).unwrap();
        assert_eq!(auth.register_start(Some("wrong-token-xxxxx"), "host", "AA").unwrap_err(), AuthError::BootstrapUnauthorized);
        assert_eq!(auth.register_start(None, "host", "AA").unwrap_err(), AuthError::BootstrapUnauthorized);
        register(&mut auth, b"pw");
        assert_eq!(auth.register_start(Some("0123456789abcdef"), "host", "AA").unwrap_err(), AuthError::AlreadyRegistered);
        let reopened = HostAuth::open(dir.path(), &config()).unwrap();
        assert!(reopened.registered());
    }

    #[test]
    fn failures_decay_and_their_entries_go_once_the_user_stays_quiet() {
        let dir = tempfile::tempdir().unwrap();
        let mut auth = HostAuth::open(dir.path(), &config()).unwrap();
        let now = Instant::now();
        for user in ["a", "b", "c"] {
            for _ in 0..4 {
                auth.settle(user, false, now);
            }
        }
        let quiet = now + Duration::from_secs(8) + auth.lockout_max;
        auth.settle("d", false, quiet);
        assert_eq!(auth.lockouts.len(), 1, "lockouts of quiet users are kept forever");
        auth.settle("a", false, quiet);
        assert!(auth.check_lockout("a", quiet + auth.lockout_base).is_ok(), "old failures still double the lockout");
    }

    #[test]
    fn unknown_login_ids_fail() {
        let dir = tempfile::tempdir().unwrap();
        let mut auth = HostAuth::open(dir.path(), &config()).unwrap();
        assert_eq!(auth.login_finish("nope", "AA", Instant::now()).unwrap_err(), AuthError::InvalidLogin);
    }
}
