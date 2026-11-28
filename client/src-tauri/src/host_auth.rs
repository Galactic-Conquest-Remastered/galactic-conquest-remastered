// Host login over OPAQUE in the shell, so a generated host password never reaches the webview.
use std::fmt;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use opaque_ke::key_exchange::tripledh::TripleDh;
use opaque_ke::{
    CipherSuite, ClientLogin, ClientLoginFinishParameters, ClientRegistration, ClientRegistrationFinishParameters,
    CredentialResponse, Identifiers, RegistrationResponse, Ristretto255,
};
use rand_core06::OsRng;
use reqwest::Url;
use serde::Deserialize;
use tauri::AppHandle;

use crate::host_secrets;

/// The server's OPAQUE identity, bound into every registration and login (gc-server `SERVER_IDENTIFIER`).
const SERVER_IDENTIFIER: &str = "battlefront-conquest";
/// The one host account name.
const HOST_USER: &str = "host";
/// Header carrying the bootstrap token on registration.
const BOOTSTRAP_HEADER: &str = "x-gc-bootstrap-token";
/// Random bytes in a generated host password (256 bits).
const PASSWORD_BYTES: usize = 32;
/// Longest wait for one auth request.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Argon2id memory in KiB, iterations and lanes: `@serenity-kit/opaque` 0.9's default ("memory-constrained"), so
/// passwords registered by the earlier webview client still log in.
const ARGON2_MEMORY_KIB: u32 = 1 << 16;
const ARGON2_ITERATIONS: u32 = 3;
const ARGON2_LANES: u32 = 4;

/// The OPAQUE suite the server speaks: ristretto255, triple DH, and Argon2id stretching on this side.
struct Suite;

impl CipherSuite for Suite {
    type OprfCs = Ristretto255;
    type KeGroup = Ristretto255;
    type KeyExchange = TripleDh;
    type Ksf = argon2::Argon2<'static>;
}

/// The seat that becomes the host once the login is proven.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seat {
    #[serde(rename = "matchID")]
    match_id: String,
    #[serde(rename = "playerID")]
    player_id: String,
    credentials: String,
}

impl fmt::Debug for Seat {
    // Hides the seat credentials.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Seat").field("match_id", &self.match_id).field("player_id", &self.player_id).finish_non_exhaustive()
    }
}

/// Hosts a campaign on this PC: generates the host password, registers it, makes `seat` the host, and keeps the
/// password in secure storage. The webview never sees the password.
#[tauri::command]
pub async fn host_claim_local(app: AppHandle, origin: String, bootstrap_token: String, seat: Seat) -> Result<(), String> {
    let api = AuthApi::new(&origin)?;
    let password = generate_password()?;
    api.register(&password, &bootstrap_token).await?;
    api.login(&password, &seat).await?;
    host_secrets::store_host_secret(&app, storage_key(&seat.match_id), password)
}

/// Claims the host seat on a server someone runs: registers `password` first when a bootstrap token is given, then
/// logs in so `seat` becomes the host, and remembers the password.
#[tauri::command]
pub async fn host_claim_remote(
    app: AppHandle,
    origin: String,
    password: String,
    bootstrap_token: Option<String>,
    seat: Seat,
) -> Result<(), String> {
    let api = AuthApi::new(&origin)?;
    if let Some(token) = bootstrap_token.as_deref().filter(|token| !token.is_empty()) {
        api.register(&password, token).await?;
    }
    api.login(&password, &seat).await?;
    if let Err(error) = host_secrets::store_host_secret(&app, storage_key(&seat.match_id), password) {
        // The seat is already the host; only the remembered password is lost.
        crate::app_log::error("host_auth", &format!("Could not remember the host password: {error}"));
    }
    Ok(())
}

/// Secure-storage key of a campaign's host password.
fn storage_key(match_id: &str) -> String {
    format!("host-opaque:{match_id}")
}

/// A random 32-byte host password, base64url without padding.
fn generate_password() -> Result<String, String> {
    let mut bytes = [0u8; PASSWORD_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| format!("Could not generate the host password: {error}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// The Argon2id settings both sides of a password must share.
fn stretching() -> Result<argon2::Argon2<'static>, String> {
    let params = argon2::Params::new(ARGON2_MEMORY_KIB, ARGON2_ITERATIONS, ARGON2_LANES, None)
        .map_err(|error| format!("Invalid key stretching settings: {error}"))?;
    Ok(argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params))
}

/// The identities bound into the protocol: no client name, the server's fixed name.
fn identifiers() -> Identifiers<'static> {
    Identifiers { client: None, server: Some(SERVER_IDENTIFIER.as_bytes()) }
}

/// The campaign origin the webview talks to: plain http on this machine (the local master or the pin proxy).
/// Anything else is refused, so this command can never send a password elsewhere.
fn loopback_origin(origin: &str) -> Result<Url, String> {
    let url = Url::parse(origin.trim_end_matches('/')).map_err(|_| "The campaign address is not valid.".to_string())?;
    let host = url.host_str().unwrap_or_default().trim_start_matches('[').trim_end_matches(']');
    let loopback = host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
    let plain = url.scheme() == "http" && url.username().is_empty() && url.password().is_none();
    if !(loopback && plain && url.query().is_none() && url.fragment().is_none()) {
        return Err("Host login only goes through this PC's campaign connection.".to_string());
    }
    Ok(url)
}

/// The server's `/v1/auth/host` routes behind one loopback origin.
struct AuthApi {
    http: reqwest::Client,
    root: String,
}

impl AuthApi {
    /// A client for `origin` (see [`loopback_origin`]), with no proxy and no redirects.
    fn new(origin: &str) -> Result<Self, String> {
        let url = loopback_origin(origin)?;
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|error| format!("Could not start the host login: {error}"))?;
        Ok(Self { http, root: format!("{}/v1/auth/host", url.as_str().trim_end_matches('/')) })
    }

    /// Registers `password` as the host password; the bootstrap token proves this is the server's operator.
    async fn register(&self, password: &str, bootstrap_token: &str) -> Result<(), String> {
        let start = ClientRegistration::<Suite>::start(&mut OsRng, password.as_bytes()).map_err(protocol_error)?;
        let reply: RegisterStart = self
            .post("register/start", Some(bootstrap_token), serde_json::json!({
                "userIdentifier": HOST_USER,
                "registrationRequest": encode(&start.message.serialize()),
            }))
            .await?;
        let response = RegistrationResponse::<Suite>::deserialize(&decode(&reply.registration_response)?).map_err(protocol_error)?;
        let password = password.to_owned();
        let record = stretch(move || {
            let ksf = stretching()?;
            let params = ClientRegistrationFinishParameters::new(identifiers(), Some(&ksf));
            let finish = start.state.finish(&mut OsRng, password.as_bytes(), response, params).map_err(protocol_error)?;
            Ok(encode(&finish.message.serialize()))
        })
        .await?;
        self.send("register/finish", Some(bootstrap_token), serde_json::json!({ "registrationRecord": record })).await?;
        Ok(())
    }

    /// Proves the host password and binds `seat` as the campaign host.
    async fn login(&self, password: &str, seat: &Seat) -> Result<(), String> {
        let start = ClientLogin::<Suite>::start(&mut OsRng, password.as_bytes()).map_err(protocol_error)?;
        let reply: LoginStart = self
            .post("login/start", None, serde_json::json!({
                "userIdentifier": HOST_USER,
                "startLoginRequest": encode(&start.message.serialize()),
            }))
            .await?;
        let response = CredentialResponse::<Suite>::deserialize(&decode(&reply.login_response)?).map_err(protocol_error)?;
        let password = password.to_owned();
        let finish = stretch(move || {
            let ksf = stretching()?;
            let params = ClientLoginFinishParameters::new(None, identifiers(), Some(&ksf));
            let finish = start.state.finish(password.as_bytes(), response, params).map_err(|_| "invalid_login".to_string())?;
            Ok(encode(&finish.message.serialize()))
        })
        .await?;
        let done: LoginFinish = self
            .post("login/finish", None, serde_json::json!({
                "loginId": reply.login_id,
                "finishLoginRequest": finish,
                "matchID": seat.match_id,
                "playerID": seat.player_id,
                "credentials": seat.credentials,
            }))
            .await?;
        if done.session.session_key.is_empty() {
            return Err("invalid_response".to_string());
        }
        Ok(())
    }

    /// POSTs JSON and reads a JSON reply.
    async fn post<T: serde::de::DeserializeOwned>(&self, route: &str, bootstrap: Option<&str>, body: serde_json::Value) -> Result<T, String> {
        let response = self.send(route, bootstrap, body).await?;
        response.json::<T>().await.map_err(|_| "invalid_response".to_string())
    }

    /// POSTs JSON; a non-success status becomes the server's error code.
    async fn send(&self, route: &str, bootstrap: Option<&str>, body: serde_json::Value) -> Result<reqwest::Response, String> {
        let mut request = self.http.post(format!("{}/{route}", self.root)).json(&body);
        if let Some(token) = bootstrap {
            request = request.header(BOOTSTRAP_HEADER, token);
        }
        let response = request.send().await.map_err(|_| "Could not reach the campaign server.".to_string())?;
        if response.status().is_success() {
            return Ok(response);
        }
        Err(error_code(&response.text().await.unwrap_or_default()))
    }
}

/// Runs password stretching (about a second of CPU) off the async runtime.
async fn stretch(work: impl FnOnce() -> Result<String, String> + Send + 'static) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| format!("Host login stopped: {error}"))?
}

/// The server's error code from an error body (`{"error":"code"}` or `{"error":{"code":"..."}}`).
fn error_code(body: &str) -> String {
    let value: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    let error = &value["error"];
    error.as_str().or_else(|| error["code"].as_str()).unwrap_or("request_failed").to_string()
}

/// A protocol failure as the code the webview shows.
fn protocol_error(_error: opaque_ke::errors::ProtocolError) -> String {
    "invalid_response".to_string()
}

/// Base64url without padding, the wire format of every OPAQUE message.
fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Decodes base64url, with or without padding.
fn decode(text: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD.decode(text.trim_end_matches('=')).map_err(|_| "invalid_response".to_string())
}

/// `register/start` reply.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterStart {
    registration_response: String,
}

/// `login/start` reply.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginStart {
    login_id: String,
    login_response: String,
}

/// `login/finish` reply.
#[derive(Deserialize)]
struct LoginFinish {
    session: Session,
}

/// The host session the server opened.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    session_key: String,
}

#[cfg(test)]
mod tests {
    use opaque_ke::{CredentialFinalization, CredentialRequest, RegistrationRequest, RegistrationUpload, ServerLogin,
        ServerLoginStartParameters, ServerRegistration, ServerSetup};

    use super::*;

    /// A registration record and server setup made by `@serenity-kit/opaque` 0.9 (its default stretching) for
    /// `FIXTURE_PASSWORD`; see `tests/fixtures/serenity-opaque.json`.
    const FIXTURE: &str = include_str!("../tests/fixtures/serenity-opaque.json");
    const FIXTURE_PASSWORD: &str = "correct horse battery staple";

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        server_setup: String,
        registration_record: String,
    }

    /// Runs this client's login against an in-process server holding `record`; true when the login is proven.
    fn logs_in(setup: &ServerSetup<Suite>, record: ServerRegistration<Suite>, password: &str) -> bool {
        let start = ClientLogin::<Suite>::start(&mut OsRng, password.as_bytes()).unwrap();
        let request = CredentialRequest::deserialize(&start.message.serialize()).unwrap();
        let params = ServerLoginStartParameters { context: None, identifiers: identifiers() };
        let server = ServerLogin::start(&mut OsRng, setup, Some(record), request, HOST_USER.as_bytes(), params).unwrap();
        let response = CredentialResponse::deserialize(&server.message.serialize()).unwrap();
        let ksf = stretching().unwrap();
        let Ok(finish) = start.state.finish(password.as_bytes(), response, ClientLoginFinishParameters::new(None, identifiers(), Some(&ksf))) else {
            return false;
        };
        let finalization = CredentialFinalization::deserialize(&finish.message.serialize()).unwrap();
        server.state.finish(finalization).is_ok()
    }

    #[test]
    fn a_password_registered_by_the_old_webview_client_still_logs_in() {
        let fixture: Fixture = serde_json::from_str(FIXTURE).unwrap();
        let setup = ServerSetup::<Suite>::deserialize(&decode(&fixture.server_setup).unwrap()).unwrap();
        let upload = RegistrationUpload::<Suite>::deserialize(&decode(&fixture.registration_record).unwrap()).unwrap();
        let record = ServerRegistration::finish(upload);
        assert!(logs_in(&setup, record.clone(), FIXTURE_PASSWORD));
        assert!(!logs_in(&setup, record, "wrong password"));
    }

    #[test]
    fn a_password_registered_here_logs_in_here() {
        let setup = ServerSetup::<Suite>::new(&mut OsRng);
        let password = generate_password().unwrap();
        let start = ClientRegistration::<Suite>::start(&mut OsRng, password.as_bytes()).unwrap();
        let request = RegistrationRequest::deserialize(&start.message.serialize()).unwrap();
        let server = ServerRegistration::start(&setup, request, HOST_USER.as_bytes()).unwrap();
        let ksf = stretching().unwrap();
        let params = ClientRegistrationFinishParameters::new(identifiers(), Some(&ksf));
        let finish = start.state.finish(&mut OsRng, password.as_bytes(), server.message, params).unwrap();
        let record = ServerRegistration::finish(finish.message);
        assert!(logs_in(&setup, record, &password));
    }

    #[test]
    fn generated_passwords_are_long_and_differ() {
        let (a, b) = (generate_password().unwrap(), generate_password().unwrap());
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
    }

    #[test]
    fn only_plain_http_on_this_machine_is_accepted() {
        for ok in ["http://127.0.0.1:8000", "http://127.0.0.1:5123/gc-abc", "http://localhost:1420/", "http://[::1]:9"] {
            assert!(loopback_origin(ok).is_ok(), "{ok}");
        }
        for bad in [
            "https://127.0.0.1:8000",
            "http://192.168.1.20:8000",
            "http://example.com",
            "http://user:pw@127.0.0.1:8000",
            "http://127.0.0.1:8000/?x=1",
            "file:///C:/x",
            "not a url",
        ] {
            assert!(loopback_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn server_error_bodies_become_their_codes() {
        assert_eq!(error_code(r#"{"error":{"code":"invalid_login","message":"x"}}"#), "invalid_login");
        assert_eq!(error_code(r#"{"error":"join_denied"}"#), "join_denied");
        assert_eq!(error_code("<html>"), "request_failed");
    }

    #[test]
    fn seat_debug_hides_the_credentials() {
        let seat = Seat { match_id: "m".into(), player_id: "p".into(), credentials: "secret-credentials".into() };
        assert!(!format!("{seat:?}").contains("secret-credentials"));
    }
}
