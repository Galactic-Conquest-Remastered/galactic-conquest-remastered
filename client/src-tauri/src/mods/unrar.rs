// RAR extract via Kyber's UnRAR.dll (RARLabs UnRAR license, decompress only).
use std::fs;
use std::path::{Path, PathBuf};

use super::nexus_download::{is_mod_file, refuse_taken, safe_file_name};

const RAR_OM_EXTRACT: u32 = 1;
const RAR_SKIP: i32 = 0;
const RAR_EXTRACT: i32 = 2;
const ERAR_END_ARCHIVE: i32 = 10;
const RHDF_ENCRYPTED: u32 = 0x04;
const RHDF_DIRECTORY: u32 = 0x20;

// Pulls .fbmod/.fbcollection files out of a RAR into `dir`, same caps as zip.
pub fn extract_rar(
    rar_path: &Path,
    stage: &Path,
    dir: &Path,
    max_entry: u64,
    max_total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    #[cfg(windows)]
    {
        extract_rar_win(rar_path, stage, dir, max_entry, max_total, progress)
    }
    #[cfg(not(windows))]
    {
        let _ = (rar_path, stage, dir, max_entry, max_total, progress);
        Err("This file is a .rar archive, which is not supported on this platform.".to_string())
    }
}

// UnRAR.dll beside the running exe (packaged app); debug builds fall back to the Kyber-vendored copy in the repo.
// A release never looks at the build machine's repo path, where another local user could plant a DLL.
pub fn unrar_dll_path() -> Option<PathBuf> {
    let beside_exe = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("UnRAR.dll")))
        .filter(|path| path.is_file());
    if beside_exe.is_some() {
        return beside_exe;
    }
    let kyber = crate::dev_paths::repo_root()?
        .join("third_party")
        .join("Kyber")
        .join("Launcher")
        .join("third_party")
        .join("libs")
        .join("UnRAR.dll");
    kyber.is_file().then_some(kyber)
}

#[cfg(windows)]
fn extract_rar_win(
    rar_path: &Path,
    stage: &Path,
    dir: &Path,
    max_entry: u64,
    max_total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    let dll = unrar_dll_path().ok_or_else(|| {
        "UnRAR.dll was not found. It lives in third_party/Kyber/Launcher/third_party/libs/.".to_string()
    })?;
    let lib = UnrarLib::load(&dll)?;
    let mut installed = Vec::new();
    let result = extract_entries(&lib, rar_path, stage, dir, (max_entry, max_total), &mut installed, progress);
    if result.is_err() {
        for path in &installed {
            let _ = fs::remove_file(path);
        }
    }
    result.map(|()| installed)
}

#[cfg(windows)]
struct UnrarLib {
    lib: libloading::Library,
}

#[cfg(windows)]
impl UnrarLib {
    // Loads UnRAR.dll from the Kyber tree or the app folder.
    fn load(path: &Path) -> Result<Self, String> {
        let lib = unsafe { libloading::Library::new(path) }
            .map_err(|error| format!("Could not load UnRAR.dll from {}: {error}", path.display()))?;
        Ok(Self { lib })
    }

    // Opens a RAR for extraction using wide-character paths.
    fn open(&self, data: *mut RarOpenArchiveDataEx) -> Result<*mut std::ffi::c_void, String> {
        let f: libloading::Symbol<unsafe extern "system" fn(*mut RarOpenArchiveDataEx) -> *mut std::ffi::c_void> =
            unsafe { self.lib.get(b"RAROpenArchiveEx\0") }
                .map_err(|_| "UnRAR.dll is missing RAROpenArchiveEx.".to_string())?;
        Ok(unsafe { f(data) })
    }

    // Reads the next entry header with 64-bit sizes and Unicode file names.
    fn read(&self, handle: *mut std::ffi::c_void, header: *mut RarHeaderDataEx) -> Result<i32, String> {
        let f: libloading::Symbol<unsafe extern "system" fn(*mut std::ffi::c_void, *mut RarHeaderDataEx) -> i32> =
            unsafe { self.lib.get(b"RARReadHeaderEx\0") }
                .map_err(|_| "UnRAR.dll is missing RARReadHeaderEx.".to_string())?;
        Ok(unsafe { f(handle, header) })
    }

    // Extracts or skips the current entry using a wide-character destination path.
    fn process(&self, handle: *mut std::ffi::c_void, op: i32, dest: *mut u16) -> Result<i32, String> {
        let f: libloading::Symbol<unsafe extern "system" fn(*mut std::ffi::c_void, i32, *mut u16, *mut u16) -> i32> =
            unsafe { self.lib.get(b"RARProcessFileW\0") }
                .map_err(|_| "UnRAR.dll is missing RARProcessFileW.".to_string())?;
        Ok(unsafe { f(handle, op, std::ptr::null_mut(), dest) })
    }

    // Closes an open archive handle.
    fn close(&self, handle: *mut std::ffi::c_void) {
        if let Ok(f) = unsafe {
            self.lib.get::<unsafe extern "system" fn(*mut std::ffi::c_void) -> i32>(b"RARCloseArchive\0")
        } {
            unsafe { f(handle) };
        }
    }
}

#[cfg(windows)]
#[repr(C, packed(1))]
struct RarOpenArchiveDataEx {
    arc_name: *mut i8,
    arc_name_w: *mut u16,
    open_mode: u32,
    open_result: u32,
    cmt_buf: *mut i8,
    cmt_buf_size: u32,
    cmt_size: u32,
    cmt_state: u32,
    flags: u32,
    callback: usize,
    user_data: isize,
    op_flags: u32,
    cmt_buf_w: *mut u16,
    mark_of_the_web: *mut u16,
    reserved: [u32; 23],
}

#[cfg(windows)]
#[repr(C, packed(1))]
struct RarHeaderDataEx {
    arc_name: [u8; 1024],
    arc_name_w: [u16; 1024],
    file_name: [u8; 1024],
    file_name_w: [u16; 1024],
    flags: u32,
    pack_size: u32,
    pack_size_high: u32,
    unp_size: u32,
    unp_size_high: u32,
    host_os: u32,
    file_crc: u32,
    file_time: u32,
    unp_ver: u32,
    method: u32,
    file_attr: u32,
    cmt_buf: *mut i8,
    cmt_buf_size: u32,
    cmt_size: u32,
    cmt_state: u32,
    dict_size: u32,
    hash_type: u32,
    hash: [u8; 32],
    redir_type: u32,
    redir_name: *mut u16,
    redir_name_size: u32,
    dir_target: u32,
    mtime_low: u32,
    mtime_high: u32,
    ctime_low: u32,
    ctime_high: u32,
    atime_low: u32,
    atime_high: u32,
    arc_name_ex: *mut u16,
    arc_name_ex_size: u32,
    file_name_ex: *mut u16,
    file_name_ex_size: u32,
    reserved: [u32; 982],
}

// Encodes a path as a NUL-terminated UTF-16 buffer for Windows wide-character APIs.
#[cfg(windows)]
fn wide_nul(path: &Path) -> Result<Vec<u16>, String> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err("The file path contains a NUL character.".to_string());
    }
    let mut out = Vec::with_capacity(wide.len() + 1);
    out.extend_from_slice(&wide);
    out.push(0);
    Ok(out)
}

// Combines UnRAR's low and high 32-bit unpacked size words into a 64-bit byte count.
fn unpacked_size(low: u32, high: u32) -> u64 {
    ((high as u64) << 32) | (low as u64)
}

#[cfg(windows)]
fn extract_entries(
    lib: &UnrarLib,
    rar_path: &Path,
    stage: &Path,
    dir: &Path,
    (max_entry, max_total): (u64, u64),
    installed: &mut Vec<PathBuf>,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    let mut arc_name_w = wide_nul(rar_path)?;
    let mut open: RarOpenArchiveDataEx = unsafe { std::mem::zeroed() };
    open.arc_name_w = arc_name_w.as_mut_ptr();
    open.open_mode = RAR_OM_EXTRACT;
    let handle = lib.open(&mut open)?;
    let open_result = { open.open_result };
    if handle.is_null() || open_result != 0 {
        return Err("Could not open the RAR archive.".to_string());
    }
    struct Close<'a> {
        lib: &'a UnrarLib,
        handle: *mut std::ffi::c_void,
    }
    impl Drop for Close<'_> {
        fn drop(&mut self) {
            self.lib.close(self.handle);
        }
    }
    let _guard = Close { lib, handle };

    let mut seen = std::collections::HashSet::new();
    let mut total = 0u64;
    let mut header: Box<RarHeaderDataEx> = unsafe { Box::new(std::mem::zeroed()) };
    loop {
        *header = unsafe { std::mem::zeroed() };
        let status = lib.read(handle, &mut *header)?;
        if status == ERAR_END_ARCHIVE {
            break;
        }
        if status != 0 {
            return Err(rar_status(status));
        }
        let flags = { header.flags };
        if flags & RHDF_DIRECTORY != 0 {
            let skip = lib.process(handle, RAR_SKIP, std::ptr::null_mut())?;
            if skip != 0 {
                return Err(rar_status(skip));
            }
            continue;
        }
        if flags & RHDF_ENCRYPTED != 0 {
            return Err("This archive is password-protected.".to_string());
        }
        let file_name_w = { header.file_name_w };
        let raw = wide_buf_str(&file_name_w);
        let Some(leaf) = Path::new(&raw).file_name().and_then(|name| name.to_str()) else {
            let skip = lib.process(handle, RAR_SKIP, std::ptr::null_mut())?;
            if skip != 0 {
                return Err(rar_status(skip));
            }
            continue;
        };
        if !is_mod_file(leaf) {
            let skip = lib.process(handle, RAR_SKIP, std::ptr::null_mut())?;
            if skip != 0 {
                return Err(rar_status(skip));
            }
            continue;
        }
        let name = safe_file_name(leaf);
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("The archive contains more than one file named {name}."));
        }
        let declared = unpacked_size(header.unp_size, header.unp_size_high);
        let budget = max_entry.min(max_total.saturating_sub(total));
        if declared > budget {
            return Err("The archive expands beyond the allowed size.".to_string());
        }
        refuse_taken(dir, &name)?;
        let target = stage.join(&name);
        let mut dest_w = wide_nul(&target).map_err(|_| format!("Could not write {name}."))?;
        let extracted = lib.process(handle, RAR_EXTRACT, dest_w.as_mut_ptr())?;
        if extracted != 0 {
            let _ = fs::remove_file(&target);
            return Err(rar_status(extracted));
        }
        let written = fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
        if written > budget {
            let _ = fs::remove_file(&target);
            return Err("The archive expands beyond the allowed size.".to_string());
        }
        installed.push(target);
        total += written;
        // A RAR names its total only entry by entry, so the expected total stays unknown (0).
        progress(total, 0);
    }
    if installed.is_empty() {
        return Err("The archive contains no .fbmod or .fbcollection files.".to_string());
    }
    Ok(())
}

// Decodes a NUL-terminated UTF-16 buffer into a Rust String.
#[cfg(windows)]
fn wide_buf_str(buf: &[u16]) -> String {
    let end = buf.iter().position(|unit| *unit == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

#[cfg(windows)]
fn rar_status(code: i32) -> String {
    match code {
        12 | 13 | 14 => "The archive is damaged.".to_string(),
        15 => "Could not open the RAR archive.".to_string(),
        22 | 24 => "This archive is password-protected.".to_string(),
        _ => format!("Could not extract the RAR archive (error {code})."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kyber_ships_unrar_dll() {
        assert!(
            unrar_dll_path().is_some(),
            "expected UnRAR.dll in third_party/Kyber/Launcher/third_party/libs/"
        );
    }

    #[test]
    fn unpacked_size_combines_high_and_low_words_above_4gib() {
        assert_eq!(unpacked_size(0, 1), 1u64 << 32);
        assert_eq!(unpacked_size(512, 2), (2u64 << 32) + 512);
    }

    #[cfg(windows)]
    #[test]
    fn wide_helpers_preserve_non_ascii_paths() {
        let path = Path::new(r"C:\Users\Jürgen\Mods\日本語.rar");
        let wide = wide_nul(path).unwrap();
        assert_eq!(*wide.last().unwrap(), 0);
        assert_eq!(wide_buf_str(&wide), r"C:\Users\Jürgen\Mods\日本語.rar");
    }
}
