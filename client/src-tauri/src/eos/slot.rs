//! Debug builds only: a Device ID slot per dev copy of the app, so copies under one Windows user are separate EOS players.
//!
//! The SDK keeps this product's Device ID in Windows Credential Manager under `eos-sdk:<product id>:<n>`, one per
//! Windows user. Once the DLL is loaded, `redirect` points the DLL's own imports of `CredReadW`, `CredWriteW` and
//! `CredDeleteW` at wrappers that add `:slot-<name>` to those names. Only this process's memory changes, never the
//! DLL file. The first sign-in in a slot creates its Device ID there; `cmdkey /delete:<target>` removes it.

/// Marks the SDK's Device ID entries; other credential names pass through unchanged.
const SDK_TARGET_PREFIX: &str = "eos-sdk:";
/// Put between the SDK's entry name and the slot name.
const SLOT_MARK: &str = ":slot-";
/// Longest slot name, matching the dev instance name limit.
const MAX_NAME_LEN: usize = 24;

/// A slot name: lowercase letters, digits, and dashes, as dev instance names are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Name(String);

impl TryFrom<&str> for Name {
    type Error = String;

    // Accepts names that read cleanly inside a Credential Manager entry name.
    fn try_from(raw: &str) -> Result<Self, Self::Error> {
        let name = raw.trim();
        let valid = !name.is_empty()
            && !name.starts_with('-')
            && name.len() <= MAX_NAME_LEN
            && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        if valid {
            Ok(Self(name.to_string()))
        } else {
            Err(format!("{raw:?} is not a valid EOS slot name (a-z, 0-9, -, no leading dash, at most {MAX_NAME_LEN})."))
        }
    }
}

impl Name {
    /// The text added to the SDK's entry names, as UTF-16.
    fn suffix(&self) -> Vec<u16> {
        format!("{SLOT_MARK}{}", self.0).encode_utf16().collect()
    }
}

/// `target` (UTF-16, no terminator) with `suffix` added when it is an SDK entry; `None` leaves it as it is.
fn slotted(target: &[u16], suffix: &[u16]) -> Option<Vec<u16>> {
    let prefix: Vec<u16> = SDK_TARGET_PREFIX.encode_utf16().collect();
    if !target.starts_with(&prefix) || target.ends_with(suffix) {
        return None;
    }
    Some([target, suffix].concat())
}

#[cfg(windows)]
pub use hooks::redirect;

/// The credential wrappers the SDK's imports are pointed at.
#[cfg(windows)]
mod hooks {
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::BOOL;
    use windows_sys::Win32::Security::Credentials::{CRED_TYPE, CREDENTIALW, CredDeleteW, CredReadW, CredWriteW};
    use windows_sys::core::{PCWSTR, PWSTR};

    use super::super::imports::{self, Import, Replacement};
    use super::{Name, slotted};

    /// The DLL whose credential functions the SDK imports.
    const CREDENTIAL_DLL: &str = "advapi32.dll";
    /// Every import the SDK 1.20 DLL uses for the Device ID; finding fewer means the SDK changed.
    const WRAPPED: usize = 3;

    /// The slot suffix (UTF-16) the wrappers add; set once, before the first redirect.
    static SUFFIX: OnceLock<Vec<u16>> = OnceLock::new();

    /// Points the loaded SDK DLL `dll_name`'s credential imports at the slot wrappers for `slot`.
    ///
    /// Errors when another slot was set earlier, the DLL is not loaded, or its imports are not the three expected.
    pub fn redirect(dll_name: &str, slot: &Name) -> Result<(), String> {
        let suffix = SUFFIX.get_or_init(|| slot.suffix());
        if *suffix != slot.suffix() {
            return Err("This process already uses another EOS slot.".into());
        }
        let replacements = [
            Replacement { import: Import::Name("CredReadW"), with: read as *const () as usize },
            Replacement { import: Import::Name("CredWriteW"), with: write as *const () as usize },
            Replacement { import: Import::Name("CredDeleteW"), with: delete as *const () as usize },
        ];
        let wrapped = imports::redirect(dll_name, CREDENTIAL_DLL, &replacements)
            .map_err(|error| format!("The EOS slot cannot be set: {error}"))?;
        if wrapped != WRAPPED {
            return Err(format!("The EOS SDK imports {wrapped} of the {WRAPPED} credential functions slots need."));
        }
        crate::app_log::info("eos", &format!("device slot {}: credential imports redirected", slot.0));
        Ok(())
    }

    /// The NUL-terminated `target` renamed into the slot (terminated), or `None` to pass it through.
    ///
    /// # Safety
    /// `target` must be null or a NUL-terminated UTF-16 string.
    unsafe fn renamed(target: PCWSTR) -> Option<Vec<u16>> {
        let suffix = SUFFIX.get()?;
        if target.is_null() {
            return None;
        }
        // SAFETY: the caller guarantees a terminator, so the scan stops inside the string.
        let length = (0..).take_while(|&at| unsafe { *target.add(at) } != 0).count();
        // SAFETY: `length` units before the terminator are readable.
        let original = unsafe { std::slice::from_raw_parts(target, length) };
        let mut name = slotted(original, suffix)?;
        crate::app_log::info("eos", &format!("device slot entry: {}", String::from_utf16_lossy(&name)));
        name.push(0);
        Some(name)
    }

    /// `CredReadW` that reads the slot's entry.
    unsafe extern "system" fn read(target: PCWSTR, kind: CRED_TYPE, flags: u32, credential: *mut *mut CREDENTIALW) -> BOOL {
        // SAFETY: the SDK passes a NUL-terminated name.
        let name = unsafe { renamed(target) };
        let target = name.as_ref().map_or(target, |name| name.as_ptr());
        // SAFETY: the same arguments, with a name that lives for the call.
        unsafe { CredReadW(target, kind, flags, credential) }
    }

    /// `CredWriteW` that writes the slot's entry.
    unsafe extern "system" fn write(credential: *const CREDENTIALW, flags: u32) -> BOOL {
        if credential.is_null() {
            // SAFETY: passes the SDK's own arguments through.
            return unsafe { CredWriteW(credential, flags) };
        }
        // SAFETY: the SDK passes a valid credential.
        let mut copy = unsafe { std::ptr::read(credential) };
        // SAFETY: its target name is NUL-terminated.
        let Some(mut name) = (unsafe { renamed(copy.TargetName) }) else {
            // SAFETY: passes the SDK's own arguments through.
            return unsafe { CredWriteW(credential, flags) };
        };
        copy.TargetName = name.as_mut_ptr() as PWSTR;
        // SAFETY: the copy borrows the SDK's other fields, which live for the call, and a name that lives here.
        unsafe { CredWriteW(&copy, flags) }
    }

    /// `CredDeleteW` that deletes the slot's entry.
    unsafe extern "system" fn delete(target: PCWSTR, kind: CRED_TYPE, flags: u32) -> BOOL {
        // SAFETY: the SDK passes a NUL-terminated name.
        let name = unsafe { renamed(target) };
        let target = name.as_ref().map_or(target, |name| name.as_ptr());
        // SAFETY: the same arguments, with a name that lives for the call.
        unsafe { CredDeleteW(target, kind, flags) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// UTF-16 of `text`.
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn sdk_entries_get_the_slot_suffix() {
        let slot = Name::try_from("joiner").unwrap();
        let renamed = slotted(&wide("eos-sdk:abc:1"), &slot.suffix()).unwrap();
        assert_eq!(String::from_utf16(&renamed).unwrap(), "eos-sdk:abc:1:slot-joiner");
    }

    #[test]
    fn other_entries_and_slotted_entries_pass_through() {
        let suffix = Name::try_from("b").unwrap().suffix();
        assert_eq!(slotted(&wide("git:https://github.com"), &suffix), None);
        assert_eq!(slotted(&wide("eos-sdk:abc:1:slot-b"), &suffix), None);
    }

    #[test]
    fn slot_names_accept_instance_names_only() {
        assert!(Name::try_from("host").is_ok());
        assert!(Name::try_from("dev-2").is_ok());
        assert!(Name::try_from("").is_err());
        assert!(Name::try_from("-x").is_err());
        assert!(Name::try_from("Host").is_err());
        assert!(Name::try_from("a:b").is_err());
    }
}
