// Nexus thumbnail and ids for installed mods, stored as JSON in the app's mods folder beside the mods.
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "mod-library-meta.json";

// One installed mod's extra Nexus fields.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryModMeta {
    pub name: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nexus_mod_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nexus_file_id: Option<u32>,
    /// The player chose not to give this server mod a Nexus link, so it never syncs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_link: bool,
}

// File path: GC_DATA_DIR/mod-library-meta.json, else inside the app's mods folder (an older copy in app-local
// data is moved there once).
fn meta_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("GC_DATA_DIR").filter(|value| !value.is_empty()) {
        let dir = PathBuf::from(dir);
        fs::create_dir_all(&dir).map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
        return Ok(dir.join(FILE_NAME));
    }
    let path = super::library::resolve_mods_dir()?.join(FILE_NAME);
    if !path.exists() {
        if let Ok(old) = app.path().resolve(FILE_NAME, BaseDirectory::AppLocalData) {
            if old.is_file() {
                let _ = fs::rename(&old, &path);
            }
        }
    }
    Ok(path)
}

// Reads meta rows; a missing file is an empty list.
pub fn load_from(path: &Path) -> Result<Vec<LibraryModMeta>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|error| format!("Library meta file is not valid JSON: {error}"))?;
    let Some(items) = parsed.as_array() else {
        return Err("Library meta file must be a JSON array.".to_string());
    };
    Ok(items
        .iter()
        .filter_map(|item| serde_json::from_value(item.clone()).ok())
        .filter(is_usable)
        .collect())
}

// Writes the meta list as pretty JSON.
pub fn save_to(path: &Path, rows: &[LibraryModMeta]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let body = serde_json::to_string_pretty(rows).map_err(|error| format!("Could not encode library meta: {error}"))?;
    super::nexus_download::write_replacing(path, body.as_ref()).map_err(|error| format!("Could not write {}: {error}", path.display()))
}

// True when a row has a name and a version.
fn is_usable(row: &LibraryModMeta) -> bool {
    !row.name.trim().is_empty() && !row.version.trim().is_empty()
}

// Tauri command: loads saved library meta (empty when none exist yet).
#[tauri::command]
pub fn library_meta_load(app: AppHandle) -> Result<Vec<LibraryModMeta>, String> {
    load_from(&meta_path(&app)?)
}

// Tauri command: replaces the saved library meta list.
#[tauri::command]
pub fn library_meta_save(app: AppHandle, rows: Vec<LibraryModMeta>) -> Result<(), String> {
    save_to(&meta_path(&app)?, &rows.into_iter().filter(is_usable).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Round-trips a row and drops nameless junk.
    #[test]
    fn load_and_save_round_trip() {
        let dir = std::env::temp_dir().join(format!("gc-libmeta-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        assert!(load_from(&path).unwrap().is_empty());
        let good = LibraryModMeta {
            name: "Heroes".into(),
            version: "1.2".into(),
            picture_url: Some("https://staticdelivery.nexusmods.com/x.jpg".into()),
            nexus_mod_id: Some(9),
            nexus_file_id: Some(90),
            no_link: false,
        };
        save_to(
            &path,
            &[
                good.clone(),
                LibraryModMeta {
                    name: "".into(),
                    version: "1".into(),
                    picture_url: None,
                    nexus_mod_id: None,
                    nexus_file_id: None,
                    no_link: true,
                },
            ],
        )
        .unwrap();
        assert_eq!(load_from(&path).unwrap(), vec![good]);
        let _ = fs::remove_dir_all(&dir);
    }
}
