// One-time move of the mods this app downloaded out of Kyber's shared folder into the app's own mods folder.
use std::collections::HashMap;
use std::fs;
use std::path::Path;

use super::nexus_download::{read_index_file, DOWNLOAD_INDEX};

/// Written into the app's mods folder once the move ran, so it runs only once.
const MARKER: &str = ".moved-from-kyber";

/// What one move did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct MoveReport {
    /// Files moved into the app's folder.
    pub moved: usize,
    /// Files listed in Kyber's index that no longer exist there.
    pub missing: usize,
}

/// Moves every file listed in Kyber's download index (written by this app) into `ours`, merges that index into
/// ours, and drops the moved entries from Kyber's. Mods the Kyber launcher downloaded are not in the index and stay.
/// Returns `None` when the move already ran.
pub fn move_downloads_from_kyber(kyber: &Path, ours: &Path) -> Result<Option<MoveReport>, String> {
    if ours.join(MARKER).exists() {
        return Ok(None);
    }
    fs::create_dir_all(ours).map_err(|error| format!("Could not create {}: {error}", ours.display()))?;
    let theirs = read_index_file(&kyber.join(DOWNLOAD_INDEX));
    let mut index = read_index_file(&ours.join(DOWNLOAD_INDEX));
    let mut report = MoveReport::default();
    for (key, names) in &theirs {
        for name in names {
            if !is_plain_file_name(name) {
                continue;
            }
            let from = kyber.join(name);
            let to = ours.join(name);
            if !from.is_file() {
                report.missing += 1;
                continue;
            }
            if !to.exists() {
                move_file(&from, &to)?;
            } else {
                fs::remove_file(&from).map_err(|error| format!("Could not remove {}: {error}", from.display()))?;
            }
            report.moved += 1;
        }
        index.insert(key.clone(), names.clone());
    }
    write_index(&ours.join(DOWNLOAD_INDEX), &index)?;
    if kyber.join(DOWNLOAD_INDEX).is_file() {
        fs::remove_file(kyber.join(DOWNLOAD_INDEX)).map_err(|error| format!("Could not remove Kyber's download index: {error}"))?;
    }
    fs::write(ours.join(MARKER), b"").map_err(|error| format!("Could not write the move marker: {error}"))?;
    Ok(Some(report))
}

/// True for a bare file name: no folders, drive, root, or `..`, so it can only name a file inside the folder.
fn is_plain_file_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(std::path::Component::Normal(_)), None))
}

/// Renames a file, copying and deleting when the rename crosses drives.
fn move_file(from: &Path, to: &Path) -> Result<(), String> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to).map_err(|error| format!("Could not copy {}: {error}", from.display()))?;
    fs::remove_file(from).map_err(|error| format!("Could not remove {}: {error}", from.display()))
}

/// Writes a download index as pretty JSON.
fn write_index(path: &Path, index: &HashMap<String, Vec<String>>) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(index).map_err(|error| format!("Could not encode the download index: {error}"))?;
    super::nexus_download::write_replacing(path, &bytes).map_err(|error| format!("Could not write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh empty folder under the temp dir.
    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("gc-migrate-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn moves_indexed_downloads_once_and_leaves_kyber_launcher_mods() {
        let kyber = temp("kyber");
        let ours = temp("ours");
        fs::write(kyber.join("ioi.fbmod"), b"ioi").unwrap();
        fs::write(kyber.join("patch.fbmod"), b"patch").unwrap();
        fs::write(kyber.join("launcher-only.fbmod"), b"theirs").unwrap();
        fs::write(kyber.join(DOWNLOAD_INDEX), br#"{"3658:34662":["ioi.fbmod","patch.fbmod","gone.fbmod"]}"#).unwrap();

        let report = move_downloads_from_kyber(&kyber, &ours).unwrap();
        assert_eq!(report, Some(MoveReport { moved: 2, missing: 1 }));
        assert!(ours.join("ioi.fbmod").is_file() && ours.join("patch.fbmod").is_file());
        assert!(!kyber.join("ioi.fbmod").exists() && kyber.join("launcher-only.fbmod").is_file());
        assert!(!kyber.join(DOWNLOAD_INDEX).exists());
        assert_eq!(read_index_file(&ours.join(DOWNLOAD_INDEX)).get("3658:34662").map(Vec::len), Some(3));

        assert_eq!(move_downloads_from_kyber(&kyber, &ours).unwrap(), None, "runs only once");
        let _ = fs::remove_dir_all(&kyber);
        let _ = fs::remove_dir_all(&ours);
    }

    #[test]
    /// Index names that are absolute or climb out with `..` never move or delete files outside Kyber's folder.
    fn index_names_outside_the_kyber_folder_are_never_touched() {
        let kyber = temp("kyber-escape");
        let ours = temp("ours-escape");
        let outside = temp("outside-escape");
        let victim = outside.join("victim.fbmod");
        fs::write(&victim, b"keep me").unwrap();
        let absolute = victim.to_string_lossy().replace('\\', "\\\\");
        let index = format!(r#"{{"1:1":["{absolute}","..\\outside-escape-{}\\victim.fbmod"]}}"#, std::process::id());
        fs::write(kyber.join(DOWNLOAD_INDEX), index).unwrap();
        let _ = move_downloads_from_kyber(&kyber, &ours);
        assert!(victim.is_file(), "a file outside Kyber's folder was moved or deleted");
        assert!(fs::read_dir(&ours).unwrap().all(|entry| entry.unwrap().file_name() != "victim.fbmod"), "an outside file was pulled in");
        for dir in [kyber, ours, outside] {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
