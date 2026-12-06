// The one place the shell learns where its source repository is, for development fallbacks.
use std::path::PathBuf;

// The repository this was built from, without `..` parts: Maxima rejects its background service when the path
// kyber_cli runs from is spelled differently from the one it registered, and asks for elevation again. Debug builds
// only, so a shipped program holds no build-machine path and never reads one.
#[cfg(debug_assertions)]
pub fn repo_root() -> Option<PathBuf> {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).map(PathBuf::from)
}

// A release build has no source repository.
#[cfg(not(debug_assertions))]
pub fn repo_root() -> Option<PathBuf> {
    None
}
