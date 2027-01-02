// The save list screen's view of one hosted campaign on disk: its autosave and saves, renaming and deleting them.
// The master server writes these files (server/gc-server/src/saves.rs); this only runs while it is stopped.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use crate::fs_atomic::write_replacing;
use crate::saves::{is_campaign_id, save_folder_in, saves_root};

/// Version of the save files this app understands.
const SAVE_VERSION: u32 = 1;
/// Longest campaign or save name, in characters.
const MAX_NAME_CHARS: usize = 64;

/// One save as the list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRow {
    id: String,
    name: String,
    turn: u64,
    saved_at: u64,
}

/// The live game, which the server saves on every change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Autosave {
    turn: u64,
    saved_at: u64,
}

/// Everything saved for one campaign, saves newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CampaignSaves {
    autosave: Autosave,
    saves: Vec<SaveRow>,
}

/// The parts of a save file the list needs; the game in it is skipped.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveHead {
    schema_version: u32,
    name: String,
    turn: u64,
    saved_at: u64,
}

/// The autosave and saves of campaign `match_id`; None when the campaign is not on this PC.
#[tauri::command(async)]
pub fn local_campaign_saves(app: AppHandle, match_id: String) -> Result<Option<CampaignSaves>, String> {
    campaign_dir(&saves_root(&app)?, &match_id)?.map(|dir| read_saves(&dir)).transpose()
}

/// Renames one save.
#[tauri::command(async)]
pub fn local_save_rename(app: AppHandle, match_id: String, save_id: String, name: String) -> Result<(), String> {
    refuse_while_serving()?;
    rename_save(&existing_dir(&saves_root(&app)?, &match_id)?, &save_id, &name)
}

/// Deletes one save.
#[tauri::command(async)]
pub fn local_save_delete(app: AppHandle, match_id: String, save_id: String) -> Result<(), String> {
    refuse_while_serving()?;
    delete_save(&existing_dir(&saves_root(&app)?, &match_id)?, &save_id)
}

/// Renames the campaign itself, in its autosave.
#[tauri::command(async)]
pub fn local_campaign_rename(app: AppHandle, match_id: String, name: String) -> Result<(), String> {
    refuse_while_serving()?;
    rename_campaign(&existing_dir(&saves_root(&app)?, &match_id)?, &name)
}

/// Erases the campaign, its saves and its chat from this PC. Nothing to do when it is already gone.
#[tauri::command(async)]
pub fn local_campaign_delete(app: AppHandle, match_id: String) -> Result<(), String> {
    refuse_while_serving()?;
    delete_campaign(&saves_root(&app)?, &match_id)
}

/// A running master holds the campaign in memory and would write over any change made here.
fn refuse_while_serving() -> Result<(), String> {
    if crate::master_server::status().running {
        Err("Leave the running campaign first.".to_string())
    } else {
        Ok(())
    }
}

/// `<root>/<folder>/campaigns/<match_id>`, if a folder under `root` holds that campaign.
fn campaign_dir(root: &Path, match_id: &str) -> Result<Option<PathBuf>, String> {
    if !is_campaign_id(match_id) {
        return Err("That campaign id is not valid.".to_string());
    }
    Ok(save_folder_in(root, match_id).map(|folder| root.join(folder).join("campaigns").join(match_id)))
}

/// Like [`campaign_dir`], for a change that needs the campaign to be there.
fn existing_dir(root: &Path, match_id: &str) -> Result<PathBuf, String> {
    campaign_dir(root, match_id)?.ok_or_else(|| "This campaign's save is no longer on this PC.".to_string())
}

/// Reads the autosave's turn and time, and every readable save.
fn read_saves(dir: &Path) -> Result<CampaignSaves, String> {
    let state = dir.join("state.json");
    let game = read_value(&state).ok_or("The campaign's save could not be read.")?;
    let turn = game.pointer("/campaign/turn/number").and_then(Value::as_u64).ok_or("The campaign's save could not be read.")?;
    let saved_at = fs::metadata(&state)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX));
    let mut saves: Vec<SaveRow> = fs::read_dir(dir.join("saves"))
        .map(|entries| entries.filter_map(Result::ok).filter_map(|entry| save_row(&entry.path())).collect())
        .unwrap_or_default();
    saves.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
    Ok(CampaignSaves { autosave: Autosave { turn, saved_at }, saves })
}

/// The list row of the save file at `path`; None for anything else in the folder.
fn save_row(path: &Path) -> Option<SaveRow> {
    let id = path.file_name()?.to_str()?.strip_suffix(".json")?.to_owned();
    if !is_campaign_id(&id) {
        return None;
    }
    let head: SaveHead = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (head.schema_version == SAVE_VERSION).then_some(SaveRow { id, name: head.name, turn: head.turn, saved_at: head.saved_at })
}

/// The file of save `save_id`, when it exists.
fn save_file(dir: &Path, save_id: &str) -> Result<PathBuf, String> {
    let file = dir.join("saves").join(format!("{save_id}.json"));
    if is_campaign_id(save_id) && file.is_file() {
        Ok(file)
    } else {
        Err("That save is no longer there.".to_string())
    }
}

/// Changes a save's name, leaving its game, turn and time alone.
fn rename_save(dir: &Path, save_id: &str, name: &str) -> Result<(), String> {
    let name = checked_name(name)?;
    let file = save_file(dir, save_id)?;
    let mut save = read_value(&file).filter(|save| save.get("schemaVersion").and_then(Value::as_u64) == Some(u64::from(SAVE_VERSION))).ok_or("That save could not be read.")?;
    save["name"] = Value::String(name);
    write_value(&file, &save)
}

/// Removes a save file.
fn delete_save(dir: &Path, save_id: &str) -> Result<(), String> {
    fs::remove_file(save_file(dir, save_id)?).map_err(|error| format!("Could not delete the save: {error}"))
}

/// Writes the new campaign name into the autosave, keeping the autosave's date.
fn rename_campaign(dir: &Path, name: &str) -> Result<(), String> {
    let name = checked_name(name)?;
    let file = dir.join("state.json");
    let mut game = read_value(&file).ok_or("The campaign's save could not be read.")?;
    let slot = game.pointer_mut("/campaign/meta/settings/name").ok_or("The campaign's save could not be read.")?;
    *slot = Value::String(name);
    let written = fs::metadata(&file).and_then(|meta| meta.modified()).ok();
    write_value(&file, &game)?;
    // The name is what changed, not the game, so the autosave keeps the time it was played.
    if let Some(time) = written {
        if let Err(error) = fs::File::options().write(true).open(&file).and_then(|handle| handle.set_modified(time)) {
            crate::app_log::error("saves", &format!("Could not keep the autosave's date: {error}"));
        }
    }
    Ok(())
}

/// Removes the campaign's folder, and the data folder holding it once no campaign is left there.
fn delete_campaign(root: &Path, match_id: &str) -> Result<(), String> {
    let Some(dir) = campaign_dir(root, match_id)? else { return Ok(()) };
    let failed = |error: std::io::Error| format!("Could not delete the campaign: {error}");
    fs::remove_dir_all(&dir).map_err(failed)?;
    let Some(campaigns) = dir.parent() else { return Ok(()) };
    if fs::read_dir(campaigns).map(|mut left| left.next().is_none()).unwrap_or(false) {
        if let Some(data) = campaigns.parent() {
            fs::remove_dir_all(data).map_err(failed)?;
        }
    }
    Ok(())
}

/// `name` trimmed, when it has 1 to [`MAX_NAME_CHARS`] characters and no control characters.
fn checked_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    let fits = (1..=MAX_NAME_CHARS).contains(&name.chars().count()) && !name.chars().any(char::is_control);
    if fits {
        Ok(name.to_owned())
    } else {
        Err(format!("A name needs 1 to {MAX_NAME_CHARS} characters."))
    }
}

/// A JSON file's contents, or None when it cannot be read or parsed.
fn read_value(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Replaces a JSON file in one step, laid out as the server writes it.
fn write_value(path: &Path, value: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(|error| format!("Could not write the save: {error}"))?;
    bytes.push(b'\n');
    write_replacing(path, &bytes).map_err(|error| format!("Could not write the save: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    /// A throwaway saves root that removes itself.
    struct Root(PathBuf);

    impl Root {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!("gc-campaign-saves-{label}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Root {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Writes a started campaign as app 0.1.1 laid it out, with no saves folder.
    fn campaign(root: &Path, folder: &str, id: &str) -> PathBuf {
        let dir = root.join(folder).join("campaigns").join(id);
        fs::create_dir_all(&dir).unwrap();
        let state = r#"{"schemaVersion":1,"version":7,"campaign":{"meta":{"settings":{"name":"Hoth","maxPlayers":2}},"turn":{"number":4}},"seats":{}}"#;
        fs::write(dir.join("state.json"), state).unwrap();
        dir
    }

    /// Writes one save file as the server does.
    fn save(dir: &Path, id: &str, name: &str, turn: u64, saved_at: u64) {
        fs::create_dir_all(dir.join("saves")).unwrap();
        let text = format!(r#"{{"schemaVersion":1,"name":"{name}","turn":{turn},"savedAt":{saved_at},"campaign":{{"turn":{{"number":{turn}}}}}}}"#);
        fs::write(dir.join("saves").join(format!("{id}.json")), text).unwrap();
    }

    #[test]
    fn a_campaign_from_before_saves_lists_only_its_autosave() {
        let root = Root::new("old");
        let dir = campaign(&root.0, "abc", "Camp1234");
        let listed = read_saves(&dir).unwrap();
        assert_eq!(listed.autosave.turn, 4);
        assert!(listed.autosave.saved_at > 0);
        assert!(listed.saves.is_empty());
    }

    #[test]
    fn saves_are_listed_newest_first_and_other_files_are_skipped() {
        let root = Root::new("list");
        let dir = campaign(&root.0, "abc", "Camp1234");
        save(&dir, "older", "First", 2, 1_000);
        save(&dir, "newer", "Second", 3, 2_000);
        fs::write(dir.join("saves").join("broken.json"), "{").unwrap();
        fs::write(dir.join("saves").join("future.json"), r#"{"schemaVersion":9,"name":"x","turn":1,"savedAt":1}"#).unwrap();
        let rows = read_saves(&dir).unwrap().saves;
        assert_eq!(rows.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(), ["newer", "older"]);
        assert_eq!(rows[0], SaveRow { id: "newer".into(), name: "Second".into(), turn: 3, saved_at: 2_000 });
    }

    #[test]
    fn renaming_a_save_keeps_its_game_turn_and_time() {
        let root = Root::new("rename-save");
        let dir = campaign(&root.0, "abc", "Camp1234");
        save(&dir, "one", "First", 2, 1_000);
        rename_save(&dir, "one", "  Before Endor ").unwrap();
        let written = read_value(&dir.join("saves/one.json")).unwrap();
        assert_eq!(written["name"], "Before Endor");
        assert_eq!((written["turn"].as_u64(), written["savedAt"].as_u64()), (Some(2), Some(1_000)));
        assert_eq!(written["campaign"]["turn"]["number"], 2);
        assert!(rename_save(&dir, "one", "  ").is_err());
        assert!(rename_save(&dir, "absent", "x").is_err());
    }

    #[test]
    fn deleting_a_save_leaves_the_campaign() {
        let root = Root::new("delete-save");
        let dir = campaign(&root.0, "abc", "Camp1234");
        save(&dir, "one", "First", 2, 1_000);
        delete_save(&dir, "one").unwrap();
        assert!(!dir.join("saves/one.json").exists() && dir.join("state.json").is_file());
        assert!(delete_save(&dir, "one").is_err());
        assert!(delete_save(&dir, "../state").is_err() && dir.join("state.json").is_file());
    }

    #[test]
    fn renaming_a_campaign_changes_only_its_name_and_keeps_the_autosave_date() {
        let root = Root::new("rename-campaign");
        let dir = campaign(&root.0, "abc", "Camp1234");
        let played = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::File::options().write(true).open(dir.join("state.json")).unwrap().set_modified(played).unwrap();
        rename_campaign(&dir, "Echo Base").unwrap();
        let written = read_value(&dir.join("state.json")).unwrap();
        assert_eq!(written["campaign"]["meta"]["settings"], serde_json::json!({ "name": "Echo Base", "maxPlayers": 2 }));
        assert_eq!((written["version"].as_u64(), written["schemaVersion"].as_u64()), (Some(7), Some(1)));
        assert_eq!(read_saves(&dir).unwrap().autosave.saved_at, 1_700_000_000_000);
        assert!(rename_campaign(&dir, &"x".repeat(65)).is_err());
    }

    #[test]
    fn deleting_a_campaign_removes_its_folder_and_no_other() {
        let root = Root::new("delete-campaign");
        let dir = campaign(&root.0, "abc", "Camp1234");
        save(&dir, "one", "First", 2, 1_000);
        campaign(&root.0, "def", "Other123");
        delete_campaign(&root.0, "Camp1234").unwrap();
        assert!(!root.0.join("abc").exists());
        assert!(root.0.join("def/campaigns/Other123/state.json").is_file());
        delete_campaign(&root.0, "Camp1234").unwrap();
        assert!(delete_campaign(&root.0, "..").is_err());
    }

    #[test]
    fn a_data_folder_shared_with_another_campaign_is_kept() {
        let root = Root::new("shared");
        campaign(&root.0, "abc", "Camp1234");
        campaign(&root.0, "abc", "Other123");
        delete_campaign(&root.0, "Camp1234").unwrap();
        assert!(!root.0.join("abc/campaigns/Camp1234").exists());
        assert!(root.0.join("abc/campaigns/Other123/state.json").is_file());
    }
}
