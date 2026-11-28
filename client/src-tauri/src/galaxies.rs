// Persists user-imported galaxy JSON definitions in app-local data for host selection and master server startup.
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

// Returns the directory holding user-imported .galaxy.json files.
pub fn user_galaxies_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(base) = std::env::var("GC_DATA_DIR") {
        let trimmed = base.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed).join("galaxies"));
        }
    }
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Could not resolve galaxies folder: {error}"))?;
    Ok(dir.join("galaxies"))
}

// Validates a galaxy slug so imported filenames never escape the directory.
fn valid_galaxy_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

// Tauri command: reads raw JSON strings for all user-imported galaxies.
#[tauri::command]
pub fn user_galaxies_list(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = user_galaxies_dir(&app)?;
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&dir)
        .map_err(|error| format!("Could not read galaxies folder: {error}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            out.push(raw);
        }
    }
    Ok(out)
}

// Tauri command: writes one validated galaxy definition as <id>.galaxy.json.
#[tauri::command]
pub fn user_galaxies_save(app: AppHandle, id: String, json: String) -> Result<(), String> {
    if !valid_galaxy_id(&id) {
        return Err("Galaxy id must be a lowercase kebab-case slug.".to_string());
    }
    let dir = user_galaxies_dir(&app)?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Could not create galaxies folder: {error}"))?;
    let target = dir.join(format!("{id}.galaxy.json"));
    crate::mods::nexus_download::write_replacing(&target, json.as_ref())
        .map_err(|error| format!("Could not save galaxy file: {error}"))
}

// Tauri command: removes a user-saved galaxy file by slug id.
#[tauri::command]
pub fn user_galaxies_delete(app: AppHandle, id: String) -> Result<(), String> {
    if !valid_galaxy_id(&id) {
        return Err("Galaxy id must be a lowercase kebab-case slug.".to_string());
    }
    let dir = user_galaxies_dir(&app)?;
    let target = dir.join(format!("{id}.galaxy.json"));
    if target.exists() {
        fs::remove_file(&target)
            .map_err(|error| format!("Could not delete galaxy file: {error}"))?;
    }
    Ok(())
}
