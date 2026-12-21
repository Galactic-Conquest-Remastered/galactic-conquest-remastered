//! Writes the gc-conquest plugin and this match's config where the battle server loads it.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::Context;

use crate::store::write_atomic;

/// Files the server writes per match; never copied from the source tree.
const MATCH_FILES: [&str; 3] = ["gc-config.lua", "gc-conquest.json", "gc-live.lua"];

/// Where the plugin comes from and where a match's copy goes.
#[derive(Debug, Clone)]
pub struct Staging {
    source: Option<PathBuf>,
    target: PathBuf,
}

impl Staging {
    /// Copies the unpacked plugin at `source`, when there is one, into `target`, the folder the battle
    /// server loads.
    #[must_use]
    pub fn new(source: Option<PathBuf>, target: PathBuf) -> Self {
        Self { source, target }
    }

    /// The folder the battle server loads.
    #[must_use]
    pub fn target(&self) -> &Path {
        &self.target
    }

    /// Syncs the plugin tree (when a source exists) and writes `server/gc-config.lua`.
    ///
    /// # Errors
    /// Fails when the folder cannot be written.
    pub fn write(&self, lua: &str) -> anyhow::Result<()> {
        fs::create_dir_all(&self.target).with_context(|| format!("Could not create {}", self.target.display()))?;
        if let Some(source) = self.source.as_deref().filter(|source| source.is_dir()) {
            sync_tree(source, &self.target)?;
        }
        write_atomic(&self.target.join("server").join("gc-config.lua"), lua.as_bytes())
    }

    /// Deletes this match's config so its secret does not outlive the battle.
    pub fn clear(&self) {
        for path in [self.target.join("server").join("gc-config.lua"), self.target.join("gc-conquest.json")] {
            for attempt in 0..5 {
                match fs::remove_file(&path) {
                    Ok(()) => break,
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
                    Err(err) if attempt < 4 && (err.kind() == std::io::ErrorKind::PermissionDenied || err.raw_os_error() == Some(32)) => {
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    Err(err) => {
                        tracing::warn!(path = %path.display(), error = %err, "battle.staging.clear.failed");
                        break;
                    }
                }
            }
        }
    }
}

/// Copies `source` into `dest`, skipping per-match files and files whose bytes already match.
fn sync_tree(source: &Path, dest: &Path) -> anyhow::Result<()> {
    for entry in fs::read_dir(source).with_context(|| format!("Could not read {}", source.display()))? {
        let entry = entry?;
        let name = entry.file_name();
        if MATCH_FILES.iter().any(|skip| name == *skip) {
            continue;
        }
        let (from, to) = (entry.path(), dest.join(&name));
        let kind = entry.file_type()?;
        if kind.is_dir() {
            fs::create_dir_all(&to)?;
            sync_tree(&from, &to)?;
        } else if kind.is_file() && fs::read(&to).ok() != Some(fs::read(&from)?) {
            fs::copy(&from, &to).with_context(|| format!("Could not copy {}", from.display()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_copies_the_tree_but_never_old_match_files_and_clear_removes_the_secret() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("src");
        fs::create_dir_all(source.join("server")).unwrap();
        fs::write(source.join("server/main.lua"), "x").unwrap();
        fs::write(source.join("server/gc-config.lua"), "stale secret").unwrap();
        let staging = Staging::new(Some(source), root.path().join("out"));
        staging.write("return {}\n").unwrap();
        assert_eq!(fs::read_to_string(root.path().join("out/server/main.lua")).unwrap(), "x");
        assert_eq!(fs::read_to_string(root.path().join("out/server/gc-config.lua")).unwrap(), "return {}\n");
        staging.clear();
        assert!(!root.path().join("out/server/gc-config.lua").exists());
    }
}
