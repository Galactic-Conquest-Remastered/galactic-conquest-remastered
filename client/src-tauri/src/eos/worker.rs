//! The EOS thread: owns the SDK platform, signs in with Device ID, and moves tunnel packets.
//!
//! The SDK is not thread safe, so every EOS call happens here. Callbacks run inside
//! `EOS_Platform_Tick` on this thread and only queue events for the loop to handle.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ffi::{c_void, CStr, CString};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread;
use std::time::Duration;

use tokio::sync::oneshot;

use super::bridge;
use super::credentials::Credentials;
use super::ffi::{self, Api, EResult, Handle, ProductUserId};
use super::frame::MAX_PACKET;
use super::listing::Listing;
use super::lobby::{Context as LobbyContext, Lobbies, PublishReply, SearchReply};
use super::router::{Router, Sent, StreamEnds};

/// The P2P socket every Galactic Conquest stream uses.
const SOCKET_NAME: &str = "gc-conquest";
/// Sleep between loop passes with nothing to do.
const IDLE_SLEEP: Duration = Duration::from_millis(5);
/// Sleep between loop passes while packets flow.
const BUSY_SLEEP: Duration = Duration::from_millis(1);
/// Packets read per pass, so a flood cannot starve ticking.
const RECEIVE_BUDGET: usize = 512;
/// Most peer id handles cached at once; inactive peers are pruned before refusing new ones.
const MAX_PEERS: usize = 1024;
/// EOS outgoing queue cap; a full queue pushes back on the sending streams.
const OUTGOING_QUEUE_BYTES: u64 = 1 << 20;
/// EOS incoming queue cap.
const INCOMING_QUEUE_BYTES: u64 = 8 << 20;
/// The Connect display name; a fixed name keeps players' own names away from Epic.
const DISPLAY_NAME: &CStr = c"Player";
/// The device model stored with the Device ID.
const DEVICE_MODEL: &CStr = c"PC";

/// A request from the app's async side.
pub enum Command {
    /// Accept streams to gc-master on `port`; replies with this player's EOS id.
    HostOpen { port: u16, reply: oneshot::Sender<Result<String, String>> },
    /// Stop accepting and reset accepted streams.
    HostClose,
    /// Open a stream to the host `peer`.
    Dial { peer: String, reply: oneshot::Sender<Result<StreamEnds, String>> },
    /// Advertise the hosted campaign in the public browser.
    ListingPublish { listing: Listing, reply: PublishReply },
    /// Stop advertising the hosted campaign.
    ListingRemove,
    /// Find every advertised campaign.
    ListingSearch { reply: SearchReply },
    /// Release the SDK and end the thread.
    Shutdown,
}

/// What a callback reported, handled by the loop after the tick.
enum Event {
    DeviceId(EResult),
    LoggedIn { result: EResult, user: ProductUserId, continuance: *mut c_void },
    UserCreated { result: EResult, user: ProductUserId },
    AuthExpired,
    ConnectionRequest(Option<String>),
    ConnectionClosed { peer: Option<String>, reason: i32 },
    ConnectionEstablished { peer: Option<String>, reconnection: bool, network: i32 },
    NatType { result: EResult, nat: i32 },
    LobbyCreated { result: EResult, id: Option<String> },
    LobbyUpdated(EResult),
    SearchFound(EResult),
}

/// Where callbacks queue events; it also turns remote ids into strings while they are valid.
struct Sink {
    events: RefCell<VecDeque<Event>>,
    user_id_text: unsafe extern "C" fn(ProductUserId, *mut std::ffi::c_char, *mut i32) -> EResult,
}

impl Sink {
    /// Queues an event.
    fn push(&self, event: Event) {
        self.events.borrow_mut().push_back(event);
    }

    /// A remote id as text, read during the callback.
    fn id_text(&self, id: ProductUserId) -> Option<String> {
        let mut buffer = [0 as std::ffi::c_char; ffi::PRODUCT_USER_ID_BUFFER];
        let mut length = ffi::PRODUCT_USER_ID_BUFFER as i32;
        // SAFETY: the buffer holds the maximum id length plus its terminator.
        let result = unsafe { (self.user_id_text)(id, buffer.as_mut_ptr(), &mut length) };
        (result == ffi::SUCCESS)
            .then(|| unsafe { CStr::from_ptr(buffer.as_ptr()) }.to_string_lossy().into_owned())
    }
}

/// The sink behind a callback's client data.
///
/// # Safety
/// `data` must be the worker's boxed `Sink`, which outlives the platform.
unsafe fn sink<'a>(data: *mut c_void) -> &'a Sink {
    unsafe { &*(data as *const Sink) }
}

unsafe extern "C" fn on_device_id(info: *const ffi::CreateDeviceIdCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::DeviceId(info.ResultCode));
}

unsafe extern "C" fn on_login(info: *const ffi::LoginCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::LoggedIn {
        result: info.ResultCode,
        user: info.LocalUserId,
        continuance: info.ContinuanceToken,
    });
}

unsafe extern "C" fn on_user_created(info: *const ffi::CreateUserCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::UserCreated { result: info.ResultCode, user: info.LocalUserId });
}

unsafe extern "C" fn on_auth_expired(info: *const ffi::AuthExpirationCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::AuthExpired);
}

unsafe extern "C" fn on_connection_request(info: *const ffi::IncomingConnectionRequestInfo) {
    let info = unsafe { &*info };
    let sink = unsafe { sink(info.ClientData) };
    sink.push(Event::ConnectionRequest(sink.id_text(info.RemoteUserId)));
}

unsafe extern "C" fn on_connection_closed(info: *const ffi::RemoteConnectionClosedInfo) {
    let info = unsafe { &*info };
    let sink = unsafe { sink(info.ClientData) };
    sink.push(Event::ConnectionClosed { peer: sink.id_text(info.RemoteUserId), reason: info.Reason });
}

unsafe extern "C" fn on_connection_established(info: *const ffi::PeerConnectionEstablishedInfo) {
    let info = unsafe { &*info };
    let sink = unsafe { sink(info.ClientData) };
    sink.push(Event::ConnectionEstablished {
        peer: sink.id_text(info.RemoteUserId),
        reconnection: info.ConnectionType == 1,
        network: info.NetworkType,
    });
}

unsafe extern "C" fn on_nat_type(info: *const ffi::QueryNatTypeInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::NatType { result: info.ResultCode, nat: info.NATType });
}

/// A peer id cut to its first characters: enough to tell peers apart in the log.
fn short_id(peer: &str) -> &str {
    peer.get(..8).unwrap_or(peer)
}

/// A lobby id from a lobby callback, read while it is valid.
fn lobby_id(info: &ffi::LobbyCallbackInfo) -> Option<String> {
    // SAFETY: EOS passes a NUL-terminated id or null.
    (!info.LobbyId.is_null()).then(|| unsafe { CStr::from_ptr(info.LobbyId) }.to_string_lossy().into_owned())
}

pub(super) unsafe extern "C" fn on_lobby_created(info: *const ffi::LobbyCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::LobbyCreated { result: info.ResultCode, id: lobby_id(info) });
}

pub(super) unsafe extern "C" fn on_lobby_updated(info: *const ffi::LobbyCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::LobbyUpdated(info.ResultCode));
}

pub(super) unsafe extern "C" fn on_lobby_destroyed(info: *const ffi::LobbyCallbackInfo) {
    let info = unsafe { &*info };
    if info.ResultCode != ffi::SUCCESS {
        crate::app_log::warn("eos", &format!("destroying the campaign listing failed: code {}", info.ResultCode));
    }
}

pub(super) unsafe extern "C" fn on_search_found(info: *const ffi::FindCallbackInfo) {
    let info = unsafe { &*info };
    unsafe { sink(info.ClientData) }.push(Event::SearchFound(info.ResultCode));
}

/// Writes the SDK's own warnings and errors to the app log, where installed builds keep them.
unsafe extern "C" fn on_log(message: *const ffi::LogMessage) {
    let message = unsafe { &*message };
    let text = |pointer: *const std::ffi::c_char| {
        if pointer.is_null() {
            String::new()
        } else {
            unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned()
        }
    };
    let line = format!("{}: {}", text(message.Category), text(message.Message));
    if message.Level <= ffi::LOG_ERROR {
        crate::app_log::error("eos-sdk", &line);
    } else {
        crate::app_log::warn("eos-sdk", &line);
    }
}

/// Sign-in progress.
enum Login {
    Idle,
    Pending,
    Ready(ProductUserId),
}

/// A command parked until sign-in finishes.
enum Waiting {
    HostOpen { port: u16, reply: oneshot::Sender<Result<String, String>> },
    Dial { peer: String, reply: oneshot::Sender<Result<StreamEnds, String>> },
    ListingPublish { listing: Listing, reply: PublishReply },
    ListingSearch { reply: SearchReply },
}

/// The EOS thread's state.
struct Worker {
    api: Api,
    platform: Handle,
    connect: Handle,
    p2p: Handle,
    sink: Box<Sink>,
    socket: ffi::SocketId,
    runtime: tokio::runtime::Handle,
    login: Login,
    waiting: Vec<Waiting>,
    notifications_bound: bool,
    host_port: Option<u16>,
    router: Router,
    peers: HashMap<String, ProductUserId>,
    lobbies: Lobbies,
    _strings: Vec<CString>,
}

/// Starts the EOS thread asynchronously; fails when the SDK cannot start or refuses relay-only P2P.
pub async fn spawn_async(
    api: Api,
    credentials: Credentials,
    runtime: tokio::runtime::Handle,
) -> Result<Sender<Command>, String> {
    let (commands, inbox) = mpsc::channel();
    let (ready, started) = tokio::sync::oneshot::channel();
    thread::Builder::new()
        .name("eos".into())
        .spawn(move || match Worker::create(api, credentials, runtime) {
            Ok(worker) => {
                let _ = ready.send(Ok(()));
                worker.run(inbox);
            }
            Err(error) => {
                let _ = ready.send(Err(error));
            }
        })
        .map_err(|error| format!("Could not start the EOS thread: {error}"))?;
    started.await.map_err(|_| "The EOS thread stopped while starting".to_string())??;
    Ok(commands)
}

/// A C string for a credential; ids from the portal never hold a NUL.
fn c_string(text: &str) -> Result<CString, String> {
    CString::new(text).map_err(|_| "An EOS credential contains a NUL byte".to_string())
}

/// Calls `EOS_Shutdown` on drop if `Worker::create` fails after `EOS_Initialize` succeeded.
struct InitGuard<'a> {
    api: &'a Api,
    armed: bool,
}

impl Drop for InitGuard<'_> {
    fn drop(&mut self) {
        if self.armed {
            // SAFETY: `EOS_Initialize` succeeded and no `Worker` took ownership.
            unsafe { (self.api.Shutdown)() };
        }
    }
}

impl Worker {
    /// Initializes the SDK, creates the platform, and forces P2P through Epic's relays.
    fn create(api: Api, credentials: Credentials, runtime: tokio::runtime::Handle) -> Result<Self, String> {
        let name = c_string("galactic-conquest")?;
        let version = c_string(env!("CARGO_PKG_VERSION"))?;
        let initialize = ffi::InitializeOptions {
            ApiVersion: 5,
            AllocateMemoryFunction: std::ptr::null(),
            ReallocateMemoryFunction: std::ptr::null(),
            ReleaseMemoryFunction: std::ptr::null(),
            ProductName: name.as_ptr(),
            ProductVersion: version.as_ptr(),
            Reserved: std::ptr::null_mut(),
            SystemInitializeOptions: std::ptr::null_mut(),
            OverrideThreadAffinity: std::ptr::null_mut(),
        };
        // SAFETY: the options and their strings live for the call.
        let initialized = unsafe { (api.Initialize)(&initialize) };
        if initialized != ffi::SUCCESS && initialized != ffi::ALREADY_CONFIGURED {
            return Err(format!("EOS did not initialize: {}", api.result_text(initialized)));
        }
        let mut init_guard = InitGuard { api: &api, armed: initialized == ffi::SUCCESS };
        // SAFETY: `on_log` matches `EOS_LogMessageFunc`.
        unsafe {
            (api.Logging_SetCallback)(on_log);
            (api.Logging_SetLogLevel)(ffi::LOG_ALL_CATEGORIES, ffi::LOG_WARNING);
        }

        let strings = [
            credentials.product_id,
            credentials.sandbox_id,
            credentials.deployment_id,
            credentials.client_id,
            credentials.client_secret,
        ]
        .into_iter()
        .map(c_string)
        .collect::<Result<Vec<_>, _>>()?;
        let options = ffi::PlatformOptions {
            ApiVersion: 15,
            Reserved: std::ptr::null_mut(),
            ProductId: strings[0].as_ptr(),
            SandboxId: strings[1].as_ptr(),
            ClientCredentials: ffi::ClientCredentials { ClientId: strings[3].as_ptr(), ClientSecret: strings[4].as_ptr() },
            bIsServer: 0,
            EncryptionKey: std::ptr::null(),
            OverrideCountryCode: std::ptr::null(),
            OverrideLocaleCode: std::ptr::null(),
            DeploymentId: strings[2].as_ptr(),
            Flags: ffi::PF_DISABLE_OVERLAY,
            CacheDirectory: std::ptr::null(),
            TickBudgetInMilliseconds: 0,
            RTCOptions: std::ptr::null(),
            IntegratedPlatformOptionsContainerHandle: std::ptr::null_mut(),
            SystemSpecificOptions: std::ptr::null(),
            TaskNetworkTimeoutSeconds: std::ptr::null_mut(),
        };
        // SAFETY: the options and their strings live for the call.
        let platform = unsafe { (api.Platform_Create)(&options) };
        if platform.is_null() {
            return Err("EOS could not create its platform; check the EOS credentials in .env".into());
        }
        // SAFETY: `platform` is a live platform handle.
        let (connect, p2p, lobby) = unsafe {
            (
                (api.Platform_GetConnectInterface)(platform),
                (api.Platform_GetP2PInterface)(platform),
                (api.Platform_GetLobbyInterface)(platform),
            )
        };
        let relays = ffi::SetRelayControlOptions { ApiVersion: 1, RelayControl: ffi::FORCE_RELAYS };
        // SAFETY: `p2p` is the platform's P2P interface.
        let forced = unsafe { (api.P2P_SetRelayControl)(p2p, &relays) };
        if forced != ffi::SUCCESS {
            // SAFETY: nothing else holds the platform yet.
            unsafe { (api.Platform_Release)(platform) };
            return Err(format!("EOS refused relay-only connections: {}", api.result_text(forced)));
        }
        let queues = ffi::SetPacketQueueSizeOptions {
            ApiVersion: 1,
            IncomingPacketQueueMaxSizeBytes: INCOMING_QUEUE_BYTES,
            OutgoingPacketQueueMaxSizeBytes: OUTGOING_QUEUE_BYTES,
        };
        // SAFETY: as above.
        unsafe { (api.P2P_SetPacketQueueSize)(p2p, &queues) };
        let sink = Box::new(Sink { events: RefCell::new(VecDeque::new()), user_id_text: api.ProductUserId_ToString });
        let expiry = ffi::AddNotifyAuthExpirationOptions { ApiVersion: 1 };
        // SAFETY: the sink is boxed, so its address holds for the platform's life.
        unsafe {
            (api.Connect_AddNotifyAuthExpiration)(connect, &expiry, (&*sink as *const Sink).cast_mut().cast(), on_auth_expired)
        };
        init_guard.armed = false;
        drop(init_guard);
        Ok(Self {
            api,
            platform,
            connect,
            p2p,
            sink,
            socket: ffi::socket_id(SOCKET_NAME),
            runtime,
            login: Login::Idle,
            waiting: Vec::new(),
            notifications_bound: false,
            host_port: None,
            router: Router::default(),
            peers: HashMap::new(),
            lobbies: Lobbies::new(lobby),
            _strings: strings,
        })
    }

    /// Ticks the SDK and moves packets until shutdown.
    fn run(mut self, inbox: Receiver<Command>) {
        loop {
            let mut busy = false;
            loop {
                match inbox.try_recv() {
                    Ok(Command::Shutdown) | Err(TryRecvError::Disconnected) => {
                        self.release();
                        return;
                    }
                    Ok(command) => {
                        busy = true;
                        self.handle(command);
                    }
                    Err(TryRecvError::Empty) => break,
                }
            }
            // SAFETY: the platform lives until `release`.
            unsafe { (self.api.Platform_Tick)(self.platform) };
            self.handle_events();
            busy |= self.receive();
            self.router.deliver();
            self.flush();
            thread::sleep(if busy { BUSY_SLEEP } else { IDLE_SLEEP });
        }
    }

    /// Runs a command now, or parks it until sign-in finishes.
    fn handle(&mut self, command: Command) {
        let waiting = match command {
            Command::HostOpen { port, reply } => Waiting::HostOpen { port, reply },
            Command::Dial { peer, reply } => Waiting::Dial { peer, reply },
            Command::ListingPublish { listing, reply } => Waiting::ListingPublish { listing, reply },
            Command::ListingSearch { reply } => Waiting::ListingSearch { reply },
            Command::HostClose => {
                if self.host_port.is_some() {
                    crate::app_log::info("eos", "hosting stopped");
                }
                self.host_port = None;
                for (peer, frame) in self.router.set_hosting(false) {
                    self.send(&peer, &frame);
                }
                self.prune_peers();
                self.remove_listing();
                return;
            }
            Command::ListingRemove => {
                self.remove_listing();
                return;
            }
            Command::Shutdown => return,
        };
        match self.login {
            Login::Ready(user) => self.perform(user, waiting),
            Login::Pending => self.waiting.push(waiting),
            Login::Idle => {
                self.waiting.push(waiting);
                self.begin_login();
            }
        }
    }

    /// Runs a command for the signed-in `user`.
    fn perform(&mut self, user: ProductUserId, waiting: Waiting) {
        match waiting {
            Waiting::HostOpen { port, reply } => {
                crate::app_log::info("eos", &format!("hosting: accepting connections for port {port}"));
                self.host_port = Some(port);
                self.router.set_hosting(true);
                let id = self.api.user_id_text(user).ok_or_else(|| "EOS returned an invalid player id".to_string());
                let _ = reply.send(id);
            }
            Waiting::Dial { peer, reply } => {
                let _ = reply.send(self.dial(&peer));
            }
            Waiting::ListingPublish { listing, reply } => {
                let data = self.client_data();
                self.lobbies.publish(LobbyContext { api: &self.api, user, data }, listing, reply);
            }
            Waiting::ListingSearch { reply } => {
                let data = self.client_data();
                self.lobbies.search(LobbyContext { api: &self.api, user, data }, reply);
            }
        }
    }

    /// Stops advertising; before sign-in there is nothing to destroy.
    fn remove_listing(&mut self) {
        let data = self.client_data();
        let cx = match self.login {
            Login::Ready(user) => Some(LobbyContext { api: &self.api, user, data }),
            _ => None,
        };
        self.lobbies.remove(cx);
    }

    /// Opens a stream to the host `peer`.
    fn dial(&mut self, peer: &str) -> Result<StreamEnds, String> {
        let text = c_string(peer)?;
        // SAFETY: `text` is a NUL-terminated id string.
        let id = unsafe { (self.api.ProductUserId_FromString)(text.as_ptr()) };
        if id.is_null() {
            return Err("The join code's host id is not a valid EOS id".into());
        }
        if !self.peers.contains_key(peer) {
            crate::app_log::info("eos", &format!("dialing host {}", short_id(peer)));
        }
        self.peers.insert(peer.to_owned(), id);
        Ok(self.router.dial(peer))
    }

    /// Creates (or finds) this machine's Device ID, which leads to the login.
    fn begin_login(&mut self) {
        self.login = Login::Pending;
        let options = ffi::CreateDeviceIdOptions { ApiVersion: 1, DeviceModel: DEVICE_MODEL.as_ptr() };
        // SAFETY: the options live for the call; the sink outlives the platform.
        unsafe { (self.api.Connect_CreateDeviceId)(self.connect, &options, self.client_data(), on_device_id) };
    }

    /// Logs in with the Device ID.
    fn login_with_device_id(&mut self) {
        let credentials =
            ffi::ConnectCredentials { ApiVersion: 1, Token: std::ptr::null(), Type: ffi::CREDENTIAL_DEVICE_ID };
        let info = ffi::UserLoginInfo { ApiVersion: 2, DisplayName: DISPLAY_NAME.as_ptr(), NsaIdToken: std::ptr::null() };
        let options = ffi::LoginOptions { ApiVersion: 2, Credentials: &credentials, UserLoginInfo: &info };
        // SAFETY: as above.
        unsafe { (self.api.Connect_Login)(self.connect, &options, self.client_data(), on_login) };
    }

    /// The sink as callback client data.
    fn client_data(&self) -> *mut c_void {
        (&*self.sink as *const Sink).cast_mut().cast()
    }

    /// Handles what the tick's callbacks reported.
    fn handle_events(&mut self) {
        loop {
            let Some(event) = self.sink.events.borrow_mut().pop_front() else { return };
            match event {
                Event::DeviceId(result) if result == ffi::SUCCESS || result == ffi::DUPLICATE_NOT_ALLOWED => {
                    self.login_with_device_id();
                }
                Event::DeviceId(result) => self.login_failed(result),
                Event::LoggedIn { result, user, .. } if result == ffi::SUCCESS => self.logged_in(user),
                Event::LoggedIn { result, continuance, .. } if result == ffi::INVALID_USER => {
                    let options = ffi::CreateUserOptions { ApiVersion: 1, ContinuanceToken: continuance };
                    // SAFETY: the continuance token came from the login that just finished.
                    unsafe {
                        (self.api.Connect_CreateUser)(self.connect, &options, self.client_data(), on_user_created)
                    };
                }
                Event::LoggedIn { result, .. } => self.login_failed(result),
                Event::UserCreated { result, user } if result == ffi::SUCCESS => self.logged_in(user),
                Event::UserCreated { result, .. } => self.login_failed(result),
                Event::AuthExpired => self.login_with_device_id(),
                Event::ConnectionRequest(Some(peer)) => self.accept_connection(&peer),
                Event::ConnectionClosed { peer: Some(peer), reason } => {
                    let name = ffi::closed_reason_name(reason);
                    crate::app_log::warn("eos", &format!("connection with {} closed: {name} ({reason})", short_id(&peer)));
                    self.router.peer_closed(&peer);
                    if !self.router.has_peer(&peer) {
                        self.peers.remove(&peer);
                    }
                }
                Event::ConnectionEstablished { peer: Some(peer), reconnection, network } => {
                    let kind = if reconnection { "reconnected" } else { "connected" };
                    let route = ffi::network_type_name(network);
                    crate::app_log::info("eos", &format!("{kind} with {} ({route})", short_id(&peer)));
                }
                Event::NatType { result, nat } if result == ffi::SUCCESS && nat != 0 => {
                    crate::app_log::info("eos", &format!("network check: NAT {}", ffi::nat_type_name(nat)));
                }
                Event::NatType { result, .. } => {
                    let reason = if result == ffi::SUCCESS { "unknown NAT".to_string() } else { self.api.result_text(result) };
                    crate::app_log::warn(
                        "eos",
                        &format!("network check failed ({reason}): this PC may not reach Epic's relays, so EOS hosting and joining can fail"),
                    );
                }
                Event::ConnectionRequest(None)
                | Event::ConnectionClosed { peer: None, .. }
                | Event::ConnectionEstablished { peer: None, .. } => {
                    crate::app_log::warn("eos", "a connection event came with an unreadable peer id");
                }
                Event::LobbyCreated { result, id } => {
                    if let Login::Ready(user) = self.login {
                        let data = self.client_data();
                        self.lobbies.created(LobbyContext { api: &self.api, user, data }, result, id);
                    }
                }
                Event::LobbyUpdated(result) => {
                    if let Login::Ready(user) = self.login {
                        let data = self.client_data();
                        self.lobbies.updated(LobbyContext { api: &self.api, user, data }, result);
                    }
                }
                Event::SearchFound(result) => self.lobbies.found(&self.api, result),
            }
        }
    }

    /// Records the signed-in player, binds notifications once, and runs parked commands.
    fn logged_in(&mut self, user: ProductUserId) {
        crate::app_log::info("eos", "signed in");
        self.login = Login::Ready(user);
        if !self.notifications_bound {
            self.bind_notifications(user);
        }
        for waiting in std::mem::take(&mut self.waiting) {
            self.perform(user, waiting);
        }
    }

    /// Fails parked commands; the next command retries the sign-in.
    fn login_failed(&mut self, result: EResult) {
        if let Login::Ready(_) = self.login {
            return;
        }
        self.login = Login::Idle;
        let message = format!("Could not sign in to Epic Online Services: {}", self.api.result_text(result));
        crate::app_log::error("eos", &message);
        for waiting in std::mem::take(&mut self.waiting) {
            match waiting {
                Waiting::HostOpen { reply, .. } => {
                    let _ = reply.send(Err(message.clone()));
                }
                Waiting::Dial { reply, .. } => {
                    let _ = reply.send(Err(message.clone()));
                }
                Waiting::ListingPublish { reply, .. } => {
                    let _ = reply.send(Err(message.clone()));
                }
                Waiting::ListingSearch { reply } => {
                    let _ = reply.send(Err(message.clone()));
                }
            }
        }
    }

    /// Listens for peers opening or closing connections on our socket.
    fn bind_notifications(&mut self, user: ProductUserId) {
        self.notifications_bound = true;
        let peers = ffi::AddNotifyPeerOptions { ApiVersion: 1, LocalUserId: user, SocketId: &self.socket };
        let data = self.client_data();
        // SAFETY: the options live for each call; the sink outlives the platform.
        unsafe {
            (self.api.P2P_AddNotifyPeerConnectionRequest)(self.p2p, &peers, data, on_connection_request);
            (self.api.P2P_AddNotifyPeerConnectionClosed)(self.p2p, &peers, data, on_connection_closed);
            (self.api.P2P_AddNotifyPeerConnectionEstablished)(self.p2p, &peers, data, on_connection_established);
        }
        self.check_network();
    }

    /// Asks Epic's NAT check what this PC's network allows; its answer shows in the log whether EOS P2P can work here.
    fn check_network(&mut self) {
        let options = ffi::VersionOnly { ApiVersion: 1 };
        // SAFETY: the options live for the call; the sink outlives the platform.
        unsafe { (self.api.P2P_QueryNATType)(self.p2p, &options, self.client_data(), on_nat_type) };
    }

    /// Drops cached peer handles that have no active streams left.
    fn prune_peers(&mut self) {
        self.peers.retain(|peer, _| self.router.has_peer(peer));
    }

    /// Caches `remote` for `peer`, pruning idle peers first; returns false when the table is still full.
    fn remember_peer(&mut self, peer: &str, remote: ProductUserId) -> bool {
        if let Some(slot) = self.peers.get_mut(peer) {
            *slot = remote;
            return true;
        }
        if self.peers.len() >= MAX_PEERS {
            self.prune_peers();
            if self.peers.len() >= MAX_PEERS {
                return false;
            }
        }
        self.peers.insert(peer.to_owned(), remote);
        true
    }

    /// Accepts a peer's connection while hosting; otherwise it is left unanswered.
    fn accept_connection(&mut self, peer: &str) {
        let short = short_id(peer);
        let Login::Ready(user) = self.login else { return };
        if !self.router.hosting() {
            crate::app_log::warn("eos", &format!("connection request from {short} ignored: not hosting"));
            return;
        }
        let Ok(text) = c_string(peer) else { return };
        // SAFETY: `text` is a NUL-terminated id string.
        let remote = unsafe { (self.api.ProductUserId_FromString)(text.as_ptr()) };
        if remote.is_null() {
            crate::app_log::warn("eos", &format!("connection request from {short} ignored: invalid peer id"));
            return;
        }
        if !self.remember_peer(peer, remote) {
            crate::app_log::warn("eos", &format!("connection request from {short} ignored: peer table full"));
            return;
        }
        let options = ffi::PeerConnectionOptions { ApiVersion: 1, LocalUserId: user, RemoteUserId: remote, SocketId: &self.socket };
        // SAFETY: the options live for the call.
        let result = unsafe { (self.api.P2P_AcceptConnection)(self.p2p, &options) };
        if result == ffi::SUCCESS {
            crate::app_log::info("eos", &format!("accepted a connection from {short}"));
        } else {
            crate::app_log::warn("eos", &format!("accepting {short} failed: {}", self.api.result_text(result)));
        }
    }

    /// Reads waiting packets into the router; true when any arrived.
    fn receive(&mut self) -> bool {
        let Login::Ready(user) = self.login else { return false };
        let options =
            ffi::ReceivePacketOptions { ApiVersion: 2, LocalUserId: user, MaxDataSizeBytes: MAX_PACKET as u32, RequestedChannel: std::ptr::null() };
        let mut buffer = [0u8; MAX_PACKET];
        let mut any = false;
        for _ in 0..RECEIVE_BUDGET {
            let mut from: ProductUserId = std::ptr::null_mut();
            let mut socket = ffi::socket_id("");
            let mut channel = 0u8;
            let mut length = 0u32;
            // SAFETY: every out pointer is valid and the buffer holds the largest packet.
            let result = unsafe {
                (self.api.P2P_ReceivePacket)(
                    self.p2p,
                    &options,
                    &mut from,
                    &mut socket,
                    &mut channel,
                    buffer.as_mut_ptr().cast(),
                    &mut length,
                )
            };
            if result != ffi::SUCCESS {
                break;
            }
            any = true;
            if socket.SocketName != self.socket.SocketName {
                continue;
            }
            let Some(peer) = self.api.user_id_text(from) else { continue };
            if !self.remember_peer(&peer, from) {
                continue;
            }
            let len = (length as usize).min(MAX_PACKET);
            let received = self.router.receive(&peer, &buffer[..len]);
            if let (Some(ends), Some(port)) = (received.accepted, self.host_port) {
                self.runtime.spawn(bridge::serve_host(ends, port, peer.clone()));
            }
            if let Some(reply) = received.reply {
                self.send(&peer, &reply);
            }
        }
        any
    }

    /// Sends what local streams wrote.
    fn flush(&mut self) {
        let Login::Ready(user) = self.login else { return };
        let Self { router, api, peers, p2p, socket, .. } = self;
        router.flush(|peer, packet| send_packet(api, *p2p, user, peers, socket, peer, packet));
    }

    /// Sends one packet outside the router, ignoring a full queue.
    fn send(&mut self, peer: &str, packet: &[u8]) {
        let Login::Ready(user) = self.login else { return };
        send_packet(&self.api, self.p2p, user, &self.peers, &self.socket, peer, packet);
    }

    /// Releases the platform and the SDK; EOS drops the listing lobby when its owner logs out.
    fn release(&mut self) {
        self.router.set_hosting(false);
        self.remove_listing();
        // SAFETY: nothing uses the platform after this.
        unsafe {
            (self.api.Platform_Release)(self.platform);
            (self.api.Shutdown)();
        }
    }
}

/// Sends one reliable, ordered packet to `peer` over Epic's relays.
fn send_packet(
    api: &Api,
    p2p: Handle,
    user: ProductUserId,
    peers: &HashMap<String, ProductUserId>,
    socket: &ffi::SocketId,
    peer: &str,
    packet: &[u8],
) -> Sent {
    let Some(&remote) = peers.get(peer) else {
        crate::app_log::warn("eos", &format!("send to {} failed: unknown peer", short_id(peer)));
        return Sent::Failed;
    };
    let options = ffi::SendPacketOptions {
        ApiVersion: 3,
        LocalUserId: user,
        RemoteUserId: remote,
        SocketId: socket,
        Channel: 0,
        DataLengthBytes: packet.len() as u32,
        Data: packet.as_ptr().cast(),
        bAllowDelayedDelivery: 1,
        Reliability: ffi::RELIABLE_ORDERED,
        bDisableAutoAcceptConnection: 0,
    };
    // SAFETY: the options and packet live for the call.
    match unsafe { (api.P2P_SendPacket)(p2p, &options) } {
        ffi::SUCCESS => Sent::Queued,
        ffi::LIMIT_EXCEEDED => Sent::Full,
        result => {
            crate::app_log::warn("eos", &format!("send to {} failed: {}", short_id(peer), api.result_text(result)));
            Sent::Failed
        }
    }
}
