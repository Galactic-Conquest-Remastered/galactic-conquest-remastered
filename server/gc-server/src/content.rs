//! Reads the built-in and host content folders into the content library.

use std::fs;
use std::path::Path;

use anyhow::Context;
use gc_content::{Content, ContentFiles, TextFile};
use tracing::warn;

/// Largest content file read; bigger files are skipped.
const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;

/// Loads content from `builtin` (holding `galaxies/` and `factions/`) plus the host folders.
///
/// # Errors
/// Fails when a built-in file is missing or invalid.
pub fn load(builtin: &Path, user_galaxies: &Path, user_factions: &Path) -> anyhow::Result<Content> {
    let factions = builtin.join("factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).with_context(|| format!("Could not read factions/{name}"));
    let files = ContentFiles {
        builtin_galaxies: read_folder(&builtin.join("galaxies"), true)?,
        user_galaxies: read_folder(user_galaxies, false)?,
        builtin_factions: read_folder(&factions, true)?,
        user_factions: read_folder(user_factions, false)?,
        shop_rules: read("shop-rules.json")?,
        weapon_tiers: read("weapon-tiers.json")?,
        unlock_tiers: read("unlock-tiers.json")?,
    };
    let content = Content::load(&files).context("Built-in content is invalid")?;
    for skipped in content.skipped() {
        let reasons: Vec<String> = skipped.issues.iter().map(|issue| format!("{}: {}", issue.path(), issue.message())).collect();
        warn!(file = %skipped.file, reasons = %reasons.join("; "), "content.host_file.skipped");
    }
    Ok(content)
}

/// Reads every `.json` file in a folder; a missing host folder is empty, a missing built-in one fails.
fn read_folder(dir: &Path, required: bool) -> anyhow::Result<Vec<TextFile>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if !required && err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Vec::new());
        }
        Err(err) => return Err(err).with_context(|| format!("Could not list {}", dir.display())),
    };
    let mut files = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        let is_json = path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
        let Ok(meta) = entry.metadata() else { continue };
        if !is_json || !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_FILE_BYTES {
            warn!(path = %path.display(), max_bytes = MAX_FILE_BYTES, "content.file.too_large");
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        match fs::read_to_string(&path) {
            Ok(text) => files.push(TextFile { name, text }),
            Err(err) if !required => {
                warn!(path = %path.display(), error = %err, "content.file.skipped");
            }
            Err(err) => {
                return Err(err).with_context(|| format!("Could not read {}", path.display()));
            }
        }
    }
    files.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(files)
}
