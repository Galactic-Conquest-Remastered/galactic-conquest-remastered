//! A campaign's saves: copies of its game the host keeps, one file each in `<campaign>/saves/`, beside the live
//! `state.json` that is saved on every change. Seats and chat are not part of a save.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::Context as _;
use gc_domain::{Campaign, Millis};
use gc_protocol::SaveSummary;
use serde::{Deserialize, Serialize};
use tracing::{error, warn};

use crate::ids::{is_campaign_id, new_campaign_id};
use crate::inbox::Denied;
use crate::store::{CampaignDir, read_json, saved_campaigns, write_json};

/// Version stamped on every save file; a file with another version is left alone.
pub const SAVE_VERSION: u32 = 1;
/// Longest save name, in characters.
pub const MAX_NAME_CHARS: usize = 64;
/// Most saves one campaign keeps.
pub const MAX_SAVES: usize = 200;

/// One save file.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFile {
    /// Format version.
    pub schema_version: u32,
    /// The player's name for it.
    pub name: String,
    /// The campaign turn it holds.
    pub turn: u32,
    /// When it was written.
    pub saved_at: Millis,
    /// The game.
    pub campaign: Campaign,
}

/// A save file read only as far as a list needs it, so a long list does not load every game.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveHead {
    schema_version: u32,
    name: String,
    turn: u32,
    saved_at: Millis,
}

/// The saves of one campaign.
#[derive(Debug, Clone)]
pub struct SaveSlots(PathBuf);

impl SaveSlots {
    /// The saves kept in `campaign`'s folder.
    #[must_use]
    pub fn new(campaign: &CampaignDir) -> Self {
        Self(campaign.path().join("saves"))
    }

    /// Every readable save, newest first. A campaign from before saves has none.
    #[must_use]
    pub fn list(&self) -> Vec<SaveSummary> {
        let Ok(entries) = fs::read_dir(&self.0) else { return Vec::new() };
        let mut saves: Vec<SaveSummary> = entries.filter_map(Result::ok).filter_map(|entry| summary(&entry.path())).collect();
        saves.sort_by(|a, b| b.saved_at.cmp(&a.saved_at).then_with(|| a.id.cmp(&b.id)));
        saves
    }

    /// Reads one save.
    ///
    /// # Errors
    /// Returns [`Denied::SaveMissing`] for an unknown id or a file that cannot be read.
    pub fn read(&self, id: &str) -> Result<SaveFile, Denied> {
        match read_json::<SaveFile>(&self.path(id)?) {
            Ok(Some(save)) if save.schema_version == SAVE_VERSION => Ok(save),
            Ok(_) => Err(Denied::SaveMissing),
            Err(err) => {
                warn!(save = %id, error = %format_args!("{err:#}"), "saves.read.failed");
                Err(Denied::SaveMissing)
            }
        }
    }

    /// Writes a new save of `campaign`.
    ///
    /// # Errors
    /// Returns [`Denied`] for a bad name, a full campaign, or a failed write.
    pub fn create(&self, name: &str, campaign: &Campaign, now: Millis) -> Result<(), Denied> {
        if self.list().len() >= MAX_SAVES {
            return Err(Denied::TooManySaves);
        }
        self.write(&new_campaign_id(), name, campaign, now)
    }

    /// Replaces an existing save with `campaign`.
    ///
    /// # Errors
    /// Returns [`Denied`] for an unknown save, a bad name, or a failed write.
    pub fn overwrite(&self, id: &str, name: &str, campaign: &Campaign, now: Millis) -> Result<(), Denied> {
        if !self.path(id)?.is_file() {
            return Err(Denied::SaveMissing);
        }
        self.write(id, name, campaign, now)
    }

    /// Renames a save, leaving its game, turn and time alone.
    ///
    /// # Errors
    /// Returns [`Denied`] for an unknown save, a bad name, or a failed write.
    pub fn rename(&self, id: &str, name: &str) -> Result<(), Denied> {
        let name = checked_name(name)?;
        let save = self.read(id)?;
        self.store(id, &SaveFile { name, ..save })
    }

    /// Deletes a save.
    ///
    /// # Errors
    /// Returns [`Denied`] for an unknown save or a failed delete.
    pub fn delete(&self, id: &str) -> Result<(), Denied> {
        match fs::remove_file(self.path(id)?) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(Denied::SaveMissing),
            Err(err) => {
                error!(save = %id, error = %err, "saves.delete.failed");
                Err(Denied::SaveFailed)
            }
        }
    }

    /// Writes `campaign` as save `id`.
    fn write(&self, id: &str, name: &str, campaign: &Campaign, now: Millis) -> Result<(), Denied> {
        let name = checked_name(name)?;
        let turn = campaign.turn().number;
        let save = SaveFile { schema_version: SAVE_VERSION, name, turn, saved_at: now, campaign: campaign.clone() };
        self.store(id, &save)
    }

    fn store(&self, id: &str, save: &SaveFile) -> Result<(), Denied> {
        write_json(&self.path(id)?, save).map_err(|err| {
            error!(save = %id, error = %format_args!("{err:#}"), "saves.write.failed");
            Denied::SaveFailed
        })
    }

    /// The file of save `id`. An id that could name anything else is unknown.
    fn path(&self, id: &str) -> Result<PathBuf, Denied> {
        if is_campaign_id(id) { Ok(self.0.join(format!("{id}.json"))) } else { Err(Denied::SaveMissing) }
    }
}

/// The list row of the save file at `path`; `None` for anything else in the folder.
fn summary(path: &Path) -> Option<SaveSummary> {
    let id = path.file_name()?.to_str()?.strip_suffix(".json")?.to_owned();
    if !is_campaign_id(&id) {
        return None;
    }
    match read_json::<SaveHead>(path) {
        Ok(Some(head)) if head.schema_version == SAVE_VERSION => {
            Some(SaveSummary { id, name: head.name, turn: head.turn, saved_at: head.saved_at.get() })
        }
        Ok(_) => None,
        Err(err) => {
            warn!(save = %id, error = %format_args!("{err:#}"), "saves.read.failed");
            None
        }
    }
}

/// `name` trimmed, when it has 1 to [`MAX_NAME_CHARS`] characters and no control characters.
fn checked_name(name: &str) -> Result<String, Denied> {
    let name = name.trim();
    let fits = (1..=MAX_NAME_CHARS).contains(&name.chars().count()) && !name.chars().any(char::is_control);
    if fits { Ok(name.to_owned()) } else { Err(Denied::BadSaveName) }
}

/// Takes the campaign in `data_dir` that owns save `id` back to it, before the server serves it: how a campaign
/// with other players loads a save.
///
/// # Errors
/// Fails when no campaign there has the save, or it cannot be read or written back.
pub fn load_before_serving(data_dir: &Path, id: &str, now: Millis) -> anyhow::Result<()> {
    for campaign_id in saved_campaigns(data_dir)? {
        let dir = CampaignDir::new(data_dir, &campaign_id);
        let slots = SaveSlots::new(&dir);
        if !slots.path(id).is_ok_and(|path| path.is_file()) {
            continue;
        }
        let saved = slots.read(id).context("The save could not be read")?;
        let mut live = dir.load()?.context("The campaign vanished while loading")?;
        live.campaign.restore(saved.campaign, &saved.name, now);
        live.version += 1;
        return write_json(&dir.state(), &live);
    }
    anyhow::bail!("That save is not in this campaign any more")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_trimmed_and_bounded() {
        assert_eq!(checked_name("  Before Hoth ").as_deref(), Ok("Before Hoth"));
        assert_eq!(checked_name(&"é".repeat(MAX_NAME_CHARS)).map(|name| name.chars().count()), Ok(MAX_NAME_CHARS));
        for bad in ["", "   ", "a\nb", &"x".repeat(MAX_NAME_CHARS + 1)] {
            assert_eq!(checked_name(bad), Err(Denied::BadSaveName), "{bad:?}");
        }
    }

    #[test]
    fn an_id_cannot_leave_the_saves_folder() {
        let slots = SaveSlots(PathBuf::from("saves"));
        for bad in ["", "..", "a/b", "a\\b", "../state", "abc.json"] {
            assert_eq!(slots.path(bad), Err(Denied::SaveMissing), "{bad}");
        }
        assert!(slots.path("Km_hmi6j").is_ok());
    }

    #[test]
    fn a_campaign_from_before_saves_lists_none_and_other_files_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let slots = SaveSlots::new(&CampaignDir::new(dir.path(), "abcd"));
        assert_eq!(slots.list(), []);
        fs::create_dir_all(&slots.0).unwrap();
        fs::write(slots.0.join("broken.json"), "{").unwrap();
        fs::write(slots.0.join("notes.txt"), "hello").unwrap();
        fs::write(slots.0.join("future.json"), r#"{"schemaVersion":99,"name":"x","turn":1,"savedAt":1}"#).unwrap();
        assert_eq!(slots.list(), []);
        assert_eq!(slots.read("broken").unwrap_err(), Denied::SaveMissing);
        assert_eq!(slots.delete("absent1"), Err(Denied::SaveMissing));
    }
}
