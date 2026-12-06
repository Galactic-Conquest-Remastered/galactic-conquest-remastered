//! The slice of the EOS C SDK (1.20) this app calls, loaded from the DLL at run time.
//!
//! Struct layouts and API versions mirror the SDK headers; each struct names its header type.
#![allow(non_snake_case)]

use std::ffi::{c_char, c_void};
use std::path::Path;

use libloading::Library;

/// `EOS_EResult`.
pub type EResult = i32;
/// `EOS_Bool`.
pub type Bool = i32;
/// `EOS_HPlatform`, `EOS_HConnect`, `EOS_HP2P`.
pub type Handle = *mut c_void;
/// `EOS_ProductUserId`.
pub type ProductUserId = *mut c_void;
/// `EOS_NotificationId`.
pub type NotificationId = u64;

pub const SUCCESS: EResult = 0;
pub const INVALID_USER: EResult = 3;
pub const NOT_FOUND: EResult = 18;
pub const LIMIT_EXCEEDED: EResult = 22;
pub const DUPLICATE_NOT_ALLOWED: EResult = 24;
pub const ALREADY_CONFIGURED: EResult = 15;

/// `EOS_PF_DISABLE_OVERLAY`: keeps Epic's overlay out of the app's window.
pub const PF_DISABLE_OVERLAY: u64 = 0x2;
/// `EOS_ECT_DEVICEID_ACCESS_TOKEN`.
pub const CREDENTIAL_DEVICE_ID: i32 = 10;
/// `EOS_PR_ReliableOrdered`.
pub const RELIABLE_ORDERED: i32 = 2;
/// `EOS_RC_ForceRelays`.
pub const FORCE_RELAYS: i32 = 2;
/// `EOS_LC_ALL_CATEGORIES`.
pub const LOG_ALL_CATEGORIES: i32 = 0x7fff_ffff;
/// `EOS_LOG_Error`; lower values (`Fatal`) are worse.
pub const LOG_ERROR: i32 = 200;
/// `EOS_LOG_Warning`.
pub const LOG_WARNING: i32 = 300;
/// `EOS_P2P_SOCKETID_SOCKETNAME_SIZE`.
pub const SOCKET_NAME_SIZE: usize = 33;
/// `EOS_PRODUCTUSERID_MAX_LENGTH` plus the terminator.
pub const PRODUCT_USER_ID_BUFFER: usize = 33;

/// `EOS_InitializeOptions` (API 5).
#[repr(C)]
pub struct InitializeOptions {
    pub ApiVersion: i32,
    pub AllocateMemoryFunction: *const c_void,
    pub ReallocateMemoryFunction: *const c_void,
    pub ReleaseMemoryFunction: *const c_void,
    pub ProductName: *const c_char,
    pub ProductVersion: *const c_char,
    pub Reserved: *mut c_void,
    pub SystemInitializeOptions: *mut c_void,
    pub OverrideThreadAffinity: *mut c_void,
}

/// `EOS_Platform_ClientCredentials`.
#[repr(C)]
pub struct ClientCredentials {
    pub ClientId: *const c_char,
    pub ClientSecret: *const c_char,
}

/// `EOS_Platform_Options` (API 15).
#[repr(C)]
pub struct PlatformOptions {
    pub ApiVersion: i32,
    pub Reserved: *mut c_void,
    pub ProductId: *const c_char,
    pub SandboxId: *const c_char,
    pub ClientCredentials: ClientCredentials,
    pub bIsServer: Bool,
    pub EncryptionKey: *const c_char,
    pub OverrideCountryCode: *const c_char,
    pub OverrideLocaleCode: *const c_char,
    pub DeploymentId: *const c_char,
    pub Flags: u64,
    pub CacheDirectory: *const c_char,
    pub TickBudgetInMilliseconds: u32,
    pub RTCOptions: *const c_void,
    pub IntegratedPlatformOptionsContainerHandle: *mut c_void,
    pub SystemSpecificOptions: *const c_void,
    pub TaskNetworkTimeoutSeconds: *mut f64,
}

/// `EOS_LogMessage`.
#[repr(C)]
pub struct LogMessage {
    pub Category: *const c_char,
    pub Message: *const c_char,
    pub Level: i32,
}

/// `EOS_Connect_CreateDeviceIdOptions` (API 1).
#[repr(C)]
pub struct CreateDeviceIdOptions {
    pub ApiVersion: i32,
    pub DeviceModel: *const c_char,
}

/// `EOS_Connect_CreateDeviceIdCallbackInfo`.
#[repr(C)]
pub struct CreateDeviceIdCallbackInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
}

/// `EOS_Connect_Credentials` (API 1).
#[repr(C)]
pub struct ConnectCredentials {
    pub ApiVersion: i32,
    pub Token: *const c_char,
    pub Type: i32,
}

/// `EOS_Connect_UserLoginInfo` (API 2).
#[repr(C)]
pub struct UserLoginInfo {
    pub ApiVersion: i32,
    pub DisplayName: *const c_char,
    pub NsaIdToken: *const c_char,
}

/// `EOS_Connect_LoginOptions` (API 2).
#[repr(C)]
pub struct LoginOptions {
    pub ApiVersion: i32,
    pub Credentials: *const ConnectCredentials,
    pub UserLoginInfo: *const UserLoginInfo,
}

/// `EOS_Connect_LoginCallbackInfo`.
#[repr(C)]
pub struct LoginCallbackInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
    pub ContinuanceToken: *mut c_void,
}

/// `EOS_Connect_CreateUserOptions` (API 1).
#[repr(C)]
pub struct CreateUserOptions {
    pub ApiVersion: i32,
    pub ContinuanceToken: *mut c_void,
}

/// `EOS_Connect_CreateUserCallbackInfo`.
#[repr(C)]
pub struct CreateUserCallbackInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
}

/// `EOS_Connect_AddNotifyAuthExpirationOptions` (API 1).
#[repr(C)]
pub struct AddNotifyAuthExpirationOptions {
    pub ApiVersion: i32,
}

/// `EOS_Connect_AuthExpirationCallbackInfo`.
#[repr(C)]
pub struct AuthExpirationCallbackInfo {
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
}

/// `EOS_P2P_SocketId` (API 1).
#[repr(C)]
pub struct SocketId {
    pub ApiVersion: i32,
    pub SocketName: [c_char; SOCKET_NAME_SIZE],
}

/// `EOS_P2P_SendPacketOptions` (API 3).
#[repr(C)]
pub struct SendPacketOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub RemoteUserId: ProductUserId,
    pub SocketId: *const SocketId,
    pub Channel: u8,
    pub DataLengthBytes: u32,
    pub Data: *const c_void,
    pub bAllowDelayedDelivery: Bool,
    pub Reliability: i32,
    pub bDisableAutoAcceptConnection: Bool,
}

/// `EOS_P2P_ReceivePacketOptions` (API 2).
#[repr(C)]
pub struct ReceivePacketOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub MaxDataSizeBytes: u32,
    pub RequestedChannel: *const u8,
}

/// `EOS_P2P_AddNotifyPeerConnectionRequestOptions`, `..ConnectionClosedOptions` and `..ConnectionEstablishedOptions`
/// (API 1; one layout).
#[repr(C)]
pub struct AddNotifyPeerOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub SocketId: *const SocketId,
}

/// `EOS_P2P_OnIncomingConnectionRequestInfo`.
#[repr(C)]
pub struct IncomingConnectionRequestInfo {
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
    pub RemoteUserId: ProductUserId,
    pub SocketId: *const SocketId,
}

/// `EOS_P2P_OnPeerConnectionEstablishedInfo`.
#[repr(C)]
pub struct PeerConnectionEstablishedInfo {
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
    pub RemoteUserId: ProductUserId,
    pub SocketId: *const SocketId,
    /// `EOS_EConnectionEstablishedType`: 0 new, 1 reconnection.
    pub ConnectionType: i32,
    /// `EOS_ENetworkConnectionType`: 0 none, 1 direct, 2 relayed.
    pub NetworkType: i32,
}

/// Name of an `EOS_EConnectionClosedReason` (SDK 1.20 `eos_p2p_types.h`), for the app log.
pub fn closed_reason_name(reason: i32) -> &'static str {
    match reason {
        0 => "Unknown",
        1 => "ClosedByLocalUser",
        2 => "ClosedByPeer",
        3 => "TimedOut",
        4 => "TooManyConnections",
        5 => "InvalidMessage",
        6 => "InvalidData",
        7 => "ConnectionFailed",
        8 => "ConnectionClosed",
        9 => "NegotiationFailed",
        10 => "UnexpectedError",
        11 => "ConnectionIgnored",
        _ => "unlisted",
    }
}

/// Name of an `EOS_ENetworkConnectionType`, for the app log.
/// `EOS_P2P_OnQueryNATTypeCompleteInfo`.
#[repr(C)]
pub struct QueryNatTypeInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
    pub NATType: i32,
}

/// The name of an `EOS_ENATType` value, for the app log.
pub fn nat_type_name(nat: i32) -> &'static str {
    match nat {
        0 => "unknown",
        1 => "open",
        2 => "moderate",
        3 => "strict",
        _ => "unlisted",
    }
}

pub fn network_type_name(network: i32) -> &'static str {
    match network {
        0 => "no connection",
        1 => "direct",
        2 => "relayed",
        _ => "unlisted",
    }
}

/// `EOS_P2P_OnRemoteConnectionClosedInfo`.
#[repr(C)]
pub struct RemoteConnectionClosedInfo {
    pub ClientData: *mut c_void,
    pub LocalUserId: ProductUserId,
    pub RemoteUserId: ProductUserId,
    pub SocketId: *const SocketId,
    pub Reason: i32,
}

/// `EOS_P2P_AcceptConnectionOptions` (API 1).
#[repr(C)]
pub struct PeerConnectionOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub RemoteUserId: ProductUserId,
    pub SocketId: *const SocketId,
}

/// `EOS_P2P_SetRelayControlOptions` (API 1).
#[repr(C)]
pub struct SetRelayControlOptions {
    pub ApiVersion: i32,
    pub RelayControl: i32,
}

/// `EOS_P2P_SetPacketQueueSizeOptions` (API 1).
#[repr(C)]
pub struct SetPacketQueueSizeOptions {
    pub ApiVersion: i32,
    pub IncomingPacketQueueMaxSizeBytes: u64,
    pub OutgoingPacketQueueMaxSizeBytes: u64,
}

/// `EOS_LPL_PUBLICADVERTISED`.
pub const LOBBY_PUBLIC: i32 = 0;
/// `EOS_LAT_PUBLIC`.
pub const ATTRIBUTE_PUBLIC: i32 = 0;
/// `EOS_AT_INT64`.
pub const ATTRIBUTE_INT64: i32 = 1;
/// `EOS_AT_STRING`.
pub const ATTRIBUTE_STRING: i32 = 3;
/// `EOS_CO_EQUAL`.
pub const COMPARE_EQUAL: i32 = 0;
/// `EOS_LOBBY_MAX_SEARCH_RESULTS`.
pub const LOBBY_MAX_SEARCH_RESULTS: u32 = 200;

/// `EOS_Lobby_CreateLobbyOptions` (API 10).
#[repr(C)]
pub struct CreateLobbyOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub MaxLobbyMembers: u32,
    pub PermissionLevel: i32,
    pub bPresenceEnabled: Bool,
    pub bAllowInvites: Bool,
    pub BucketId: *const c_char,
    pub bDisableHostMigration: Bool,
    pub bEnableRTCRoom: Bool,
    pub LocalRTCOptions: *const c_void,
    pub LobbyId: *const c_char,
    pub bEnableJoinById: Bool,
    pub bRejoinAfterKickRequiresInvite: Bool,
    pub AllowedPlatformIds: *const u32,
    pub AllowedPlatformIdsCount: u32,
    pub bCrossplayOptOut: Bool,
    pub RTCRoomJoinActionType: i32,
}

/// `EOS_Lobby_CreateLobbyCallbackInfo`, `..DestroyLobby..`, and `..UpdateLobby..` (same layout).
#[repr(C)]
pub struct LobbyCallbackInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
    pub LobbyId: *const c_char,
}

/// `EOS_Lobby_DestroyLobbyOptions` and `EOS_Lobby_UpdateLobbyModificationOptions` (API 1).
#[repr(C)]
pub struct LobbyRefOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
    pub LobbyId: *const c_char,
}

/// `EOS_Lobby_UpdateLobbyOptions` (API 1).
#[repr(C)]
pub struct UpdateLobbyOptions {
    pub ApiVersion: i32,
    pub LobbyModificationHandle: Handle,
}

/// The value union of `EOS_Lobby_AttributeData`.
#[repr(C)]
#[derive(Clone, Copy)]
pub union AttributeValue {
    pub AsInt64: i64,
    pub AsDouble: f64,
    pub AsBool: Bool,
    pub AsUtf8: *const c_char,
}

/// `EOS_Lobby_AttributeData` (API 1).
#[repr(C)]
pub struct AttributeData {
    pub ApiVersion: i32,
    pub Key: *const c_char,
    pub Value: AttributeValue,
    pub ValueType: i32,
}

/// `EOS_Lobby_Attribute` (API 1).
#[repr(C)]
pub struct LobbyAttribute {
    pub ApiVersion: i32,
    pub Data: *mut AttributeData,
    pub Visibility: i32,
}

/// `EOS_LobbyModification_AddAttributeOptions` (API 2).
#[repr(C)]
pub struct AddAttributeOptions {
    pub ApiVersion: i32,
    pub Attribute: *const AttributeData,
    pub Visibility: i32,
}

/// `EOS_Lobby_CreateLobbySearchOptions` (API 1).
#[repr(C)]
pub struct CreateLobbySearchOptions {
    pub ApiVersion: i32,
    pub MaxResults: u32,
}

/// `EOS_LobbySearch_SetParameterOptions` (API 1).
#[repr(C)]
pub struct SetParameterOptions {
    pub ApiVersion: i32,
    pub Parameter: *const AttributeData,
    pub ComparisonOp: i32,
}

/// `EOS_LobbySearch_FindOptions` (API 1).
#[repr(C)]
pub struct FindOptions {
    pub ApiVersion: i32,
    pub LocalUserId: ProductUserId,
}

/// `EOS_LobbySearch_FindCallbackInfo`.
#[repr(C)]
pub struct FindCallbackInfo {
    pub ResultCode: EResult,
    pub ClientData: *mut c_void,
}

/// `EOS_LobbySearch_CopySearchResultByIndexOptions` (API 1).
#[repr(C)]
pub struct CopySearchResultOptions {
    pub ApiVersion: i32,
    pub LobbyIndex: u32,
}

/// `EOS_LobbyDetails_CopyAttributeByKeyOptions` (API 1).
#[repr(C)]
pub struct CopyAttributeByKeyOptions {
    pub ApiVersion: i32,
    pub AttrKey: *const c_char,
}

/// Option structs that hold only `ApiVersion` (`GetSearchResultCount`, `GetLobbyOwner`).
#[repr(C)]
pub struct VersionOnly {
    pub ApiVersion: i32,
}

pub type LogCallback = unsafe extern "C" fn(*const LogMessage);
pub type LobbyCallback = unsafe extern "C" fn(*const LobbyCallbackInfo);
pub type FindCallback = unsafe extern "C" fn(*const FindCallbackInfo);
pub type CreateDeviceIdCallback = unsafe extern "C" fn(*const CreateDeviceIdCallbackInfo);
pub type LoginCallback = unsafe extern "C" fn(*const LoginCallbackInfo);
pub type CreateUserCallback = unsafe extern "C" fn(*const CreateUserCallbackInfo);
pub type AuthExpirationCallback = unsafe extern "C" fn(*const AuthExpirationCallbackInfo);
pub type ConnectionRequestCallback = unsafe extern "C" fn(*const IncomingConnectionRequestInfo);
pub type ConnectionClosedCallback = unsafe extern "C" fn(*const RemoteConnectionClosedInfo);
pub type ConnectionEstablishedCallback = unsafe extern "C" fn(*const PeerConnectionEstablishedInfo);
pub type QueryNatTypeCallback = unsafe extern "C" fn(*const QueryNatTypeInfo);

/// The loaded DLL and the functions this app calls; the pointers live as long as the library.
pub struct Api {
    pub Initialize: unsafe extern "C" fn(*const InitializeOptions) -> EResult,
    pub Shutdown: unsafe extern "C" fn() -> EResult,
    pub Platform_Create: unsafe extern "C" fn(*const PlatformOptions) -> Handle,
    pub Platform_Tick: unsafe extern "C" fn(Handle),
    pub Platform_Release: unsafe extern "C" fn(Handle),
    pub Platform_GetConnectInterface: unsafe extern "C" fn(Handle) -> Handle,
    pub Platform_GetP2PInterface: unsafe extern "C" fn(Handle) -> Handle,
    pub EResult_ToString: unsafe extern "C" fn(EResult) -> *const c_char,
    pub ProductUserId_ToString: unsafe extern "C" fn(ProductUserId, *mut c_char, *mut i32) -> EResult,
    pub ProductUserId_FromString: unsafe extern "C" fn(*const c_char) -> ProductUserId,
    pub Logging_SetCallback: unsafe extern "C" fn(LogCallback) -> EResult,
    pub Logging_SetLogLevel: unsafe extern "C" fn(i32, i32) -> EResult,
    pub Connect_CreateDeviceId:
        unsafe extern "C" fn(Handle, *const CreateDeviceIdOptions, *mut c_void, CreateDeviceIdCallback),
    pub Connect_Login: unsafe extern "C" fn(Handle, *const LoginOptions, *mut c_void, LoginCallback),
    pub Connect_CreateUser: unsafe extern "C" fn(Handle, *const CreateUserOptions, *mut c_void, CreateUserCallback),
    pub Connect_AddNotifyAuthExpiration: unsafe extern "C" fn(
        Handle,
        *const AddNotifyAuthExpirationOptions,
        *mut c_void,
        AuthExpirationCallback,
    ) -> NotificationId,
    pub P2P_SendPacket: unsafe extern "C" fn(Handle, *const SendPacketOptions) -> EResult,
    pub P2P_ReceivePacket: unsafe extern "C" fn(
        Handle,
        *const ReceivePacketOptions,
        *mut ProductUserId,
        *mut SocketId,
        *mut u8,
        *mut c_void,
        *mut u32,
    ) -> EResult,
    pub P2P_AddNotifyPeerConnectionRequest:
        unsafe extern "C" fn(Handle, *const AddNotifyPeerOptions, *mut c_void, ConnectionRequestCallback) -> NotificationId,
    pub P2P_AddNotifyPeerConnectionClosed:
        unsafe extern "C" fn(Handle, *const AddNotifyPeerOptions, *mut c_void, ConnectionClosedCallback) -> NotificationId,
    pub P2P_AddNotifyPeerConnectionEstablished:
        unsafe extern "C" fn(Handle, *const AddNotifyPeerOptions, *mut c_void, ConnectionEstablishedCallback) -> NotificationId,
    pub P2P_AcceptConnection: unsafe extern "C" fn(Handle, *const PeerConnectionOptions) -> EResult,
    pub P2P_SetRelayControl: unsafe extern "C" fn(Handle, *const SetRelayControlOptions) -> EResult,
    pub P2P_QueryNATType: unsafe extern "C" fn(Handle, *const VersionOnly, *mut c_void, QueryNatTypeCallback),
    pub P2P_SetPacketQueueSize: unsafe extern "C" fn(Handle, *const SetPacketQueueSizeOptions) -> EResult,
    pub Platform_GetLobbyInterface: unsafe extern "C" fn(Handle) -> Handle,
    pub Lobby_CreateLobby: unsafe extern "C" fn(Handle, *const CreateLobbyOptions, *mut c_void, LobbyCallback),
    pub Lobby_DestroyLobby: unsafe extern "C" fn(Handle, *const LobbyRefOptions, *mut c_void, LobbyCallback),
    pub Lobby_UpdateLobbyModification: unsafe extern "C" fn(Handle, *const LobbyRefOptions, *mut Handle) -> EResult,
    pub Lobby_UpdateLobby: unsafe extern "C" fn(Handle, *const UpdateLobbyOptions, *mut c_void, LobbyCallback),
    pub LobbyModification_AddAttribute: unsafe extern "C" fn(Handle, *const AddAttributeOptions) -> EResult,
    pub LobbyModification_Release: unsafe extern "C" fn(Handle),
    pub Lobby_CreateLobbySearch: unsafe extern "C" fn(Handle, *const CreateLobbySearchOptions, *mut Handle) -> EResult,
    pub LobbySearch_SetParameter: unsafe extern "C" fn(Handle, *const SetParameterOptions) -> EResult,
    pub LobbySearch_Find: unsafe extern "C" fn(Handle, *const FindOptions, *mut c_void, FindCallback),
    pub LobbySearch_GetSearchResultCount: unsafe extern "C" fn(Handle, *const VersionOnly) -> u32,
    pub LobbySearch_CopySearchResultByIndex:
        unsafe extern "C" fn(Handle, *const CopySearchResultOptions, *mut Handle) -> EResult,
    pub LobbySearch_Release: unsafe extern "C" fn(Handle),
    pub LobbyDetails_GetLobbyOwner: unsafe extern "C" fn(Handle, *const VersionOnly) -> ProductUserId,
    pub LobbyDetails_CopyAttributeByKey:
        unsafe extern "C" fn(Handle, *const CopyAttributeByKeyOptions, *mut *mut LobbyAttribute) -> EResult,
    pub LobbyDetails_Release: unsafe extern "C" fn(Handle),
    pub Lobby_Attribute_Release: unsafe extern "C" fn(*mut LobbyAttribute),
    _library: Library,
}

impl Api {
    /// Loads the EOS DLL at `path` and resolves every function this app uses.
    pub fn load(path: &Path) -> Result<Self, String> {
        // SAFETY: the EOS SDK DLL runs no code on load beyond its CRT setup.
        let library = unsafe { Library::new(path) }
            .map_err(|error| format!("Could not load {}: {error}", path.display()))?;
        macro_rules! function {
            ($name:literal) => {{
                // SAFETY: the field type matches the SDK 1.20 declaration of this export.
                let symbol = unsafe { library.get(concat!($name, "\0").as_bytes()) }
                    .map_err(|error| format!("The EOS SDK has no {}: {error}", $name))?;
                *symbol
            }};
        }
        Ok(Self {
            Initialize: function!("EOS_Initialize"),
            Shutdown: function!("EOS_Shutdown"),
            Platform_Create: function!("EOS_Platform_Create"),
            Platform_Tick: function!("EOS_Platform_Tick"),
            Platform_Release: function!("EOS_Platform_Release"),
            Platform_GetConnectInterface: function!("EOS_Platform_GetConnectInterface"),
            Platform_GetP2PInterface: function!("EOS_Platform_GetP2PInterface"),
            EResult_ToString: function!("EOS_EResult_ToString"),
            ProductUserId_ToString: function!("EOS_ProductUserId_ToString"),
            ProductUserId_FromString: function!("EOS_ProductUserId_FromString"),
            Logging_SetCallback: function!("EOS_Logging_SetCallback"),
            Logging_SetLogLevel: function!("EOS_Logging_SetLogLevel"),
            Connect_CreateDeviceId: function!("EOS_Connect_CreateDeviceId"),
            Connect_Login: function!("EOS_Connect_Login"),
            Connect_CreateUser: function!("EOS_Connect_CreateUser"),
            Connect_AddNotifyAuthExpiration: function!("EOS_Connect_AddNotifyAuthExpiration"),
            P2P_SendPacket: function!("EOS_P2P_SendPacket"),
            P2P_ReceivePacket: function!("EOS_P2P_ReceivePacket"),
            P2P_AddNotifyPeerConnectionRequest: function!("EOS_P2P_AddNotifyPeerConnectionRequest"),
            P2P_AddNotifyPeerConnectionClosed: function!("EOS_P2P_AddNotifyPeerConnectionClosed"),
            P2P_AddNotifyPeerConnectionEstablished: function!("EOS_P2P_AddNotifyPeerConnectionEstablished"),
            P2P_AcceptConnection: function!("EOS_P2P_AcceptConnection"),
            P2P_SetRelayControl: function!("EOS_P2P_SetRelayControl"),
            P2P_QueryNATType: function!("EOS_P2P_QueryNATType"),
            P2P_SetPacketQueueSize: function!("EOS_P2P_SetPacketQueueSize"),
            Platform_GetLobbyInterface: function!("EOS_Platform_GetLobbyInterface"),
            Lobby_CreateLobby: function!("EOS_Lobby_CreateLobby"),
            Lobby_DestroyLobby: function!("EOS_Lobby_DestroyLobby"),
            Lobby_UpdateLobbyModification: function!("EOS_Lobby_UpdateLobbyModification"),
            Lobby_UpdateLobby: function!("EOS_Lobby_UpdateLobby"),
            LobbyModification_AddAttribute: function!("EOS_LobbyModification_AddAttribute"),
            LobbyModification_Release: function!("EOS_LobbyModification_Release"),
            Lobby_CreateLobbySearch: function!("EOS_Lobby_CreateLobbySearch"),
            LobbySearch_SetParameter: function!("EOS_LobbySearch_SetParameter"),
            LobbySearch_Find: function!("EOS_LobbySearch_Find"),
            LobbySearch_GetSearchResultCount: function!("EOS_LobbySearch_GetSearchResultCount"),
            LobbySearch_CopySearchResultByIndex: function!("EOS_LobbySearch_CopySearchResultByIndex"),
            LobbySearch_Release: function!("EOS_LobbySearch_Release"),
            LobbyDetails_GetLobbyOwner: function!("EOS_LobbyDetails_GetLobbyOwner"),
            LobbyDetails_CopyAttributeByKey: function!("EOS_LobbyDetails_CopyAttributeByKey"),
            LobbyDetails_Release: function!("EOS_LobbyDetails_Release"),
            Lobby_Attribute_Release: function!("EOS_Lobby_Attribute_Release"),
            _library: library,
        })
    }

    /// The SDK's name for a result code.
    pub fn result_text(&self, result: EResult) -> String {
        // SAFETY: EOS returns a static C string for every result value.
        let text = unsafe { (self.EResult_ToString)(result) };
        if text.is_null() {
            return format!("EOS error {result}");
        }
        // SAFETY: non-null, NUL-terminated, static.
        unsafe { std::ffi::CStr::from_ptr(text) }.to_string_lossy().into_owned()
    }

    /// A product user id as its 32-character string, or `None` for an invalid id.
    pub fn user_id_text(&self, id: ProductUserId) -> Option<String> {
        let mut buffer = [0 as c_char; PRODUCT_USER_ID_BUFFER];
        let mut length = PRODUCT_USER_ID_BUFFER as i32;
        // SAFETY: the buffer holds the maximum id length plus its terminator.
        let result = unsafe { (self.ProductUserId_ToString)(id, buffer.as_mut_ptr(), &mut length) };
        if result != SUCCESS {
            return None;
        }
        // SAFETY: EOS wrote a NUL-terminated string into the buffer.
        Some(unsafe { std::ffi::CStr::from_ptr(buffer.as_ptr()) }.to_string_lossy().into_owned())
    }
}

/// A socket id holding `name`, which must be shorter than `SOCKET_NAME_SIZE`.
pub fn socket_id(name: &str) -> SocketId {
    let mut socket = SocketId { ApiVersion: 1, SocketName: [0; SOCKET_NAME_SIZE] };
    for (slot, byte) in socket.SocketName.iter_mut().zip(name.bytes().take(SOCKET_NAME_SIZE - 1)) {
        *slot = byte as c_char;
    }
    socket
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn struct_sizes_match_the_sdk_layout() {
        assert_eq!(std::mem::size_of::<SocketId>(), 40);
        assert_eq!(std::mem::size_of::<ConnectCredentials>(), 24);
        assert_eq!(std::mem::size_of::<SendPacketOptions>(), 64);
        assert_eq!(std::mem::size_of::<PlatformOptions>(), 144);
        assert_eq!(std::mem::size_of::<InitializeOptions>(), 72);
        assert_eq!(std::mem::size_of::<CreateLobbyOptions>(), 96);
        assert_eq!(std::mem::size_of::<AttributeData>(), 32);
        assert_eq!(std::mem::size_of::<LobbyAttribute>(), 24);
    }

    #[test]
    fn socket_names_are_terminated() {
        let socket = socket_id("gc-conquest");
        assert_eq!(socket.SocketName[11], 0);
        assert_eq!(socket.SocketName[0], b'g' as c_char);
    }
}
