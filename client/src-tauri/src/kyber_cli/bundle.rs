// Locates the kyber_cli executable: the installed app's bundled copy, or third_party/kyber-cli in the repo.
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::{KyberError, KyberErrorCode};

static RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

// Remembers the app's resource folder, where the installer puts `kyber-cli` and `kyber-module`.
pub fn set_resource_dir(dir: Option<PathBuf>) {
    if let Some(dir) = dir {
        let _ = RESOURCE_DIR.set(dir);
    }
}

// The app's resource folder, once known.
pub(super) fn resource_dir() -> Option<&'static Path> {
    RESOURCE_DIR.get().map(PathBuf::as_path)
}

// Directory that holds kyber_cli and the files it loads. Debug builds prefer the repo's fresh build; an
// installed build has only its bundled copy. Whichever has kyber_cli wins, else the preferred one is reported.
pub(super) fn bundle_dir() -> PathBuf {
    // GC_KYBER_CLI_DIR (debug builds) runs another checkout's kyber_cli: Maxima's service is registered to one path,
    // and a copy at any other path reinstalls it, which needs an administrator prompt.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("GC_KYBER_CLI_DIR").filter(|dir| !dir.is_empty()) {
        return PathBuf::from(dir);
    }
    let repo =crate::dev_paths::repo_root().map(|root| root.join("third_party").join("kyber-cli"));
    let bundled = resource_dir().map(|dir| dir.join("kyber-cli"));
    let order: Vec<PathBuf> = repo.into_iter().chain(bundled).collect();
    let has_cli = |dir: &PathBuf| dir.join(cli_file_name()).is_file();
    order.iter().find(|dir| has_cli(dir)).or_else(|| order.first()).cloned().unwrap_or_else(|| PathBuf::from("kyber-cli"))
}

// kyber_cli beside the Maxima binaries and rust library.
pub(super) fn cli_path() -> Result<PathBuf, KyberError> {
    let dir = bundle_dir();
    let cli = dir.join(cli_file_name());
    if !cli.is_file() {
        return Err(KyberError {
            code: KyberErrorCode::CliNotFound,
            message: "kyber_cli.exe was not found. Reinstall the app, or in the repo build it with scripts/build/build-kyber-cli.ps1.".to_string(),
        });
    }
    let missing: Vec<&str> = sibling_files()
        .into_iter()
        .filter(|name| !dir.join(name).is_file())
        .collect();
    if !missing.is_empty() {
        return Err(KyberError {
            code: KyberErrorCode::MaximaMissing,
            message: format!(
                "Kyber CLI bundle is missing {} in {}.",
                missing.join(", "),
                dir.display()
            ),
        });
    }
    Ok(cli)
}

// File name of the extracted CLI.
fn cli_file_name() -> &'static str {
    if cfg!(windows) {
        "kyber_cli.exe"
    } else {
        "kyber_cli"
    }
}

// Binaries that have to sit next to kyber_cli.
fn sibling_files() -> Vec<&'static str> {
    if cfg!(windows) {
        vec!["rust_lib.dll", "maxima-service.exe", "maxima-bootstrap.exe"]
    } else {
        vec!["librust_lib.so", "maxima-bootstrap"]
    }
}
