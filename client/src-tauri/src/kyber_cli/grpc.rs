// gRPC calls against Kyber's injected localhost interface (StartServer, GetInfo, RunCommand).
use std::time::Duration;

use tonic::metadata::MetadataValue;
use tonic::transport::{Channel, Endpoint};
use tonic::Request;

use super::join;

mod interface {
    // Generated from proto/kyber_interface_min.proto.
    tonic::include_proto!("kyber_interface");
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
        .map_err(|error| redact(&error.to_string(), &password))?;
    runtime
        .block_on(host_server_async(port, &spec))
        .map_err(|error| redact(&error, &password))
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

// Strips password and interface token from a message before it leaves this module.
fn redact(text: &str, password: &str) -> String {
    let interface_token = join::interface_token().unwrap_or_default();
    join::redact_secrets(text, &[password, interface_token.as_str()])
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
}
