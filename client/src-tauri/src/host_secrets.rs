// DPAPI-protected secrets under app-local data (Windows): host passwords and seat credentials. Only Rust reads them.
use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};
use tauri::path::BaseDirectory;

/// Storage key of the Nexus API key an earlier version kept; deleted at startup.
pub const NEXUS_KEY_NAME: &str = "nexus-api-key";

/// Saves a seat's credentials for the next run. The webview names a seat, never a storage key, so it cannot reach
/// the host passwords or the Nexus key kept beside them.
#[tauri::command]
pub fn seat_credentials_store(app: AppHandle, match_id: String, player_id: String, credentials: String) -> Result<(), String> {
    store_host_secret(&app, seat_key(&match_id, &player_id), credentials)
}

/// Loads a seat's saved credentials, if any.
#[tauri::command]
pub fn seat_credentials_load(app: AppHandle, match_id: String, player_id: String) -> Result<Option<String>, String> {
    load_host_secret(&app, seat_key(&match_id, &player_id))
}

/// Storage key of one seat's credentials.
fn seat_key(match_id: &str, player_id: &str) -> String {
    format!("seat:{match_id}:{player_id}")
}

/// Sanitizes a storage key into a safe file stem (no path separators).
pub fn sanitize_storage_key(key: &str) -> String {
    let trimmed = key.trim();
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() {
        return "default".to_string();
    }
    if out != trimmed {
        out.push_str(&format!("-{:016x}", fnv1a(trimmed.as_bytes())));
    }
    out
}

/// 64-bit FNV-1a: a stable suffix that keeps keys which sanitize alike in separate files.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3))
}

/// Resolves the on-disk blob path for a sanitized storage key.
pub fn secret_blob_path(base_dir: &Path, key: &str) -> PathBuf {
    base_dir.join(format!("{}.bin", sanitize_storage_key(key)))
}

/// Host secrets directory under app-local data.
pub fn host_secrets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .resolve("host-secrets", BaseDirectory::AppLocalData)
        .map_err(|error| format!("Could not resolve host secrets directory: {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
    Ok(dir)
}

/// Persists a host secret under the given key.
pub fn store_host_secret(app: &AppHandle, key: String, secret: String) -> Result<(), String> {
    let dir = host_secrets_dir(app)?;
    let path = secret_blob_path(&dir, &key);
    let protected = protect_secret(secret.as_bytes())?;
    crate::mods::nexus_download::write_replacing(&path, &protected).map_err(|error| format!("Could not write host secret: {error}"))
}

/// Loads a host secret when present.
pub fn load_host_secret(app: &AppHandle, key: String) -> Result<Option<String>, String> {
    let dir = host_secrets_dir(app)?;
    let path = secret_blob_path(&dir, &key);
    if !path.is_file() {
        return Ok(None);
    }
    let blob = fs::read(&path).map_err(|error| format!("Could not read host secret: {error}"))?;
    let plain = unprotect_secret(&blob)?;
    String::from_utf8(plain).map(Some).map_err(|_| "Host secret is not valid UTF-8.".to_string())
}

/// Deletes a stored host secret if it exists.
pub fn delete_host_secret(app: &AppHandle, key: String) -> Result<(), String> {
    let dir = host_secrets_dir(app)?;
    let path = secret_blob_path(&dir, &key);
    if path.is_file() {
        fs::remove_file(&path)
            .map_err(|error| format!("Could not delete host secret: {error}"))?;
    }
    Ok(())
}

#[cfg(windows)]
#[repr(C)]
struct DataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

#[cfg(windows)]
fn protect_secret(data: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{LocalFree, HLOCAL};
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let mut input = DataBlob {
        cb_data: data.len() as u32,
        pb_data: data.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &mut input as *mut DataBlob as *mut _,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output as *mut DataBlob as *mut _,
        )
    };
    if ok == 0 {
        return Err("Could not protect host secret (DPAPI).".to_string());
    }
    let protected = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };
    unsafe {
        LocalFree(output.pb_data as HLOCAL);
    }
    Ok(protected)
}

#[cfg(windows)]
fn unprotect_secret(blob: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{LocalFree, HLOCAL};
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN,
    };

    let mut input = DataBlob {
        cb_data: blob.len() as u32,
        pb_data: blob.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &mut input as *mut DataBlob as *mut _,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null_mut(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output as *mut DataBlob as *mut _,
        )
    };
    if ok == 0 {
        return Err("Could not read host secret (DPAPI).".to_string());
    }
    let plain = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };
    unsafe {
        LocalFree(output.pb_data as HLOCAL);
    }
    Ok(plain)
}

#[cfg(not(windows))]
fn protect_secret(_data: &[u8]) -> Result<Vec<u8>, String> {
    Err("Host secret storage is only supported on Windows.".to_string())
}

#[cfg(not(windows))]
fn unprotect_secret(_blob: &[u8]) -> Result<Vec<u8>, String> {
    Err("Host secret storage is only supported on Windows.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn sanitize_storage_key_strips_unsafe_chars() {
        assert!(sanitize_storage_key("match/abc:1").starts_with("match_abc_1-"));
        assert_eq!(sanitize_storage_key("   "), "default");
    }

    #[test]
    /// Keys that sanitize to the same stem still get their own blob files; already-safe keys keep their plain name.
    fn different_keys_never_share_a_blob_file() {
        let base = PathBuf::from(r"C:\app\host-secrets");
        assert_ne!(secret_blob_path(&base, "match/abc"), secret_blob_path(&base, "match:abc"), "two campaigns share one secret file");
        assert_ne!(secret_blob_path(&base, "match/abc"), secret_blob_path(&base, "match_abc"));
        assert_eq!(secret_blob_path(&base, "nexus-api-key"), base.join("nexus-api-key.bin"), "a safe key changed its file");
    }

    #[test]
    /// A seat key can never land on the Nexus key's file or a host password's file, whatever ids the webview sends.
    fn seat_keys_stay_apart_from_other_secrets() {
        let base = PathBuf::from(r"C:\app\host-secrets");
        for (m, p) in [("nexus-api-key", ""), ("", "nexus-api-key"), ("x", "../nexus-api-key"), ("host-opaque", "m")] {
            let path = secret_blob_path(&base, &seat_key(m, p));
            assert_ne!(path, secret_blob_path(&base, NEXUS_KEY_NAME));
            assert_ne!(path, secret_blob_path(&base, &format!("host-opaque:{m}")));
            assert!(path.file_name().unwrap().to_string_lossy().starts_with("seat_"), "{}", path.display());
        }
    }

    #[test]
    fn secret_blob_path_uses_sanitized_stem() {
        let base = PathBuf::from(r"C:\app\host-secrets");
        let path = secret_blob_path(&base, "match/abc");
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("match_abc-") && name.ends_with(".bin"), "{name}");
    }
}
