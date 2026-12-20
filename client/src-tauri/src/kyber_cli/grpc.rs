// gRPC Client.JoinServer against the injected module, after a Kyber API lookup.
use std::time::Duration;

use tonic::metadata::MetadataValue;
use tonic::service::Interceptor;
use tonic::transport::{Channel, ClientTlsConfig, Endpoint};
use tonic::{Request, Status};

use super::join::{self, JoinCall, ProxyEndpoint, ResolvedServer};

const API_ORIGIN: &str = "https://api-rpc.prod.kyber.gg";
const LAUNCHER_DSID: &str = "53ff61a4-b751-40f6-a0c8-31d362f29936";

mod api {
    // Generated from proto/kyber_api_min.proto.
    tonic::include_proto!("kyber_api");
}

mod interface {
    // Generated from proto/kyber_interface_min.proto.
    tonic::include_proto!("kyber_interface");
}

// Looks up the server, mints a join token, and calls the parked game. Password is not logged.
#[allow(dead_code)]
pub fn join_running(port: u16, server_id: &str, password: &str, kyber_token: &str) -> Result<(), String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| redact(&error.to_string(), password, kyber_token, ""))?;
    runtime
        .block_on(join_running_async(port, server_id, password, kyber_token))
        .map_err(|error| redact(&error, password, kyber_token, ""))
}

// Async body for join_running.
async fn join_running_async(
    port: u16,
    server_id: &str,
    password: &str,
    kyber_token: &str,
) -> Result<(), String> {
    let api = api_channel().await?;
    let server = fetch_server(&api, server_id, kyber_token).await?;
    let proxy = if server.requires_proxy {
        Some(fetch_proxy(&api, kyber_token).await?)
    } else {
        None
    };
    let join_token = create_join_token(&api, server_id, password, kyber_token).await?;
    let call = join::build_join_call(server_id, &server, proxy.as_ref(), &join_token)?;
    signal_game(port, &call)
        .await
        .map_err(|error| redact(&error, password, kyber_token, &join_token))
}

// Opens a TLS channel to the public Kyber API.
async fn api_channel() -> Result<Channel, String> {
    let tls = ClientTlsConfig::new().with_native_roots();
    Endpoint::from_static(API_ORIGIN)
        .tls_config(tls)
        .map_err(|error| format!("Could not configure the Kyber API channel: {error}"))?
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(8))
        .connect()
        .await
        .map_err(|error| format!("Could not reach the Kyber API: {error}"))
}

// GetServer for this match id.
async fn fetch_server(channel: &Channel, server_id: &str, kyber_token: &str) -> Result<ResolvedServer, String> {
    let mut client = api::server_browser_client::ServerBrowserClient::with_interceptor(
        channel.clone(),
        auth_interceptor(kyber_token),
    );
    let response = client
        .get_server(api::ServerRequest {
            id: server_id.to_string(),
        })
        .await
        .map_err(|error| format!("Could not look up the Kyber server: {error}"))?;
    let server = response.into_inner();
    Ok(ResolvedServer {
        requires_proxy: server.requires_proxy,
        ip: server.ip,
        port: server.port,
    })
}

// First proxy in the list. The CLI picks by latency; we take the first reachable record.
async fn fetch_proxy(channel: &Channel, kyber_token: &str) -> Result<ProxyEndpoint, String> {
    let mut client =
        api::proxy_client::ProxyClient::with_interceptor(channel.clone(), auth_interceptor(kyber_token));
    let response = client
        .get_list(api::Empty {})
        .await
        .map_err(|error| format!("Could not list Kyber proxies: {error}"))?;
    let ip = response
        .into_inner()
        .proxies
        .into_iter()
        .map(|proxy| proxy.ip)
        .find(|ip| !ip.trim().is_empty())
        .ok_or_else(|| "Kyber proxy list was empty.".to_string())?;
    Ok(ProxyEndpoint { ip })
}

// CreateJoinToken. The password is a protobuf field on this call and nowhere else.
async fn create_join_token(
    channel: &Channel,
    server_id: &str,
    password: &str,
    kyber_token: &str,
) -> Result<String, String> {
    let mut client = api::client_server_client::ClientServerClient::with_interceptor(
        channel.clone(),
        auth_interceptor(kyber_token),
    );
    let response = client
        .create_join_token(api::JoinTokenRequest {
            server: server_id.to_string(),
            password: password.to_string(),
        })
        .await
        .map_err(|error| format!("Could not create a Kyber join token: {error}"))?;
    let token = response.into_inner().token;
    if token.is_empty() {
        return Err("Kyber returned an empty join token.".to_string());
    }
    Ok(token)
}

// One listen-server start. Password is a protobuf field and is redacted from errors.
pub(super) struct ListenSpec {
    pub name: String,
    pub map: String,
    pub mode: String,
    pub password: String,
    pub max_players: u32,
    pub ready_timeout: Duration,
}

// StartServer, then poll GetInfo until the module has registered an id.
pub(super) fn host_server(port: u16, spec: ListenSpec) -> Result<String, String> {
    let password = spec.password.clone();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| redact(&error.to_string(), &password, "", ""))?;
    runtime
        .block_on(host_server_async(port, &spec))
        .map_err(|error| redact(&error, &password, "", ""))
}

// Builds the StartServer body. One map, the match password, no proximity chat.
pub(super) fn listen_request(spec: &ListenSpec) -> interface::StartServerRequest {
    interface::StartServerRequest {
        map_rotation: vec![interface::LevelSetup {
            map: spec.map.clone(),
            mode: spec.mode.clone(),
            map_name: None,
            mode_name: None,
        }],
        name: spec.name.clone(),
        password: spec.password.clone(),
        description: String::new(),
        max_players: spec.max_players,
        proximity_chat: false,
    }
}

// Async body for host_server.
async fn host_server_async(port: u16, spec: &ListenSpec) -> Result<String, String> {
    let channel = module_channel(port, Duration::from_secs(30)).await?;
    let before = get_info(&channel).await?;
    let previous_id = registered_id(&before);
    let mut server = interface::server_client::ServerClient::new(channel.clone());
    server
        .start_server(module_request(listen_request(spec))?)
        .await
        .map_err(|error| format!("Kyber StartServer failed: {error}"))?;
    let deadline = tokio::time::Instant::now() + spec.ready_timeout;
    loop {
        let info = get_info(&channel).await?;
        if let Some(id) = registered_id(&info) {
            if previous_id.as_deref() != Some(id.as_str()) {
                return Ok(id);
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(
                "Timed out waiting for the listen server to register with Kyber.".to_string(),
            );
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

// Tells the injected module to leave the current match or stop the hosted server and return to FrontEnd.
pub(super) fn leave_server(port: u16) -> Result<(), String> {
    run_command(port, "Kyber.LeaveServer")
}

// Common.GetInfo on the injected module.
async fn get_info(channel: &Channel) -> Result<interface::CommonState, String> {
    let mut common = interface::common_client::CommonClient::new(channel.clone());
    let response = common
        .get_info(module_request(interface::Empty {})?)
        .await
        .map_err(|error| format!("Kyber GetInfo failed: {error}"))?;
    Ok(response.into_inner())
}

// Server id after Register. An empty id means Start ran and registration is still pending.
fn registered_id(state: &interface::CommonState) -> Option<String> {
    match &state.body {
        Some(interface::common_state::Body::Server(server)) => {
            let id = server.id.trim();
            if id.is_empty() {
                None
            } else {
                Some(id.to_string())
            }
        }
        _ => None,
    }
}

// Common.RunCommand on the injected module. The command is a console line with no leading slash.
pub(super) fn run_command(port: u16, command: &str) -> Result<(), String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    runtime.block_on(run_command_async(port, command))
}

// Async body for run_command.
async fn run_command_async(port: u16, command: &str) -> Result<(), String> {
    let channel = module_channel(port, Duration::from_secs(5)).await?;
    let mut common = interface::common_client::CommonClient::new(channel);
    common
        .run_command(module_request(interface::RunCommandRequest {
            command: command.to_string(),
        })?)
        .await
        .map_err(|error| format!("Kyber RunCommand failed: {error}"))?;
    Ok(())
}

// One GetInfo. None until the module has registered a server id, or the port is still down.
pub(super) fn poll_registered_id(port: u16) -> Option<String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    runtime.block_on(async {
        let channel = module_channel(port, Duration::from_secs(2)).await.ok()?;
        let info = get_info(&channel).await.ok()?;
        registered_id(&info)
    })
}

// The server a joined client is connected to, from one GetInfo; None when it is not connected, hosts, or the port is down.
pub(super) fn joined_server_id(port: u16) -> Option<String> {
    client_server_id(port).ok().flatten()
}

// The server a joined client is connected to, from one GetInfo: None when it is not connected or hosts; an error when
// the module did not answer.
pub(super) fn client_server_id(port: u16) -> Result<Option<String>, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    runtime.block_on(async {
        let channel = module_channel(port, Duration::from_secs(2)).await?;
        Ok(match get_info(&channel).await?.body {
            Some(interface::common_state::Body::Client(client)) if !client.server_id.trim().is_empty() => Some(client.server_id.trim().to_string()),
            _ => None,
        })
    })
}

// Unary Client.JoinServer on the module's localhost port.
async fn signal_game(port: u16, call: &JoinCall) -> Result<(), String> {
    let channel = module_channel(port, Duration::from_secs(5)).await?;
    let mut client = interface::client_client::ClientClient::new(channel);
    let kind = if call.proxied {
        interface::JoinServerType::Proxied
    } else {
        interface::JoinServerType::Direct
    };
    client
        .join_server(module_request(interface::JoinServerRequest {
            id: Some(call.server_id.clone()),
            r#type: kind as i32,
            ip: call.ip.clone(),
            port: call.port,
            spectate: false,
            join_token: call.join_token.clone(),
        })?)
        .await
        .map_err(|error| format!("Kyber JoinServer failed: {error}"))?;
    Ok(())
}

// Wraps a module RPC payload and attaches the per-launch bearer token when one is active.
fn module_request<T>(payload: T) -> Result<Request<T>, String> {
    module_request_with_token(payload, join::interface_token().as_deref())
}

// Wraps a module RPC payload with an explicit bearer token in `authorization`.
fn module_request_with_token<T>(payload: T, token: Option<&str>) -> Result<Request<T>, String> {
    let mut request = Request::new(payload);
    if let Some(token) = token.filter(|token| !token.is_empty()) {
        let value = MetadataValue::try_from(format!("Bearer {token}"))
            .map_err(|_| "Invalid Kyber interface token.".to_string())?;
        request.metadata_mut().insert("authorization", value);
    }
    Ok(request)
}

// Localhost channel to the injected module. Timeout is per RPC, not the whole poll.
async fn module_channel(port: u16, timeout: Duration) -> Result<Channel, String> {
    let endpoint = Endpoint::from_shared(format!("http://127.0.0.1:{port}"))
        .map_err(|error| format!("Bad interface address: {error}"))?
        .connect_timeout(Duration::from_millis(800))
        .timeout(timeout);
    endpoint
        .connect()
        .await
        .map_err(|error| format!("Kyber interface port {port} did not accept gRPC: {error}"))
}

// Attaches the same metadata the official launcher sends. Does not log the token.
fn auth_interceptor(token: &str) -> impl Interceptor + Clone {
    let token = token.to_string();
    let session = format!("{:032x}", std::process::id() as u128);
    move |mut request: Request<()>| -> Result<Request<()>, Status> {
        insert_meta(&mut request, "authorization", &token)?;
        insert_meta(&mut request, "x-session-id", &session)?;
        insert_meta(&mut request, "x-kv2-dsid", LAUNCHER_DSID)?;
        Ok(request)
    }
}

// Inserts one metadata value or fails the call.
fn insert_meta(request: &mut Request<()>, key: &'static str, value: &str) -> Result<(), Status> {
    let parsed = MetadataValue::try_from(value).map_err(|_| Status::unauthenticated("bad metadata"))?;
    request.metadata_mut().insert(key, parsed);
    Ok(())
}

// Strips password, account token, join token, and interface token from a message before it leaves this module.
fn redact(text: &str, password: &str, kyber_token: &str, join_token: &str) -> String {
    let interface_token = join::interface_token().unwrap_or_default();
    join::redact_secrets(text, &[password, kyber_token, join_token, interface_token.as_str()])
}

#[cfg(test)]
mod tests {
    use super::*;

    // Rotation is a single level and the password stays on the request.
    #[test]
    fn listen_request_is_one_level() {
        let spec = ListenSpec {
            name: "GC Hoth ground".to_string(),
            map: "Levels/MP/Hoth_01/Hoth_01".to_string(),
            mode: "PlanetaryBattles".to_string(),
            password: "match-secret".to_string(),
            max_players: 40,
            ready_timeout: Duration::from_secs(5),
        };
        let request = listen_request(&spec);
        assert_eq!(request.map_rotation.len(), 1);
        assert_eq!(request.map_rotation[0].map, "Levels/MP/Hoth_01/Hoth_01");
        assert_eq!(request.map_rotation[0].mode, "PlanetaryBattles");
        assert_eq!(request.name, "GC Hoth ground");
        assert_eq!(request.max_players, 40);
        assert!(!request.proximity_chat);
        assert_eq!(request.password, "match-secret");
    }

    // Module requests carry the Bearer authorization metadata when a token is present.
    #[test]
    fn module_request_attaches_bearer_token() {
        let with = module_request_with_token(interface::Empty {}, Some("abc123")).unwrap();
        assert_eq!(with.metadata().get("authorization").and_then(|v| v.to_str().ok()), Some("Bearer abc123"));
        let without = module_request_with_token(interface::Empty {}, None).unwrap();
        assert!(without.metadata().get("authorization").is_none());
    }

    // Live: joins the game parked on GC_LIVE_JOIN_PORT to Kyber server GC_LIVE_SERVER_ID (password GC_LIVE_PASSWORD),
    // with the token from `kyber_cli get_token` output saved in the file GC_LIVE_TOKEN_LOG.
    #[test]
    #[ignore]
    fn live_join_running_joins_a_parked_game() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
        let port: u16 = var("GC_LIVE_JOIN_PORT").parse().expect("port");
        let log = std::fs::read_to_string(var("GC_LIVE_TOKEN_LOG")).expect("token log");
        let token = super::super::auth::parse_kyber_token(&log).expect("no Kyber token in the log");
        let _ = rustls::crypto::ring::default_provider().install_default();
        join_running(port, &var("GC_LIVE_SERVER_ID"), &var("GC_LIVE_PASSWORD"), &token).expect("join");
    }
}
