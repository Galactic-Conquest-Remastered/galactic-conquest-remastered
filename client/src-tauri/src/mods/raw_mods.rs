// Resolves server & bundled EraLock mods against the library and writes the --raw-mods JSON for kyber_cli.
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::library::{resolve_bundled_mods_dir, resolve_mods_dir, scan, ModIdentity};

// JSON shape kyber_cli reads: {basePath, modPaths}.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RawMods {
    base_path: String,
    mod_paths: Vec<String>,
}

// Folder for the generated file: GC_DATA_DIR or %LOCALAPPDATA%\BattlefrontGC (temp as last resort).
fn data_dir() -> PathBuf {
    let var = |key: &str| std::env::var_os(key).filter(|value| !value.is_empty());
    if let Some(dir) = var("GC_DATA_DIR") {
        return PathBuf::from(dir);
    }
    let base = var("LOCALAPPDATA")
        .or_else(|| var("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("BattlefrontGC")
}

// Deletes raw-mods JSON files and staging dirs older than a day so per-launch artifacts do not pile up.
fn remove_stale(out_dir: &Path) {
    let Ok(read) = fs::read_dir(out_dir) else { return };
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        let old = item
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|time| time.elapsed().ok())
            .is_some_and(|age| age.as_secs() > 86_400);
        if !old {
            continue;
        }
        if name.starts_with("raw-mods-") && name.ends_with(".json") {
            let _ = fs::remove_file(item.path());
        } else if name.starts_with("raw-mods-stage-") && item.path().is_dir() {
            let _ = fs::remove_dir_all(item.path());
        }
    }
}

// Writes the raw-mods file for the requested mods (synced, picked cosmetics, bundled). None when the list is empty.
pub fn raw_mods_for(entries: &[ModIdentity]) -> Result<Option<String>, String> {
    let user_dir = resolve_mods_dir()?;
    let bundled_dir = resolve_bundled_mods_dir();
    write_raw_mods_with(entries, &user_dir, bundled_dir.as_deref(), &data_dir())
}

// Stages one resolved load path via hardlink, falling back to file copy across volumes.
fn link_or_copy(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    if fs::hard_link(src, dest).is_ok() {
        return Ok(());
    }
    fs::copy(src, dest)
        .map(|_| ())
        .map_err(|error| format!("Could not stage mod {}: {error}", src.display()))
}

// Same as write_raw_mods_with without an extra bundled directory (used by existing unit tests).
#[cfg(test)]
pub(crate) fn write_raw_mods(
    entries: &[ModIdentity],
    mods_dir: &Path,
    out_dir: &Path,
) -> Result<Option<String>, String> {
    write_raw_mods_with(entries, mods_dir, None, out_dir)
}

// Resolves requested mods across user + optional bundled mods dir, and writes {basePath, modPaths}.
pub(crate) fn write_raw_mods_with(
    entries: &[ModIdentity],
    user_mods_dir: &Path,
    bundled_mods_dir: Option<&Path>,
    out_dir: &Path,
) -> Result<Option<String>, String> {
    let user_lib = scan(user_mods_dir);
    let bundled_lib = bundled_mods_dir.map(scan).unwrap_or_default();

    let mut missing = Vec::new();
    let mut selected: Vec<(&Path, String)> = Vec::new();
    let mut seen_rel: HashSet<String> = HashSet::new();

    for wanted in entries {
        let matched = bundled_dir_match(bundled_mods_dir, &bundled_lib, wanted).or_else(|| {
            user_lib
                .iter()
                .find(|entry| entry.info.name == wanted.name && entry.info.version == wanted.version)
                .map(|entry| (user_mods_dir, entry))
        });

        match matched {
            Some((src_dir, entry)) => {
                for rel in &entry.load {
                    if seen_rel.insert(src_dir.join(rel).to_string_lossy().into_owned()) {
                        selected.push((src_dir, rel.clone()));
                    }
                }
            }
            None => missing.push(format!("{} ({})", wanted.name, wanted.version)),
        }
    }

    if !missing.is_empty() {
        return Err(format!("Missing mods: {}", missing.join(", ")));
    }

    if selected.is_empty() {
        return Ok(None);
    }

    fs::create_dir_all(out_dir)
        .map_err(|error| format!("Could not create {}: {error}", out_dir.display()))?;
    remove_stale(out_dir);

    let first_dir = selected[0].0;
    let same_dir = selected.iter().all(|(dir, _)| *dir == first_dir);
    let mut mod_paths: Vec<String> = Vec::with_capacity(selected.len());
    for (_, rel) in &selected {
        mod_paths.push(unique_name(&mod_paths, rel));
    }

    let base_path = if same_dir {
        first_dir.to_path_buf()
    } else {
        let stage_dir = out_dir.join(format!(
            "raw-mods-stage-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&stage_dir)
            .map_err(|error| format!("Could not create {}: {error}", stage_dir.display()))?;
        for ((src_dir, rel), staged) in selected.iter().zip(&mod_paths) {
            link_or_copy(&src_dir.join(rel), &stage_dir.join(staged))?;
        }
        stage_dir
    };

    let body = RawMods {
        base_path: base_path.to_string_lossy().into_owned(),
        mod_paths,
    };
    let file = out_dir.join(format!(
        "raw-mods-{}-{}.json",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let json = serde_json::to_string_pretty(&body).map_err(|error| error.to_string())?;
    fs::write(&file, json).map_err(|error| format!("Could not write {}: {error}", file.display()))?;
    Ok(Some(file.to_string_lossy().into_owned()))
}

// `rel`, or `rel` with " (2)", " (3)", ... before its extension when an earlier mod already uses that name.
fn unique_name(taken: &[String], rel: &str) -> String {
    if !taken.iter().any(|name| name.eq_ignore_ascii_case(rel)) {
        return rel.to_owned();
    }
    let path = Path::new(rel);
    let stem = path.file_stem().map_or_else(String::new, |stem| stem.to_string_lossy().into_owned());
    let extension = path.extension().map(|ext| format!(".{}", ext.to_string_lossy())).unwrap_or_default();
    let parent = path.parent().filter(|parent| !parent.as_os_str().is_empty());
    (2..)
        .map(|n| {
            let name = format!("{stem} ({n}){extension}");
            parent.map_or(name.clone(), |parent| parent.join(&name).to_string_lossy().into_owned())
        })
        .find(|candidate| !taken.iter().any(|name| name.eq_ignore_ascii_case(candidate)))
        .unwrap_or_else(|| rel.to_owned())
}

fn bundled_dir_match<'a>(
    bundled_mods_dir: Option<&'a Path>,
    bundled_lib: &'a [super::library::Entry],
    wanted: &ModIdentity,
) -> Option<(&'a Path, &'a super::library::Entry)> {
    let dir = bundled_mods_dir?;
    bundled_lib
        .iter()
        .find(|entry| entry.info.name == wanted.name && entry.info.version == wanted.version)
        .map(|entry| (dir, entry))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::fbmod::fixtures::fbmod_bytes;
    use crate::mods::library::test_support::temp_dir;

    fn id(name: &str, version: &str) -> ModIdentity {
        ModIdentity {
            name: name.into(),
            version: version.into(),
        }
    }

    #[test]
    fn empty_list_is_none() {
        let mods = temp_dir("raw-empty");
        let out = temp_dir("raw-empty-out");
        assert_eq!(write_raw_mods(&[], &mods, &out).unwrap(), None);
        let _ = fs::remove_dir_all(&mods);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn loads_only_requested_mods() {
        let mods = temp_dir("raw-local");
        let out = temp_dir("raw-local-out");
        fs::write(
            mods.join("a.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", ""),
        )
        .unwrap();
        fs::write(
            mods.join("skin.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Sith Rey", "1", ""),
        )
        .unwrap();
        fs::write(
            mods.join("extra.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Extra", "1", ""),
        )
        .unwrap();
        let path = write_raw_mods(&[id("Alpha", "1")], &mods, &out)
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(value["modPaths"], serde_json::json!(["a.fbmod"]));
        let picked = write_raw_mods(&[id("Alpha", "1"), id("Sith Rey", "1")], &mods, &out)
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(picked).unwrap()).unwrap();
        assert_eq!(
            value["modPaths"],
            serde_json::json!(["a.fbmod", "skin.fbmod"])
        );
        let _ = fs::remove_dir_all(&mods);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn writes_raw_mods_json() {
        let mods = temp_dir("raw-mods");
        let out = temp_dir("raw-out");
        fs::write(
            mods.join("a.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", ""),
        )
        .unwrap();
        let path = write_raw_mods(&[id("Alpha", "1")], &mods, &out)
            .unwrap()
            .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(value["modPaths"][0], "a.fbmod");
        assert_eq!(value["basePath"], mods.to_string_lossy().as_ref());
        let _ = fs::remove_dir_all(&mods);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn each_launch_writes_a_unique_file() {
        let mods = temp_dir("raw-unique");
        let out = temp_dir("raw-unique-out");
        fs::write(
            mods.join("a.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", ""),
        )
        .unwrap();
        let first = write_raw_mods(&[id("Alpha", "1")], &mods, &out)
            .unwrap()
            .unwrap();
        let second = write_raw_mods(&[id("Alpha", "1")], &mods, &out)
            .unwrap()
            .unwrap();
        assert_ne!(first, second);
        assert!(Path::new(&first).is_file() && Path::new(&second).is_file());
        let _ = fs::remove_dir_all(&mods);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn missing_mods_are_listed() {
        let mods = temp_dir("raw-missing");
        let out = temp_dir("raw-missing-out");
        fs::write(
            mods.join("a.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", ""),
        )
        .unwrap();
        let error =
            write_raw_mods(&[id("Alpha", "2"), id("Ghost", "9")], &mods, &out).unwrap_err();
        assert_eq!(error, "Missing mods: Alpha (2), Ghost (9)");
        let _ = fs::remove_dir_all(&mods);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    /// A user mod with the same name and version as a bundled one never replaces the bundled copy.
    fn the_bundled_copy_wins_over_a_user_mod_with_the_same_identity() {
        let user = temp_dir("raw-shadow-user");
        let bundled = temp_dir("raw-shadow-bundled");
        let out = temp_dir("raw-shadow-out");
        let bytes = fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "EraLock_OT", "4.7-ioi", "");
        fs::write(user.join("patched.fbmod"), &bytes).unwrap();
        fs::write(bundled.join("EraLock_OT.fbmod"), &bytes).unwrap();
        let path = write_raw_mods_with(&[id("EraLock_OT", "4.7-ioi")], &user, Some(&bundled), &out).unwrap().unwrap();
        let value: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(value["basePath"], bundled.to_string_lossy().as_ref(), "a user copy shadowed the bundled EraLock");
        assert_eq!(value["modPaths"], serde_json::json!(["EraLock_OT.fbmod"]));
        for dir in [user, bundled, out] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    /// Two different mods whose files share a relative name both load.
    fn two_mods_with_the_same_file_name_in_different_folders_both_load() {
        let user = temp_dir("raw-samename-user");
        let bundled = temp_dir("raw-samename-bundled");
        let out = temp_dir("raw-samename-out");
        fs::write(user.join("x.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", "")).unwrap();
        fs::write(bundled.join("x.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Beta", "1", "")).unwrap();
        let path = write_raw_mods_with(&[id("Alpha", "1"), id("Beta", "1")], &user, Some(&bundled), &out).unwrap().unwrap();
        let value: serde_json::Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(value["modPaths"].as_array().map(Vec::len), Some(2), "one of two same-named files was dropped: {value}");
        for dir in [user, bundled, out] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn bundled_only_uses_bundled_base_path_directly() {
        let user = temp_dir("raw-user-empty");
        let bundled = temp_dir("raw-bundled-only");
        let out = temp_dir("raw-bundled-only-out");
        fs::write(
            bundled.join("EraLock_OT.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "EraLock_OT", "4.4-g4", ""),
        )
        .unwrap();
        let path = write_raw_mods_with(
            &[id("EraLock_OT", "4.4-g4")],
            &user,
            Some(&bundled),
            &out,
        )
        .unwrap()
        .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(value["basePath"], bundled.to_string_lossy().as_ref());
        assert_eq!(value["modPaths"], serde_json::json!(["EraLock_OT.fbmod"]));
        let _ = fs::remove_dir_all(&user);
        let _ = fs::remove_dir_all(&bundled);
        let _ = fs::remove_dir_all(&out);
    }

    #[test]
    fn mixed_user_and_bundled_stages_combined_folder() {
        let user = temp_dir("raw-mixed-user");
        let bundled = temp_dir("raw-mixed-bundled");
        let out = temp_dir("raw-mixed-out");
        fs::write(
            user.join("skin.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "CustomSkin", "1.0", ""),
        )
        .unwrap();
        fs::write(
            bundled.join("EraLock_OT.fbmod"),
            fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "EraLock_OT", "4.4-g4", ""),
        )
        .unwrap();
        let path = write_raw_mods_with(
            &[id("EraLock_OT", "4.4-g4"), id("CustomSkin", "1.0")],
            &user,
            Some(&bundled),
            &out,
        )
        .unwrap()
        .unwrap();
        let value: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        let base_path = PathBuf::from(value["basePath"].as_str().unwrap());
        assert_ne!(base_path, user);
        assert_ne!(base_path, bundled);
        assert!(base_path.join("EraLock_OT.fbmod").is_file());
        assert!(base_path.join("skin.fbmod").is_file());
        assert_eq!(
            value["modPaths"],
            serde_json::json!(["EraLock_OT.fbmod", "skin.fbmod"])
        );
        let _ = fs::remove_dir_all(&user);
        let _ = fs::remove_dir_all(&bundled);
        let _ = fs::remove_dir_all(&out);
    }
}
