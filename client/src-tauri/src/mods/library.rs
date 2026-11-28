// Scans the local mods folder into LibraryMod entries (name+version identity, server/local scope).
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::fbmod;
use super::nexus_download::{copy_counted, install_download, Staging};

// Largest .fbmod prefix read; headers are far smaller.
const HEADER_READ_LIMIT: u64 = 64 * 1024;
// Largest collection manifest accepted.
const MANIFEST_LIMIT: u64 = 64 * 1024;
// Header categories Kyber treats as server-side (lowercased).
const SERVER_CATEGORIES: [&str; 3] = ["gameplay", "maps", "map"];

// Name + version identify a mod, as in Kyber.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModIdentity {
    pub name: String,
    pub version: String,
}

// A mod found in the mods folder; matches client/src/mods/types.ts LibraryMod.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryMod {
    pub name: String,
    pub version: String,
    pub category: String,
    pub scope: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// Bytes on disk; a collection counts its installed member files too.
    pub file_size: u64,
    pub path: String,
    /// Nexus mod id from the mods folder's download index, when the app downloaded this file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nexus_mod_id: Option<u32>,
    /// Nexus file id from the same index.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nexus_file_id: Option<u32>,
    /// A collection's installed member files (absolute paths, manifest order); empty for a single mod.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<String>,
}

// A library entry plus the files kyber_cli must load for it (relative to the mods dir).
#[derive(Debug, Clone)]
pub struct Entry {
    pub info: LibraryMod,
    pub load: Vec<String>,
}

static BUNDLED_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The app's own mods folder (`<app local data>/mods`), set once at startup.
static MODS_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Sets the app's own mods folder once at startup.
pub fn set_mods_dir(dir: PathBuf) {
    let _ = MODS_DIR.set(dir);
}

/// Kyber's shared mods folder (`%APPDATA%\ArmchairDevelopers\Kyber\Mods`); the app no longer stores mods there.
pub fn kyber_mods_dir() -> Option<PathBuf> {
    let base = std::env::var_os("APPDATA").filter(|value| !value.is_empty())?;
    Some(PathBuf::from(base).join("ArmchairDevelopers").join("Kyber").join("Mods"))
}

// Stores the Tauri resource dir once at startup so mod staging can find packaged EraLock files.
pub fn set_resource_dir(resource_dir: Option<PathBuf>) {
    if let Some(dir) = resource_dir {
        let _ = BUNDLED_RESOURCE_DIR.set(dir);
    }
}

// Directory holding shipped EraLock .fbmod files (GC_BUNDLED_MODS_DIR or packaged resource_dir/mods; debug builds also staged resources/mods or repo mods/frosty).
pub fn resolve_bundled_mods_dir() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("GC_BUNDLED_MODS_DIR").filter(|v| !v.is_empty()) {
        let path = PathBuf::from(value);
        if path.is_dir() {
            return Some(path);
        }
    }
    if let Some(res_dir) = BUNDLED_RESOURCE_DIR.get() {
        let candidate = res_dir.join("mods");
        if candidate.is_dir() {
            return Some(candidate);
        }
    }
    let root = crate::dev_paths::repo_root()?;
    let staged = root.join("client").join("src-tauri").join("resources").join("mods");
    let source = root.join("mods").join("frosty");
    [staged, source].into_iter().find(|dir| dir.is_dir())
}

// Mods folder: GC_MODS_DIR, else the app's own `<app local data>/mods`. Created when missing.
pub fn resolve_mods_dir() -> Result<PathBuf, String> {
    let dir = match std::env::var_os("GC_MODS_DIR").filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => MODS_DIR.get().cloned().ok_or_else(|| "The mods folder is not set up yet.".to_string())?,
    };
    fs::create_dir_all(&dir).map_err(|error| format!("Could not create mods folder {}: {error}", dir.display()))?;
    Ok(dir)
}

// "server" for gameplay/map categories, otherwise "local".
pub fn classify_scope(category: &str) -> &'static str {
    let lowered = category.trim().to_lowercase();
    if SERVER_CATEGORIES.contains(&lowered.as_str()) { "server" } else { "local" }
}

// Lists every readable mod and collection (and collection members) in dir. Bad files are skipped.
pub fn scan(dir: &Path) -> Vec<Entry> {
    let mut files: Vec<PathBuf> = match fs::read_dir(dir) {
        Ok(read) => read.filter_map(|item| item.ok()).map(|item| item.path()).filter(|path| path.is_file()).collect(),
        Err(_) => return Vec::new(),
    };
    files.sort();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut entries = Vec::new();
    for path in &files {
        match extension(path).as_deref() {
            Some("fbmod") => {
                if seen.insert(path.clone()) {
                    entries.extend(read_mod_entry(dir, path));
                }
            }
            Some("fbcollection") => scan_collection(dir, path, &mut seen, &mut entries),
            _ => {}
        }
    }
    let ids = super::nexus_download::nexus_ids_by_file(dir);
    for entry in &mut entries {
        let name = Path::new(&entry.info.path).file_name().map(|name| name.to_string_lossy().into_owned());
        if let Some((mod_id, file_id)) = name.and_then(|name| ids.get(&name).copied()) {
            entry.info.nexus_mod_id = Some(mod_id);
            entry.info.nexus_file_id = Some(file_id);
        }
    }
    entries
}

// Adds a collection entry and its nested mods.
fn scan_collection(dir: &Path, path: &Path, seen: &mut HashSet<PathBuf>, entries: &mut Vec<Entry>) {
    let Some(manifest) = read_manifest(path) else { return };
    let mut load = Vec::new();
    let mut parts = Vec::new();
    let mut parts_size = 0;
    let mut nested = Vec::new();
    for name in &manifest.mods {
        let Some(nested_path) = member_path(dir, name) else { continue };
        let Some(entry) = read_mod_entry(dir, &nested_path) else { continue };
        load.extend(entry.load.clone());
        parts_size += entry.info.file_size;
        parts.push(entry.info.path.clone());
        if seen.insert(nested_path) {
            nested.push(entry);
        }
    }
    seen.insert(path.to_path_buf());
    let category = manifest.category.clone();
    entries.push(Entry {
        info: LibraryMod {
            name: manifest.title,
            version: manifest.version,
            scope: classify_scope(&category),
            category,
            link: Some(manifest.link).filter(|text| !text.is_empty()),
            file_size: file_size(path) + parts_size,
            path: path.to_string_lossy().into_owned(),
            nexus_mod_id: None,
            nexus_file_id: None,
            parts,
        },
        load,
    });
    entries.extend(nested);
}

// Resolves a manifest member name to a file inside dir; None for traversal or escapes.
fn member_path(dir: &Path, name: &str) -> Option<PathBuf> {
    let mut parts = Path::new(name).components();
    let (Some(Component::Normal(leaf)), None) = (parts.next(), parts.next()) else { return None };
    if name.contains(['/', '\\']) {
        return None;
    }
    let joined = dir.join(leaf);
    let real = joined.canonicalize().ok()?;
    real.starts_with(dir.canonicalize().ok()?).then_some(joined)
}

// Reads one .fbmod into an entry; None when missing, corrupt, or not Battlefront II.
fn read_mod_entry(dir: &Path, path: &Path) -> Option<Entry> {
    if extension(path).as_deref() != Some("fbmod") {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(HEADER_READ_LIMIT).read_to_end(&mut bytes).ok()?;
    let header = fbmod::parse_fbmod(&bytes)?;
    if header.name.is_empty() || header.version.is_empty() {
        return None;
    }
    let relative = path.strip_prefix(dir).unwrap_or(path).to_string_lossy().into_owned();
    Some(Entry {
        info: LibraryMod {
            name: header.name,
            version: header.version,
            scope: classify_scope(&header.category),
            category: header.category,
            link: header.link,
            file_size: file_size(path),
            path: path.to_string_lossy().into_owned(),
            nexus_mod_id: None,
            nexus_file_id: None,
            parts: Vec::new(),
        },
        load: vec![relative],
    })
}

// Reads a .fbcollection manifest, bounded by MANIFEST_LIMIT.
fn read_manifest(path: &Path) -> Option<fbmod::CollectionManifest> {
    let mut file = File::open(path).ok()?;
    let mut head = [0u8; 16];
    file.read_exact(&mut head).ok()?;
    let (offset, size) = fbmod::parse_collection_header(&head)?;
    if size > MANIFEST_LIMIT {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut body = Vec::new();
    file.take(size).read_to_end(&mut body).ok()?;
    fbmod::parse_manifest(&body)
}

// Lowercase file extension.
fn extension(path: &Path) -> Option<String> {
    path.extension().map(|ext| ext.to_string_lossy().to_lowercase())
}

// File length, 0 when unreadable.
fn file_size(path: &Path) -> u64 {
    fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
}

// Tauri command: lists the local mod library.
#[tauri::command]
pub async fn mods_list() -> Result<Vec<LibraryMod>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = resolve_mods_dir()?;
        Ok(scan(&dir).into_iter().map(|entry| entry.info).collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

// Deletes mod files that sit inside dir; anything else is refused.
fn remove_within(dir: &Path, paths: &[String]) -> Result<(), String> {
    let root = dir.canonicalize().map_err(|error| error.to_string())?;
    for path in paths {
        let Ok(real) = PathBuf::from(path).canonicalize() else { continue };
        let is_mod = matches!(extension(&real).as_deref(), Some("fbmod" | "fbcollection"));
        if !is_mod || !real.starts_with(&root) {
            return Err(format!("Refusing to delete {path}: not a mod file in the mods folder."));
        }
        fs::remove_file(&real).map_err(|error| format!("Could not delete {path}: {error}"))?;
    }
    Ok(())
}

// Tauri command: deletes downloaded mod files (used when a download is not the mod that was asked for).
#[tauri::command]
pub fn mods_remove(paths: Vec<String>) -> Result<(), String> {
    remove_within(&resolve_mods_dir()?, &paths)
}

// Copies one mod file to `dest` in the mods folder through a staging folder, so the library never lists it half
// copied; a file of that name is replaced only once the copy is whole.
fn copy_in(source: &Path, dest: &Path, dir: &Path, progress: &mut dyn FnMut(u64, u64)) -> Result<(), String> {
    let staging = Staging::new(dir)?;
    let staged = staging.path().join(dest.file_name().unwrap_or_default());
    let total = fs::metadata(source).map(|meta| meta.len()).unwrap_or(0);
    let copied = File::create(&staged)
        .and_then(|mut out| File::open(source).and_then(|mut input| copy_counted(&mut input, &mut out, &mut |written| progress(written, total))));
    copied.map_err(|error| format!("Could not copy {}: {error}", source.display()))?;
    fs::rename(&staged, dest).map_err(|error| format!("Could not copy {}: {error}", source.display()))
}

// Copies mods from a file or folder (top level only) into dir: .fbmod/.fbcollection files as they are, and the
// mod files inside .zip/.rar archives. Returns their library entries.
fn import_from(dir: &Path, source: &Path, progress: &mut dyn FnMut(&str, u64, u64)) -> Result<Vec<LibraryMod>, String> {
    let candidates: Vec<PathBuf> = if source.is_file() {
        vec![source.to_path_buf()]
    } else if source.is_dir() {
        fs::read_dir(source)
            .map_err(|error| format!("Could not read {}: {error}", source.display()))?
            .filter_map(|item| item.ok())
            .map(|item| item.path())
            .filter(|path| path.is_file())
            .collect()
    } else {
        return Err(format!("{} does not exist.", source.display()));
    };
    // Installed file name -> the archive it came from, for reading a Nexus mod id off the archive name.
    let mut copied: Vec<(String, Option<String>)> = Vec::new();
    for path in candidates {
        let Some(name) = path.file_name().map(|name| name.to_string_lossy().into_owned()) else { continue };
        match extension(&path).as_deref() {
            Some("fbmod" | "fbcollection") => {
                let dest = dir.join(&name);
                let same = dest.canonicalize().ok().zip(path.canonicalize().ok()).is_some_and(|(a, b)| a == b);
                if !same {
                    copy_in(&path, &dest, dir, &mut |written, total| progress(&name, written, total))?;
                }
                copied.push((name, None));
            }
            Some("zip" | "rar" | "7z") => {
                let installed = install_download(&path, dir, &name, &mut |written, total| progress(&name, written, total))
                    .map_err(|error| format!("{name}: {error}"))?;
                for file in installed.iter().filter_map(|file| file.file_name()) {
                    copied.push((file.to_string_lossy().into_owned(), Some(name.clone())));
                }
            }
            _ => {}
        }
    }
    let found: Vec<LibraryMod> = scan(dir)
        .into_iter()
        .map(|entry| entry.info)
        .filter_map(|mut info| {
            let file = Path::new(&info.path).file_name()?.to_string_lossy().into_owned();
            let (_, archive) = copied.iter().find(|(name, _)| *name == file)?;
            if info.nexus_mod_id.is_none() {
                info.nexus_mod_id = archive.as_deref().and_then(|archive| nexus_id_from_archive(archive, &info.version));
            }
            Some(info)
        })
        .collect();
    if found.is_empty() {
        return Err("No Battlefront II mods (.fbmod, .fbcollection, or a .zip/.rar holding them) were found there.".to_string());
    }
    Ok(found)
}

// Nexus mod id from a Nexus manual-download name, `<title>-<modId>-<version, dots as dashes>-<unix time>.<ext>`.
// None unless the version in the name matches the mod's own version.
fn nexus_id_from_archive(archive: &str, version: &str) -> Option<u32> {
    let stem = Path::new(archive).file_stem()?.to_string_lossy().into_owned();
    let (rest, stamp) = stem.rsplit_once('-')?;
    if stamp.len() < 9 || !stamp.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let version = version.trim().replace(['.', ' '], "-");
    let rest = rest.strip_suffix(&version)?.strip_suffix('-')?;
    let (_, id) = rest.rsplit_once('-')?;
    id.parse::<u32>().ok().filter(|id| *id > 0)
}

// Opens a native file picker (mods and archives, several at once) for importing mods from this computer.
#[tauri::command]
pub async fn mods_pick_import() -> Result<Option<Vec<String>>, String> {
    Ok(rfd::AsyncFileDialog::new()
        .set_title("Import mods")
        .add_filter("Battlefront II mods", &["fbmod", "fbcollection", "zip", "rar"])
        .pick_files()
        .await
        .map(|files| files.iter().map(|file| file.path().to_string_lossy().into_owned()).collect()))
}

/// Event an import from this computer sends while it copies a file in.
const IMPORT_PROGRESS_EVENT: &str = "mods-import-progress";
/// Shortest gap between two import progress events.
const IMPORT_PROGRESS_EVERY: Duration = Duration::from_millis(200);

/// One import progress report: the file being copied in, its bytes so far, and its expected bytes (0 when unknown).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportProgress {
    file: String,
    written_bytes: u64,
    total_bytes: u64,
}

// Tauri command: imports mods from a file or folder on this computer into the mods folder, reporting progress.
#[tauri::command]
pub async fn mods_import(app: AppHandle, source: String) -> Result<Vec<LibraryMod>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut last: Option<Instant> = None;
        import_from(&resolve_mods_dir()?, Path::new(source.trim()), &mut |file, written, total| {
            let due = last.is_none_or(|at| at.elapsed() >= IMPORT_PROGRESS_EVERY) || written >= total;
            if due {
                last = Some(Instant::now());
                let report = ImportProgress { file: file.to_owned(), written_bytes: written, total_bytes: total };
                let _ = app.emit(IMPORT_PROGRESS_EVENT, report);
            }
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

// Tauri command: returns the mods folder path, creating it when missing.
#[tauri::command]
pub fn mods_dir() -> Result<String, String> {
    resolve_mods_dir().map(|dir| dir.to_string_lossy().into_owned())
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::PathBuf;

    // Fresh unique temp directory for a test.
    pub fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gc-mods-{tag}-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::temp_dir;
    use super::*;
    use crate::mods::fbmod::fixtures::{collection_bytes, fbmod_bytes};

    // Only gameplay, maps, and map are server scope.
    #[test]
    fn classifies_scope() {
        assert_eq!(classify_scope("Gameplay"), "server");
        assert_eq!(classify_scope("Maps"), "server");
        assert_eq!(classify_scope(" map "), "server");
        assert_eq!(classify_scope("Skin"), "local");
        assert_eq!(classify_scope("Audio"), "local");
    }

    // Scan reads good mods, skips junk, and lists collection members too.
    #[test]
    fn scans_mods_and_collections() {
        let dir = temp_dir("scan");
        fs::write(dir.join("a.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", "http://x")).unwrap();
        fs::write(dir.join("b.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Beta", "2", "")).unwrap();
        fs::write(dir.join("junk.fbmod"), b"junk").unwrap();
        fs::write(dir.join("fifa.fbmod"), fbmod_bytes("fifa", 5, "Skin", "No", "1", "")).unwrap();
        fs::write(dir.join("notes.txt"), b"x").unwrap();
        let manifest = r#"{"link":"","title":"Pack","author":"a","version":"3","description":"","category":"Gameplay","mods":["a.fbmod","missing.fbmod"],"modVersions":[]}"#;
        fs::write(dir.join("pack.fbcollection"), collection_bytes(manifest)).unwrap();

        let entries = scan(&dir);
        let names: Vec<&str> = entries.iter().map(|entry| entry.info.name.as_str()).collect();
        assert_eq!(names.len(), 3);
        for expected in ["Alpha", "Beta", "Pack"] {
            assert!(names.contains(&expected));
        }
        let alpha = entries.iter().find(|entry| entry.info.name == "Alpha").unwrap();
        assert_eq!(alpha.info.scope, "server");
        assert_eq!(alpha.info.link.as_deref(), Some("http://x"));
        let beta = entries.iter().find(|entry| entry.info.name == "Beta").unwrap();
        assert_eq!(beta.info.scope, "local");
        let pack = entries.iter().find(|entry| entry.info.name == "Pack").unwrap();
        assert_eq!(pack.load, vec!["a.fbmod".to_string()]);
        assert_eq!(pack.info.parts, vec![dir.join("a.fbmod").to_string_lossy().into_owned()]);
        assert!(alpha.info.parts.is_empty());
        assert_eq!(pack.info.file_size, file_size(&dir.join("pack.fbcollection")) + alpha.info.file_size);
        let _ = fs::remove_dir_all(&dir);
    }

    // A file listed in the folder's download index carries its Nexus ids; others carry none.
    #[test]
    fn scan_reads_nexus_ids_from_the_download_index() {
        let dir = temp_dir("index-ids");
        fs::write(dir.join("ioi.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "IOI", "7.02", "")).unwrap();
        fs::write(dir.join("skin.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Skin", "1", "")).unwrap();
        fs::write(dir.join(".gc-nexus-index.json"), br#"{"3658:34662":["ioi.fbmod"]}"#).unwrap();
        let entries = scan(&dir);
        let ioi = entries.iter().find(|entry| entry.info.name == "IOI").unwrap();
        assert_eq!((ioi.info.nexus_mod_id, ioi.info.nexus_file_id), (Some(3658), Some(34662)));
        let skin = entries.iter().find(|entry| entry.info.name == "Skin").unwrap();
        assert_eq!((skin.info.nexus_mod_id, skin.info.nexus_file_id), (None, None));
        let _ = fs::remove_dir_all(&dir);
    }

    // Manifest names that traverse or carry separators never resolve outside the mods dir.
    #[test]
    fn collection_members_cannot_escape() {
        let root = temp_dir("escape");
        let dir = root.join("mods");
        fs::create_dir_all(&dir).unwrap();
        fs::write(root.join("outside.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Out", "1", "")).unwrap();
        fs::write(dir.join("in.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "In", "1", "")).unwrap();
        let manifest = r#"{"title":"Pack","version":"1","category":"Skin","mods":["../outside.fbmod","sub/in.fbmod","sub\\in.fbmod","in.fbmod"]}"#;
        fs::write(dir.join("pack.fbcollection"), collection_bytes(manifest)).unwrap();
        let entries = scan(&dir);
        let pack = entries.iter().find(|entry| entry.info.name == "Pack").unwrap();
        assert_eq!(pack.load, vec!["in.fbmod".to_string()]);
        assert!(entries.iter().all(|entry| entry.info.name != "Out"));
        let _ = fs::remove_dir_all(&root);
    }

    // Only mod files inside the mods folder can be deleted.
    #[test]
    fn remove_is_confined_to_the_mods_folder() {
        let root = temp_dir("remove");
        let dir = root.join("mods");
        fs::create_dir_all(&dir).unwrap();
        let inside = dir.join("a.fbmod");
        let outside = root.join("b.fbmod");
        let text = dir.join("notes.txt");
        for file in [&inside, &outside, &text] {
            fs::write(file, b"x").unwrap();
        }
        let path = |file: &Path| file.to_string_lossy().into_owned();
        assert!(remove_within(&dir, &[path(&outside)]).is_err());
        assert!(remove_within(&dir, &[path(&text)]).is_err());
        assert!(outside.exists() && text.exists());
        remove_within(&dir, &[path(&inside)]).unwrap();
        assert!(!inside.exists());
        let _ = fs::remove_dir_all(&root);
    }

    // Mods with an empty name or version are skipped.
    #[test]
    fn skips_blank_identity() {
        let dir = temp_dir("blank");
        fs::write(dir.join("a.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "", "1", "")).unwrap();
        fs::write(dir.join("b.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "B", "", "")).unwrap();
        assert!(scan(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    // A Nexus .zip is unpacked into the folder, and the mod id comes off a Nexus-style archive name.
    #[test]
    fn import_unpacks_zip_and_reads_nexus_id() {
        use std::io::Write;
        let root = temp_dir("import-zip");
        let dir = root.join("mods");
        fs::create_dir_all(&dir).unwrap();
        let archive = root.join("Instant Action Overhaul-3658-7-02-1700000000.zip");
        let mut writer = zip::ZipWriter::new(File::create(&archive).unwrap());
        writer.start_file("IOI/ioi.fbmod", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(&fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "IOI", "7.02", "")).unwrap();
        writer.finish().unwrap();
        let found = import_from(&dir, &archive, &mut |_, _, _| {}).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].nexus_mod_id, Some(3658));
        assert!(dir.join("ioi.fbmod").is_file());
        let _ = fs::remove_dir_all(&root);
    }

    // Only a name whose version matches the mod yields an id.
    #[test]
    fn nexus_id_needs_matching_version() {
        assert_eq!(nexus_id_from_archive("A-B-12-1-0-1700000000.zip", "1.0"), Some(12));
        assert_eq!(nexus_id_from_archive("A-12-2-0-1700000000.zip", "1.0"), None);
        assert_eq!(nexus_id_from_archive("my mod.zip", "1.0"), None);
    }

    // Copies only .fbmod / .fbcollection files, including a file already in the folder.
    #[test]
    fn import_copies_mod_files() {
        let root = temp_dir("import");
        let dir = root.join("mods");
        let src = root.join("src");
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", "")).unwrap();
        fs::write(src.join("notes.txt"), b"no").unwrap();
        let found = import_from(&dir, &src, &mut |_, _, _| {}).unwrap();
        assert_eq!(found.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["Alpha"]);
        assert!(dir.join("a.fbmod").is_file());
        assert!(import_from(&dir, &src.join("a.fbmod"), &mut |_, _, _| {}).is_ok());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "an import left its staging folder behind");
        assert!(import_from(&dir, &src.join("notes.txt"), &mut |_, _, _| {}).unwrap_err().contains("No Battlefront"));
        let _ = fs::remove_dir_all(&root);
    }
}
