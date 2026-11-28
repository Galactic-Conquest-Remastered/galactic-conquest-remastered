// The one place the shell learns where its source repository is, for development fallbacks.
use std::path::PathBuf;

// The repository this was built from. Debug builds only, so a shipped program holds no build-machine path
// and never reads one.
#[cfg(debug_assertions)]
pub fn repo_root() -> Option<PathBuf> {
    Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join(".."))
}

// A release build has no source repository.
#[cfg(not(debug_assertions))]
pub fn repo_root() -> Option<PathBuf> {
    None
}
