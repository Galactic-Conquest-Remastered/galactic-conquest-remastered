// Local master data folders: finds the one holding a hosted campaign's save, and deletes the ones never started.
use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// Longest campaign id the server hands out.
const MAX_CAMPAIGN_ID: usize = 64;

/// The data folder (`<app data>/master-data/data/campaigns/<folder>`) whose save is campaign `match_id`, if any.
#[tauri::command]
pub fn local_save_folder(app: AppHandle, match_id: String) -> Result<Option<String>, String> {
    if !is_campaign_id(&match_id) {
        return Err("That campaign id is not valid.".to_string());
    }
    Ok(save_folder_in(&saves_root(&app)?, &match_id))
}

/// Deletes every data folder whose campaigns never left the lobby, and returns their match ids. A campaign is only
/// real once it starts. Does nothing while a local master runs, since its folder is in use.
#[tauri::command]
pub fn local_saves_sweep(app: AppHandle) -> Result<Vec<String>, String> {
    if crate::master_server::status().running {
        return Ok(Vec::new());
    }
    Ok(sweep_unstarted(&saves_root(&app)?))
}

/// `<app data>/master-data/data/campaigns`, where each hosted campaign has its own data folder.
pub(crate) fn saves_root(app: &AppHandle) -> Result<PathBuf, String> {
    let local = app.path().app_local_data_dir().map_err(|error| format!("Could not find the app data folder: {error}"))?;
    Ok(local.join(crate::master_server::MASTER_DATA_FOLDER).join("data").join("campaigns"))
}

/// Removes each data folder under `root` that holds only never-started campaigns; returns the removed match ids.
fn sweep_unstarted(root: &Path) -> Vec<String> {
    let Ok(folders) = fs::read_dir(root) else { return Vec::new() };
    let mut removed = Vec::new();
    for folder in folders.filter_map(Result::ok) {
        let Some(ids) = unstarted_ids(&folder.path()) else { continue };
        match fs::remove_dir_all(folder.path()) {
            Ok(()) => removed.extend(ids),
            Err(error) => crate::app_log::error("saves", &format!("Could not delete an unstarted campaign: {error}")),
        }
    }
    removed
}

/// The match ids saved in one data folder when it has some and every one is still in the lobby; None when any is
/// started or anything cannot be read, so an unclear folder is always kept.
fn unstarted_ids(folder: &Path) -> Option<Vec<String>> {
    let mut ids = Vec::new();
    for entry in fs::read_dir(folder.join("campaigns")).ok()? {
        let entry = entry.ok()?;
        let id = entry.file_name().into_string().ok()?;
        let text = fs::read_to_string(entry.path().join("state.json")).ok()?;
        let save: serde_json::Value = serde_json::from_str(&text).ok()?;
        if save.pointer("/campaign/turn/phase/phase")?.as_str()? != "lobby" {
            return None;
        }
        ids.push(id);
    }
    (!ids.is_empty()).then_some(ids)
}

/// The folder under `root` holding `campaigns/<match_id>/state.json`.
pub(crate) fn save_folder_in(root: &Path, match_id: &str) -> Option<String> {
    fs::read_dir(root)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| entry.path().join("campaigns").join(match_id).join("state.json").is_file())
        .find_map(|entry| entry.file_name().into_string().ok().filter(|name| is_campaign_id(name)))
}

/// True for ids made of letters, digits, `-` and `_` (the server's campaign ids and the app's folder ids), so an id
/// can never climb out of the data folder.
pub(crate) fn is_campaign_id(id: &str) -> bool {
    (1..=MAX_CAMPAIGN_ID).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_holding_the_save_is_found() {
        let root = std::env::temp_dir().join(format!("gc-saves-test-{}", std::process::id()));
        let save = root.join("abc123").join("campaigns").join("Km_hmi6j").join("state.json");
        fs::create_dir_all(save.parent().unwrap()).unwrap();
        fs::write(&save, "{}").unwrap();
        fs::create_dir_all(root.join("other").join("campaigns").join("Other")).unwrap();
        let found = save_folder_in(&root, "Km_hmi6j");
        let missing = save_folder_in(&root, "Missing");
        let absent = save_folder_in(&root.join("absent"), "Km_hmi6j");
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(found.as_deref(), Some("abc123"));
        assert_eq!(missing, None);
        assert_eq!(absent, None);
    }

    /// Writes `<root>/<folder>/campaigns/<id>/state.json` with the given phase, or unreadable text for `None`.
    fn save(root: &Path, folder: &str, id: &str, phase: Option<&str>) {
        let file = root.join(folder).join("campaigns").join(id).join("state.json");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let text = phase.map_or_else(|| "not json".to_owned(), |phase| format!(r#"{{"campaign":{{"turn":{{"phase":{{"phase":"{phase}"}}}}}}}}"#));
        fs::write(file, text).unwrap();
    }

    #[test]
    fn only_folders_of_never_started_campaigns_are_deleted() {
        let root = std::env::temp_dir().join(format!("gc-saves-sweep-{}", std::process::id()));
        save(&root, "lobby", "Lobby1", Some("lobby"));
        save(&root, "played", "Played1", Some("planning"));
        save(&root, "unreadable", "Bad1", None);
        fs::create_dir_all(root.join("empty").join("campaigns")).unwrap();
        let removed = sweep_unstarted(&root);
        let kept: Vec<bool> = ["lobby", "played", "unreadable", "empty"].iter().map(|name| root.join(name).exists()).collect();
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(removed, vec!["Lobby1".to_owned()]);
        assert_eq!(kept, vec![false, true, true, true]);
    }

    #[test]
    fn ids_that_could_leave_the_folder_are_refused() {
        for bad in ["", "..", "a/b", "a\\b", "a.b", &"x".repeat(65)] {
            assert!(!is_campaign_id(bad), "{bad}");
        }
        assert!(is_campaign_id("eB1hWWUBCzbD53cy"));
    }
}
