// Saved mod catalogs as JSON in app-local data (name+version lists; the files live in the mods folder).
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri::path::BaseDirectory;

const FILE_NAME: &str = "mod-catalogs.json";

// One catalog as the webview stores it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCatalog {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub mods: Vec<serde_json::Value>,
    #[serde(default)]
    pub updated_at: i64,
}

// File path: GC_DATA_DIR/mod-catalogs.json, else app-local data.
fn catalogs_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("GC_DATA_DIR").filter(|value| !value.is_empty()) {
        let dir = PathBuf::from(dir);
        fs::create_dir_all(&dir).map_err(|error| format!("Could not create {}: {error}", dir.display()))?;
        return Ok(dir.join(FILE_NAME));
    }
    let path = app
        .path()
        .resolve(FILE_NAME, BaseDirectory::AppLocalData)
        .map_err(|error| format!("Could not resolve catalog file: {error}"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    Ok(path)
}

// Reads catalogs from a JSON file; missing file is an empty list.
pub fn load_from(path: &Path) -> Result<Vec<ModCatalog>, String> {
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(path).map_err(|error| format!("Could not read {}: {error}", path.display()))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|error| format!("Catalog file is not valid JSON: {error}"))?;
    let Some(items) = parsed.as_array() else {
        return Err("Catalog file must be a JSON array.".to_string());
    };
    Ok(items.iter().filter_map(|item| serde_json::from_value(item.clone()).ok()).filter(is_usable).collect())
}

// Writes the catalog list as pretty JSON.
pub fn save_to(path: &Path, catalogs: &[ModCatalog]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    let body = serde_json::to_string_pretty(catalogs).map_err(|error| format!("Could not encode catalogs: {error}"))?;
    super::nexus_download::write_replacing(path, body.as_ref()).map_err(|error| format!("Could not write {}: {error}", path.display()))
}

// True when a catalog has an id and a name.
fn is_usable(catalog: &ModCatalog) -> bool {
    !catalog.id.trim().is_empty() && !catalog.name.trim().is_empty()
}

// Tauri command: loads saved catalogs (empty when none exist yet).
#[tauri::command]
pub fn catalogs_load(app: AppHandle) -> Result<Vec<ModCatalog>, String> {
    load_from(&catalogs_path(&app)?)
}

// Tauri command: replaces the saved catalog list.
#[tauri::command]
pub fn catalogs_save(app: AppHandle, catalogs: Vec<ModCatalog>) -> Result<(), String> {
    save_to(&catalogs_path(&app)?, &catalogs.into_iter().filter(is_usable).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Round-trips a catalog and drops nameless junk.
    #[test]
    fn load_and_save_round_trip() {
        let dir = std::env::temp_dir().join(format!("gc-cats-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(FILE_NAME);
        assert!(load_from(&path).unwrap().is_empty());
        let good = ModCatalog {
            id: "a".into(),
            name: "Pack".into(),
            mods: vec![serde_json::json!({"name": "Heroes", "version": "1"})],
            updated_at: 7,
        };
        save_to(&path, &[good.clone(), ModCatalog { id: "".into(), name: "x".into(), mods: vec![], updated_at: 0 }]).unwrap();
        let loaded = load_from(&path).unwrap();
        assert_eq!(loaded, vec![good]);
        let _ = fs::remove_dir_all(&dir);
    }
}
