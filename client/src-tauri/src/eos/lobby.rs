//! The host's public listing as an EOS lobby, and the browser's lobby search. Runs on the EOS thread.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};

use tokio::sync::oneshot;

use super::ffi::{self, Api, EResult, Handle, ProductUserId};
use super::listing::{ListedCampaign, Listing, Value, BUCKET, KEYS};
use super::worker::{on_lobby_created, on_lobby_destroyed, on_lobby_updated, on_search_found};

/// Lobby search key that matches the lobby's bucket (`EOS_LOBBY_SEARCH_BUCKET_ID`).
const SEARCH_BUCKET_KEY: &CStr = c"bucket";
/// Member slots of a listing lobby; nobody but the host joins it.
const LISTING_SLOTS: u32 = 4;

/// Reply to a publish once the lobby holds the listing.
pub type PublishReply = oneshot::Sender<Result<(), String>>;
/// Reply to a search with every readable listing.
pub type SearchReply = oneshot::Sender<Result<Vec<ListedCampaign>, String>>;

/// The host's lobby and what it should advertise.
#[derive(Default)]
struct Advert {
    lobby_id: Option<CString>,
    creating: bool,
    updating: bool,
    wanted: Option<Listing>,
    dirty: bool,
    waiting: Vec<PublishReply>,
}

/// One search in flight and everyone waiting for it.
struct Search {
    handle: Handle,
    waiting: Vec<SearchReply>,
}

/// EOS lobby state for this app.
pub struct Lobbies {
    lobby: Handle,
    advert: Advert,
    search: Option<Search>,
}

/// What every lobby call needs: the SDK, the signed-in player, and the callback sink.
#[derive(Clone, Copy)]
pub struct Context<'a> {
    pub api: &'a Api,
    pub user: ProductUserId,
    pub data: *mut c_void,
}

impl Lobbies {
    /// State for the platform's lobby interface.
    pub fn new(lobby: Handle) -> Self {
        Self { lobby, advert: Advert::default(), search: None }
    }

    /// Advertises `listing`, creating the lobby on first use; replies once EOS holds it.
    pub fn publish(&mut self, cx: Context<'_>, listing: Listing, reply: PublishReply) {
        let unchanged = self.advert.wanted.as_ref() == Some(&listing) && !self.advert.dirty && self.advert.lobby_id.is_some();
        if unchanged && !self.advert.updating {
            let _ = reply.send(Ok(()));
            return;
        }
        self.advert.wanted = Some(listing);
        self.advert.dirty = true;
        self.advert.waiting.push(reply);
        self.advance(cx);
    }

    /// Stops advertising and destroys the lobby.
    pub fn remove(&mut self, cx: Option<Context<'_>>) {
        self.advert.wanted = None;
        self.advert.dirty = false;
        for reply in self.advert.waiting.drain(..) {
            let _ = reply.send(Err("The listing was removed".into()));
        }
        if let Some(cx) = cx {
            self.advance(cx);
        }
    }

    /// Starts the next lobby call the advert needs, if none is running.
    fn advance(&mut self, cx: Context<'_>) {
        if self.advert.creating || self.advert.updating {
            return;
        }
        match (&self.advert.wanted, &self.advert.lobby_id) {
            (None, Some(_)) => self.destroy(cx),
            (Some(_), None) => self.create(cx),
            (Some(listing), Some(id)) if self.advert.dirty => {
                let listing = listing.clone();
                let id = id.clone();
                self.update(cx, &id, &listing);
            }
            _ => {}
        }
    }

    /// Creates a public lobby in the listing bucket. Only the host is ever a member, but searches skip
    /// full lobbies, so it keeps spare slots.
    fn create(&mut self, cx: Context<'_>) {
        let bucket = CString::new(BUCKET).unwrap_or_default();
        let options = ffi::CreateLobbyOptions {
            ApiVersion: 10,
            LocalUserId: cx.user,
            MaxLobbyMembers: LISTING_SLOTS,
            PermissionLevel: ffi::LOBBY_PUBLIC,
            bPresenceEnabled: 0,
            bAllowInvites: 0,
            BucketId: bucket.as_ptr(),
            bDisableHostMigration: 1,
            bEnableRTCRoom: 0,
            LocalRTCOptions: std::ptr::null(),
            LobbyId: std::ptr::null(),
            bEnableJoinById: 0,
            bRejoinAfterKickRequiresInvite: 0,
            AllowedPlatformIds: std::ptr::null(),
            AllowedPlatformIdsCount: 0,
            bCrossplayOptOut: 0,
            RTCRoomJoinActionType: 0,
        };
        self.advert.creating = true;
        // SAFETY: the options and bucket live for the call; the sink outlives the platform.
        unsafe { (cx.api.Lobby_CreateLobby)(self.lobby, &options, cx.data, on_lobby_created) };
    }

    /// Writes the listing's attributes onto the lobby.
    fn update(&mut self, cx: Context<'_>, id: &CStr, listing: &Listing) {
        let target = ffi::LobbyRefOptions { ApiVersion: 1, LocalUserId: cx.user, LobbyId: id.as_ptr() };
        let mut modification: Handle = std::ptr::null_mut();
        // SAFETY: the options live for the call and the out pointer is valid.
        let result = unsafe { (cx.api.Lobby_UpdateLobbyModification)(self.lobby, &target, &mut modification) };
        if result != ffi::SUCCESS {
            self.fail(cx.api, result);
            return;
        }
        for (key, value) in listing.attributes() {
            add_attribute(cx.api, modification, key, &value);
        }
        let options = ffi::UpdateLobbyOptions { ApiVersion: 1, LobbyModificationHandle: modification };
        self.advert.updating = true;
        self.advert.dirty = false;
        // SAFETY: the modification handle is live; EOS copies it before this returns, so it is released after.
        unsafe {
            (cx.api.Lobby_UpdateLobby)(self.lobby, &options, cx.data, on_lobby_updated);
            (cx.api.LobbyModification_Release)(modification);
        }
    }

    /// Destroys the lobby; the listing disappears from searches.
    fn destroy(&mut self, cx: Context<'_>) {
        let Some(id) = self.advert.lobby_id.take() else { return };
        let options = ffi::LobbyRefOptions { ApiVersion: 1, LocalUserId: cx.user, LobbyId: id.as_ptr() };
        // SAFETY: the options and id live for the call.
        unsafe { (cx.api.Lobby_DestroyLobby)(self.lobby, &options, cx.data, on_lobby_destroyed) };
    }

    /// Records a created lobby, then writes the listing or destroys it if the listing was removed meanwhile.
    pub fn created(&mut self, cx: Context<'_>, result: EResult, id: Option<String>) {
        self.advert.creating = false;
        match (result, id.and_then(|id| CString::new(id).ok())) {
            (ffi::SUCCESS, Some(id)) => {
                self.advert.lobby_id = Some(id);
                self.advert.dirty = true;
                self.advance(cx);
            }
            _ => self.fail(cx.api, result),
        }
    }

    /// Settles a finished attribute update and starts the next one if the listing changed meanwhile.
    pub fn updated(&mut self, cx: Context<'_>, result: EResult) {
        self.advert.updating = false;
        if result != ffi::SUCCESS {
            self.fail(cx.api, result);
            return;
        }
        if !self.advert.dirty {
            for reply in self.advert.waiting.drain(..) {
                let _ = reply.send(Ok(()));
            }
        }
        self.advance(cx);
    }

    /// Fails waiting publishes; the next publish tries again.
    fn fail(&mut self, api: &Api, result: EResult) {
        let message = format!("Could not list the campaign on EOS: {}", api.result_text(result));
        eprintln!("[eos] {message}");
        self.advert.dirty = true;
        for reply in self.advert.waiting.drain(..) {
            let _ = reply.send(Err(message.clone()));
        }
    }

    /// Searches the listing bucket; a search already running answers this request too.
    pub fn search(&mut self, cx: Context<'_>, reply: SearchReply) {
        if let Some(search) = &mut self.search {
            search.waiting.push(reply);
            return;
        }
        let options = ffi::CreateLobbySearchOptions { ApiVersion: 1, MaxResults: ffi::LOBBY_MAX_SEARCH_RESULTS };
        let mut handle: Handle = std::ptr::null_mut();
        // SAFETY: the options live for the call and the out pointer is valid.
        let created = unsafe { (cx.api.Lobby_CreateLobbySearch)(self.lobby, &options, &mut handle) };
        if created != ffi::SUCCESS {
            let _ = reply.send(Err(format!("Could not search EOS: {}", cx.api.result_text(created))));
            return;
        }
        let bucket = CString::new(BUCKET).unwrap_or_default();
        let parameter = ffi::AttributeData {
            ApiVersion: 1,
            Key: SEARCH_BUCKET_KEY.as_ptr(),
            Value: ffi::AttributeValue { AsUtf8: bucket.as_ptr() },
            ValueType: ffi::ATTRIBUTE_STRING,
        };
        let filter = ffi::SetParameterOptions { ApiVersion: 1, Parameter: &parameter, ComparisonOp: ffi::COMPARE_EQUAL };
        let find = ffi::FindOptions { ApiVersion: 1, LocalUserId: cx.user };
        // SAFETY: the handle is live and every option outlives its call.
        unsafe {
            (cx.api.LobbySearch_SetParameter)(handle, &filter);
            (cx.api.LobbySearch_Find)(handle, &find, cx.data, on_search_found);
        }
        self.search = Some(Search { handle, waiting: vec![reply] });
    }

    /// Reads a finished search into listings and answers everyone waiting.
    pub fn found(&mut self, api: &Api, result: EResult) {
        let Some(search) = self.search.take() else { return };
        let outcome = if result == ffi::SUCCESS || result == ffi::NOT_FOUND {
            Ok(read_results(api, search.handle))
        } else {
            Err(format!("Could not search EOS: {}", api.result_text(result)))
        };
        // SAFETY: nothing uses the search handle after this.
        unsafe { (api.LobbySearch_Release)(search.handle) };
        for reply in search.waiting {
            let _ = reply.send(outcome.clone());
        }
    }
}

/// Adds one attribute to a lobby modification.
fn add_attribute(api: &Api, modification: Handle, key: &str, value: &Value) {
    let Ok(key) = CString::new(key) else { return };
    let text = match value {
        Value::Text(text) => CString::new(text.replace('\0', "")).ok(),
        Value::Number(_) => None,
    };
    let (payload, kind) = match (value, &text) {
        (Value::Number(number), _) => (ffi::AttributeValue { AsInt64: *number }, ffi::ATTRIBUTE_INT64),
        (Value::Text(_), Some(text)) => (ffi::AttributeValue { AsUtf8: text.as_ptr() }, ffi::ATTRIBUTE_STRING),
        (Value::Text(_), None) => return,
    };
    let data = ffi::AttributeData { ApiVersion: 1, Key: key.as_ptr(), Value: payload, ValueType: kind };
    let options = ffi::AddAttributeOptions { ApiVersion: 2, Attribute: &data, Visibility: ffi::ATTRIBUTE_PUBLIC };
    // SAFETY: the data, key, and text live for the call; EOS copies them.
    unsafe { (api.LobbyModification_AddAttribute)(modification, &options) };
}

/// Every readable listing in a finished search.
fn read_results(api: &Api, search: Handle) -> Vec<ListedCampaign> {
    let version = ffi::VersionOnly { ApiVersion: 1 };
    // SAFETY: the search handle is live.
    let count = unsafe { (api.LobbySearch_GetSearchResultCount)(search, &version) };
    (0..count)
        .filter_map(|index| {
            let options = ffi::CopySearchResultOptions { ApiVersion: 1, LobbyIndex: index };
            let mut details: Handle = std::ptr::null_mut();
            // SAFETY: the out pointer is valid; a copied handle is released below.
            let copied = unsafe { (api.LobbySearch_CopySearchResultByIndex)(search, &options, &mut details) };
            if copied != ffi::SUCCESS {
                return None;
            }
            let campaign = read_details(api, details);
            // SAFETY: the copied handle is not used again.
            unsafe { (api.LobbyDetails_Release)(details) };
            campaign
        })
        .collect()
}

/// One search result's owner and listing.
fn read_details(api: &Api, details: Handle) -> Option<ListedCampaign> {
    let version = ffi::VersionOnly { ApiVersion: 1 };
    // SAFETY: the details handle is live.
    let owner = unsafe { (api.LobbyDetails_GetLobbyOwner)(details, &version) };
    let host = api.user_id_text(owner)?;
    let values: HashMap<String, Value> =
        KEYS.iter().filter_map(|key| read_attribute(api, details, key).map(|value| ((*key).to_owned(), value))).collect();
    Some(ListedCampaign { host, listing: Listing::from_attributes(&values)? })
}

/// One attribute of a search result, if present and of a type a listing uses.
fn read_attribute(api: &Api, details: Handle, key: &str) -> Option<Value> {
    let key = CString::new(key).ok()?;
    let options = ffi::CopyAttributeByKeyOptions { ApiVersion: 1, AttrKey: key.as_ptr() };
    let mut attribute: *mut ffi::LobbyAttribute = std::ptr::null_mut();
    // SAFETY: the out pointer is valid; a copied attribute is released below.
    let copied = unsafe { (api.LobbyDetails_CopyAttributeByKey)(details, &options, &mut attribute) };
    if copied != ffi::SUCCESS || attribute.is_null() {
        return None;
    }
    // SAFETY: EOS returned a live attribute whose data matches its value type.
    let value = unsafe {
        let data = (*attribute).Data.as_ref();
        data.and_then(|data| match data.ValueType {
            ffi::ATTRIBUTE_INT64 => Some(Value::Number(data.Value.AsInt64)),
            ffi::ATTRIBUTE_STRING => text(data.Value.AsUtf8).map(Value::Text),
            _ => None,
        })
    };
    // SAFETY: the attribute is not used again.
    unsafe { (api.Lobby_Attribute_Release)(attribute) };
    value
}

/// A C string as text, or `None` for null.
fn text(pointer: *const c_char) -> Option<String> {
    // SAFETY: EOS strings are NUL-terminated and live while their attribute does.
    (!pointer.is_null()).then(|| unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned())
}
