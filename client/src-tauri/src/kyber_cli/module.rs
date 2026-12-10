// Fills our own Kyber module folder (%ProgramData%\GalacticConquest\KyberModule), which kyber_cli injects from,
// so Kyber's shared folder that the official launcher updates is only read, apart from undoing older installs.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::{KyberError, KyberErrorCode};

// File name of the module the game loads.
const MODULE_FILE: &str = "Kyber.dll";
// Data files the module reads from its own folder: kit ids and star card unlock bits.
const DATA_FILES: [&str; 2] = ["gc-kit-ids.txt", "gc-unlock-bits.txt"];
// Files the module needs that only Kyber's own module release has: voice chat, the vanilla bundle index, the API CA.
const SUPPORT_FILES: [&str; 3] = ["vivoxsdk.dll", "VanillaBundleAggregation.kb", "ca_root.pem"];
// Text only our Kyber build contains (its startup log line); the official module lacks it.
const GC_MARKER: &[u8] = b"[GC] Kyber.dll build";
// SHA-256 of each support file our Kyber.dll was tested with (Kyber module release fc704d51, 2026-12-09, for the 2026-12-09 game update).
const TESTED_SUPPORT_HASHES: [(&str, &str); 3] = [
    ("vivoxsdk.dll", "2877728ca9712e2bdc22487e4dc7edefec22a183e97c5481c09b1f3a16c58040"),
    ("VanillaBundleAggregation.kb", "f8bc5be22972c0d2ab7a5e6c28798a1542be69cfda3d101719cc5f54655d298b"),
    ("ca_root.pem", "00bd8f289d931718f7484f1ed05d09e593e3460523e2c564caa9e1760cec9c84"),
];

// Our filled module folder, set once setup succeeded; launches pass it as --module-path.
static LAUNCH_DIR: OnceLock<PathBuf> = OnceLock::new();

// What setup did with the module.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ModuleInstall {
    // No module to install: none bundled, no repo build, or the developer opted out.
    NotBundled,
    // Our folder holds our module, its data files and Kyber's support files.
    Ready,
}

// Clears the read-only flag of a file, if it exists.
fn make_writable(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        let mut permissions = meta.permissions();
        if permissions.readonly() {
            #[allow(clippy::permissions_set_readonly_false, reason = "Windows only has the read-only flag")]
            permissions.set_readonly(false);
            let _ = fs::set_permissions(path, permissions);
        }
    }
}

// True when both files exist with the same size and write time (a copy keeps the write time).
fn same_stamp(a: &Path, b: &Path) -> bool {
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.len() == b.len() && a.modified().ok() == b.modified().ok(),
        _ => false,
    }
}

// True when both files exist with the same bytes.
fn same_bytes(a: &Path, b: &Path) -> bool {
    matches!((fs::read(a), fs::read(b)), (Ok(a), Ok(b)) if a == b)
}

// Copies `source` over `target`, leaving the copy writable (Bazel outputs are read-only).
fn copy_writable(source: &Path, target: &Path) -> Result<(), String> {
    make_writable(target);
    fs::copy(source, target).map_err(|error| format!("Could not copy {} to {}: {error}", source.display(), target.display()))?;
    make_writable(target);
    Ok(())
}

// True when the file is our Kyber build.
fn is_ours(path: &Path) -> bool {
    fs::read(path).is_ok_and(|bytes| bytes.windows(GC_MARKER.len()).any(|window| window == GC_MARKER))
}

// Fills `ours` with our module and data files and Kyber's support files from `kyber`, copying only what changed.
// Fails before writing anything when Kyber's support files are missing.
pub(super) fn fill(bundled: &Path, data_dir: &Path, kyber: &Path, ours: &Path) -> Result<(), String> {
    let missing: Vec<&str> = SUPPORT_FILES.into_iter().filter(|name| !kyber.join(name).is_file()).collect();
    if !missing.is_empty() {
        return Err(format!(
            "Kyber's module files are missing ({}) in {}. Install the Kyber launcher, start one game with it, then start this app again.",
            missing.join(", "),
            kyber.display()
        ));
    }
    fs::create_dir_all(ours).map_err(|error| format!("Could not create {}: {error}", ours.display()))?;
    for name in SUPPORT_FILES {
        let (source, target) = (kyber.join(name), ours.join(name));
        if !same_stamp(&source, &target) {
            copy_writable(&source, &target)?;
        }
    }
    let target = ours.join(MODULE_FILE);
    if !same_bytes(bundled, &target) {
        copy_writable(bundled, &target).map_err(|error| format!("{error}. Close Battlefront II, then start the app again."))?;
    }
    for name in DATA_FILES {
        let (source, target) = (data_dir.join(name), ours.join(name));
        if source.is_file() && !same_bytes(&source, &target) {
            copy_writable(&source, &target)?;
        }
    }
    Ok(())
}

// Lower-case hex SHA-256 of a file, streamed so the 142 MB bundle index is not held in memory.
fn sha256_hex(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    std::io::copy(&mut fs::File::open(path)?, &mut hasher)?;
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

// Names of the files in `dir` whose SHA-256 is not the expected one (unreadable files count as changed).
fn changed_files(dir: &Path, expected: &[(&str, &str)]) -> Vec<String> {
    expected
        .iter()
        .filter(|(name, hash)| sha256_hex(&dir.join(name)).map_or(true, |found| found != *hash))
        .map(|(name, _)| (*name).to_string())
        .collect()
}

// A warning for the player naming the support files that differ from the tested ones; None when all match.
fn support_warning(changed: &[String]) -> Option<String> {
    (!changed.is_empty()).then(|| {
        format!(
            "Kyber changed files that Galactic Conquest depends on: {}.\n\nGalactic Conquest was tested with the previous \
             versions of these files. Mods or voice chat may not work in battles until Galactic Conquest is updated.",
            changed.join(", ")
        )
    })
}

// Checks our copies of the support files on a background thread; a change is logged and shown in a Windows popup.
fn warn_on_support_changes(ours: PathBuf) {
    std::thread::spawn(move || {
        if let Some(message) = support_warning(&changed_files(&ours, &TESTED_SUPPORT_HASHES)) {
            crate::app_log::warn("kyber", &message);
            show_warning_popup("Galactic Conquest Remastered: Kyber files changed", &message);
        }
    });
}

// Shows a topmost Windows warning box with an OK button; blocks the calling thread until it is closed.
#[cfg(windows)]
fn show_warning_popup(title: &str, message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_TOPMOST, MessageBoxW};
    let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (title, message) = (wide(title), wide(message));
    // SAFETY: both strings are NUL-terminated UTF-16 buffers that outlive the call; no owner window is passed.
    let shown = unsafe {
        MessageBoxW(std::ptr::null_mut(), message.as_ptr(), title.as_ptr(), MB_OK | MB_ICONWARNING | MB_TOPMOST | MB_SETFOREGROUND)
    };
    if shown == 0 {
        crate::app_log::error("kyber", &format!("could not show the warning popup: {}", std::io::Error::last_os_error()));
    }
}

// Only Windows builds ship; elsewhere the log line is the warning.
#[cfg(not(windows))]
fn show_warning_popup(_title: &str, _message: &str) {}

// Older versions of this app copied our module over Kyber's. Puts back the newest official module saved beside it
// (`Kyber.dll.bak*`) and returns it; None when Kyber's module is not ours or no official backup exists.
pub(super) fn restore_official(kyber: &Path) -> Result<Option<PathBuf>, String> {
    let target = kyber.join(MODULE_FILE);
    if !is_ours(&target) {
        return Ok(None);
    }
    let entries = fs::read_dir(kyber).map_err(|error| format!("Could not list {}: {error}", kyber.display()))?;
    let mut backups: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().starts_with("Kyber.dll.bak"))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    backups.sort_by(|a, b| b.0.cmp(&a.0));
    let Some((_, official)) = backups.into_iter().find(|(_, path)| !is_ours(path)) else {
        return Ok(None);
    };
    copy_writable(&official, &target)?;
    Ok(Some(official))
}

// %ProgramData%, where both module folders live (a plain path, which Maxima's injector needs).
fn program_data() -> PathBuf {
    std::env::var_os("ProgramData").map_or_else(|| PathBuf::from("C:\\ProgramData"), PathBuf::from)
}

// Kyber's shared module folder, which the official launcher updates: %ProgramData%\Kyber\Module.
fn kyber_module_dir() -> PathBuf {
    program_data().join("Kyber").join("Module")
}

// Our module folder: %ProgramData%\GalacticConquest\KyberModule.
fn our_module_dir() -> PathBuf {
    program_data().join("GalacticConquest").join("KyberModule")
}

// The repo's own builds: Kyber.dll from `bazel build` in third_party/Kyber/Module, and the data files it reads.
fn repo_source() -> Option<(PathBuf, PathBuf)> {
    let root = crate::dev_paths::repo_root()?;
    let dll = root.join("third_party").join("Kyber").join("Module").join("bazel-bin").join(MODULE_FILE);
    Some((dll, root.join("content").join("factions")))
}

// Our module and the folder of its data files: the app's bundled copy in an installed build, the repo's own
// build in a debug build (so a local run never plays on the official module). GC_INSTALL_KYBER_MODULE=0 makes a
// debug build launch on Kyber's shared module instead. None when there is nothing to install.
fn module_source() -> Option<(PathBuf, PathBuf)> {
    if cfg!(debug_assertions) {
        let opted_out = std::env::var_os("GC_INSTALL_KYBER_MODULE").is_some_and(|value| value == "0");
        return if opted_out { None } else { repo_source() };
    }
    let bundled = super::bundle::resource_dir()?.join("kyber-module");
    Some((bundled.join(MODULE_FILE), bundled))
}

// Fills our module folder and remembers it for launches; also undoes an older install's copy over Kyber's module.
pub(super) fn install_ours() -> Result<ModuleInstall, KyberError> {
    let Some((dll, data_dir)) = module_source().filter(|(dll, _)| dll.is_file()) else {
        return Ok(ModuleInstall::NotBundled);
    };
    let failed = |message| KyberError { code: KyberErrorCode::ModuleInstallFailed, message };
    let kyber = kyber_module_dir();
    // Best effort: a running game holds the file, and the official launcher replaces it on its next update anyway.
    let _ = restore_official(&kyber);
    let ours = our_module_dir();
    fill(&dll, &data_dir, &kyber, &ours).map_err(failed)?;
    warn_on_support_changes(ours.clone());
    let _ = LAUNCH_DIR.set(ours);
    Ok(ModuleInstall::Ready)
}

// The folder launches inject our module from; None before setup filled it or when there is no module of ours.
pub(super) fn launch_dir() -> Option<&'static Path> {
    LAUNCH_DIR.get().map(PathBuf::as_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    // A scratch folder for one test, removed on drop.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("gc-kyber-module-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // Kyber's shared folder with the official module and its support files; returns (kyber, ours, bundled, data).
    fn setup(scratch: &Scratch) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let kyber = scratch.0.join("Kyber").join("Module");
        fs::create_dir_all(&kyber).unwrap();
        fs::write(kyber.join(MODULE_FILE), b"official").unwrap();
        for name in SUPPORT_FILES {
            fs::write(kyber.join(name), name.as_bytes()).unwrap();
        }
        let data = scratch.0.join("data");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("gc-kit-ids.txt"), b"Gameplay/Kits/A 0x1 0x2").unwrap();
        let bundled = scratch.0.join("bundled.dll");
        fs::write(&bundled, b"ours [GC] Kyber.dll build").unwrap();
        (kyber, scratch.0.join("GalacticConquest").join("KyberModule"), bundled, data)
    }

    #[test]
    fn our_folder_gets_the_module_data_and_support_files_and_kybers_folder_is_untouched() {
        let scratch = Scratch::new("fill");
        let (kyber, ours, bundled, data) = setup(&scratch);
        fill(&bundled, &data, &kyber, &ours).unwrap();
        assert_eq!(fs::read(ours.join(MODULE_FILE)).unwrap(), fs::read(&bundled).unwrap());
        assert_eq!(fs::read(ours.join("gc-kit-ids.txt")).unwrap(), b"Gameplay/Kits/A 0x1 0x2");
        assert!(!ours.join("gc-unlock-bits.txt").exists(), "a missing data file was invented");
        for name in SUPPORT_FILES {
            assert_eq!(fs::read(ours.join(name)).unwrap(), name.as_bytes());
            assert!(same_stamp(&kyber.join(name), &ours.join(name)), "{name} lost its write time");
        }
        assert_eq!(fs::read(kyber.join(MODULE_FILE)).unwrap(), b"official");
    }

    #[test]
    fn missing_support_files_fail_before_anything_is_written() {
        let scratch = Scratch::new("missing");
        let (kyber, ours, bundled, data) = setup(&scratch);
        fs::remove_file(kyber.join("vivoxsdk.dll")).unwrap();
        let error = fill(&bundled, &data, &kyber, &ours).unwrap_err();
        assert!(error.contains("vivoxsdk.dll"), "{error}");
        assert!(!ours.exists());
    }

    #[test]
    fn a_new_module_build_replaces_the_old_one_and_stays_replaceable() {
        let scratch = Scratch::new("update");
        let (kyber, ours, bundled, data) = setup(&scratch);
        fill(&bundled, &data, &kyber, &ours).unwrap();
        fs::write(&bundled, b"ours v2 [GC] Kyber.dll build").unwrap();
        let mut read_only = fs::metadata(&bundled).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&bundled, read_only).unwrap();
        fill(&bundled, &data, &kyber, &ours).unwrap();
        let installed = ours.join(MODULE_FILE);
        assert_eq!(fs::read(&installed).unwrap(), b"ours v2 [GC] Kyber.dll build");
        assert!(!fs::metadata(&installed).unwrap().permissions().readonly());
        make_writable(&bundled);
    }

    #[test]
    fn an_updated_support_file_is_copied_again() {
        let scratch = Scratch::new("support");
        let (kyber, ours, bundled, data) = setup(&scratch);
        fill(&bundled, &data, &kyber, &ours).unwrap();
        fs::write(kyber.join("ca_root.pem"), b"new certificate chain").unwrap();
        fill(&bundled, &data, &kyber, &ours).unwrap();
        assert_eq!(fs::read(ours.join("ca_root.pem")).unwrap(), b"new certificate chain");
    }

    #[test]
    fn our_module_left_in_kybers_folder_is_replaced_by_the_newest_official_backup() {
        let scratch = Scratch::new("restore");
        let (kyber, _, _, _) = setup(&scratch);
        let old_official = kyber.join("Kyber.dll.bak-11111111");
        fs::write(&old_official, b"official v1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        fs::write(kyber.join("Kyber.dll.bak-22222222"), b"official v2").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        fs::write(kyber.join("Kyber.dll.bak-33333333"), b"older ours [GC] Kyber.dll build").unwrap();
        fs::write(kyber.join(MODULE_FILE), b"ours [GC] Kyber.dll build").unwrap();
        let restored = restore_official(&kyber).unwrap();
        assert_eq!(restored, Some(kyber.join("Kyber.dll.bak-22222222")));
        assert_eq!(fs::read(kyber.join(MODULE_FILE)).unwrap(), b"official v2");
        assert_eq!(restore_official(&kyber).unwrap(), None, "the official module was replaced again");
    }

    #[test]
    fn the_official_module_and_a_folder_without_backups_are_left_alone() {
        let scratch = Scratch::new("leave");
        let (kyber, _, _, _) = setup(&scratch);
        assert_eq!(restore_official(&kyber).unwrap(), None);
        assert_eq!(fs::read(kyber.join(MODULE_FILE)).unwrap(), b"official");
        fs::write(kyber.join(MODULE_FILE), b"ours [GC] Kyber.dll build").unwrap();
        assert_eq!(restore_official(&kyber).unwrap(), None);
        assert_eq!(fs::read(kyber.join(MODULE_FILE)).unwrap(), b"ours [GC] Kyber.dll build");
    }

    #[test]
    fn a_debug_build_installs_the_repos_bazel_build_and_data_files() {
        let (dll, data_dir) = repo_source().unwrap();
        assert!(dll.ends_with(Path::new("third_party/Kyber/Module/bazel-bin/Kyber.dll")), "{}", dll.display());
        for name in DATA_FILES {
            assert!(data_dir.join(name).is_file(), "{name}");
        }
    }

    #[test]
    fn only_support_files_that_differ_from_the_tested_hashes_are_warned_about() {
        let scratch = Scratch::new("hashes");
        let (kyber, _, _, _) = setup(&scratch);
        let pem = sha256_hex(&kyber.join("ca_root.pem")).unwrap();
        let expected = [("vivoxsdk.dll", "not the hash of the file"), ("ca_root.pem", pem.as_str()), ("missing.bin", "00")];
        assert_eq!(changed_files(&kyber, &expected), ["vivoxsdk.dll", "missing.bin"]);
        assert_eq!(support_warning(&[]), None);
        let warning = support_warning(&["vivoxsdk.dll".to_string()]).unwrap();
        assert!(warning.contains("vivoxsdk.dll"), "{warning}");
        // Kyber.dll and VERSION are not ours to track; only the support files are.
        let tracked: Vec<&str> = TESTED_SUPPORT_HASHES.iter().map(|(name, _)| *name).collect();
        assert_eq!(tracked, SUPPORT_FILES);
    }

    #[test]
    fn the_hash_matches_a_known_digest() {
        let scratch = Scratch::new("digest");
        let file = scratch.0.join("abc.txt");
        fs::write(&file, b"abc").unwrap();
        assert_eq!(sha256_hex(&file).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn our_folder_sits_beside_kybers_under_program_data() {
        assert_eq!(kyber_module_dir().parent().unwrap().parent(), our_module_dir().parent().unwrap().parent());
        assert!(our_module_dir().ends_with(Path::new("GalacticConquest/KyberModule")));
    }
}
