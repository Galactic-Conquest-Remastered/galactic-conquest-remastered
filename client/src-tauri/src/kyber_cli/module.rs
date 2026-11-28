// Installs our Kyber.dll into %ProgramData%\Kyber\Module, the copy the game loads, backing up a different one.
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{KyberError, KyberErrorCode};

// File name of the module the game loads.
const MODULE_FILE: &str = "Kyber.dll";
// Data files the module reads from its own folder: kit ids and star card unlock bits.
const DATA_FILES: [&str; 2] = ["gc-kit-ids.txt", "gc-unlock-bits.txt"];

// What an install attempt did.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum ModuleInstall {
    // No module to install: none bundled, no repo build, or the developer opted out.
    NotBundled,
    // The installed module already is the bundled one.
    UpToDate,
    // The bundled module was copied; `backup` holds the module it replaced, if any.
    Installed { backup: Option<PathBuf> },
}

// Hex SHA-256 of a file.
fn sha256_hex(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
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

// Copies `bundled` over `module_dir\Kyber.dll`. A different module already there is first saved as
// `Kyber.dll.bak-<first 8 hex of its SHA-256>`; an existing backup of the same content is kept as it is.
pub(super) fn install(bundled: &Path, module_dir: &Path) -> Result<ModuleInstall, String> {
    if !bundled.is_file() {
        return Ok(ModuleInstall::NotBundled);
    }
    let target = module_dir.join(MODULE_FILE);
    let new_hash = sha256_hex(bundled)?;
    let mut backup = None;
    if target.is_file() {
        let old_hash = sha256_hex(&target)?;
        if old_hash == new_hash {
            return Ok(ModuleInstall::UpToDate);
        }
        let saved = module_dir.join(format!("{MODULE_FILE}.bak-{}", &old_hash[..8]));
        if !saved.exists() {
            fs::copy(&target, &saved).map_err(|error| format!("Could not back up {}: {error}", target.display()))?;
        }
        backup = Some(saved);
    }
    fs::create_dir_all(module_dir).map_err(|error| format!("Could not create {}: {error}", module_dir.display()))?;
    // A read-only module (Bazel outputs are) cannot be overwritten, now or by the next update.
    make_writable(&target);
    fs::copy(bundled, &target).map_err(|error| {
        format!("Could not install Kyber.dll to {}: {error}. Close Battlefront II and the Kyber launcher, then start the app again.", target.display())
    })?;
    make_writable(&target);
    Ok(ModuleInstall::Installed { backup })
}

// Copies a bundled data file next to the module when it differs from the installed one.
pub(super) fn install_data_file(bundled: &Path, module_dir: &Path) -> Result<(), String> {
    let Some(name) = bundled.file_name() else {
        return Ok(());
    };
    let target = module_dir.join(name);
    if !bundled.is_file() || fs::read(&target).ok() == fs::read(bundled).ok() {
        return Ok(());
    }
    fs::create_dir_all(module_dir).map_err(|error| format!("Could not create {}: {error}", module_dir.display()))?;
    make_writable(&target);
    fs::copy(bundled, &target).map_err(|error| format!("Could not install {}: {error}", target.display()))?;
    Ok(())
}

// The module folder the game reads: %ProgramData%\Kyber\Module.
fn module_dir() -> PathBuf {
    let base = std::env::var_os("ProgramData").map_or_else(|| PathBuf::from("C:\\ProgramData"), PathBuf::from);
    base.join("Kyber").join("Module")
}

// The repo's own builds: Kyber.dll from `bazel build` in third_party/Kyber/Module, and the data files it reads.
fn repo_source() -> Option<(PathBuf, PathBuf)> {
    let root = crate::dev_paths::repo_root()?;
    let dll = root.join("third_party").join("Kyber").join("Module").join("bazel-bin").join(MODULE_FILE);
    Some((dll, root.join("content").join("factions")))
}

// Our module and the folder of its data files: the app's bundled copy in an installed build, the repo's own
// build in a debug build (so a local run never plays on a stock module). GC_INSTALL_KYBER_MODULE=0 makes a debug
// build leave the installed module alone. None when there is nothing to install.
fn module_source() -> Option<(PathBuf, PathBuf)> {
    if cfg!(debug_assertions) {
        let opted_out = std::env::var_os("GC_INSTALL_KYBER_MODULE").is_some_and(|value| value == "0");
        return if opted_out { None } else { repo_source() };
    }
    let bundled = super::bundle::resource_dir()?.join("kyber-module");
    Some((bundled.join(MODULE_FILE), bundled))
}

// Installs our module and its data files where the game loads them.
pub(super) fn install_ours() -> Result<ModuleInstall, KyberError> {
    let Some((dll, data_dir)) = module_source() else {
        return Ok(ModuleInstall::NotBundled);
    };
    let failed = |message| KyberError { code: KyberErrorCode::ModuleInstallFailed, message };
    let installed = install(&dll, &module_dir()).map_err(failed)?;
    if installed != ModuleInstall::NotBundled {
        for name in DATA_FILES {
            install_data_file(&data_dir.join(name), &module_dir()).map_err(failed)?;
        }
    }
    Ok(installed)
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

    #[test]
    fn nothing_is_installed_when_no_module_is_bundled() {
        let scratch = Scratch::new("none");
        let result = install(&scratch.0.join("missing.dll"), &scratch.0.join("Module")).unwrap();
        assert_eq!(result, ModuleInstall::NotBundled);
        assert!(!scratch.0.join("Module").exists());
    }

    #[test]
    fn a_fresh_machine_gets_the_module_and_the_folder() {
        let scratch = Scratch::new("fresh");
        let bundled = scratch.0.join("bundled.dll");
        fs::write(&bundled, b"ours").unwrap();
        let module_dir = scratch.0.join("Kyber").join("Module");
        assert_eq!(install(&bundled, &module_dir).unwrap(), ModuleInstall::Installed { backup: None });
        assert_eq!(fs::read(module_dir.join("Kyber.dll")).unwrap(), b"ours");
    }

    #[test]
    fn a_read_only_module_can_be_replaced_and_the_new_one_stays_replaceable() {
        let scratch = Scratch::new("readonly");
        let bundled = scratch.0.join("bundled.dll");
        fs::write(&bundled, b"ours").unwrap();
        let mut read_only = fs::metadata(&bundled).unwrap().permissions();
        read_only.set_readonly(true);
        fs::set_permissions(&bundled, read_only).unwrap();
        let installed = scratch.0.join("Kyber.dll");
        fs::write(&installed, b"stock").unwrap();
        let mut locked = fs::metadata(&installed).unwrap().permissions();
        locked.set_readonly(true);
        fs::set_permissions(&installed, locked).unwrap();
        install(&bundled, &scratch.0).unwrap();
        assert_eq!(fs::read(&installed).unwrap(), b"ours");
        assert!(!fs::metadata(&installed).unwrap().permissions().readonly());
        make_writable(&bundled);
    }

    #[test]
    fn a_data_file_is_copied_and_a_missing_one_is_skipped() {
        let scratch = Scratch::new("kitids");
        let bundled = scratch.0.join("gc-kit-ids.txt");
        fs::write(&bundled, b"Gameplay/Kits/A 0x1 0x2").unwrap();
        let module_dir = scratch.0.join("Module");
        install_data_file(&bundled, &module_dir).unwrap();
        assert_eq!(fs::read(module_dir.join("gc-kit-ids.txt")).unwrap(), b"Gameplay/Kits/A 0x1 0x2");
        install_data_file(&scratch.0.join("missing.txt"), &module_dir).unwrap();
        assert!(!module_dir.join("missing.txt").exists());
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
    fn the_same_module_is_left_alone() {
        let scratch = Scratch::new("same");
        let bundled = scratch.0.join("bundled.dll");
        fs::write(&bundled, b"ours").unwrap();
        fs::write(scratch.0.join("Kyber.dll"), b"ours").unwrap();
        assert_eq!(install(&bundled, &scratch.0).unwrap(), ModuleInstall::UpToDate);
    }

    #[test]
    fn a_different_module_is_backed_up_once_then_replaced() {
        let scratch = Scratch::new("replace");
        let bundled = scratch.0.join("bundled.dll");
        fs::write(&bundled, b"ours").unwrap();
        fs::write(scratch.0.join("Kyber.dll"), b"stock").unwrap();
        let ModuleInstall::Installed { backup: Some(backup) } = install(&bundled, &scratch.0).unwrap() else {
            panic!("expected a backup");
        };
        assert_eq!(fs::read(&backup).unwrap(), b"stock");
        assert_eq!(fs::read(scratch.0.join("Kyber.dll")).unwrap(), b"ours");
        // A later stock reinstall is saved under the same name, which is kept as it is.
        fs::write(scratch.0.join("Kyber.dll"), b"stock").unwrap();
        install(&bundled, &scratch.0).unwrap();
        assert_eq!(fs::read(&backup).unwrap(), b"stock");
    }
}
