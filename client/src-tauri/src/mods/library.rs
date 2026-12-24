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
use super::install::{install_archive, install_loose};

// Largest .fbmod prefix read; headers are far smaller.
const HEADER_READ_LIMIT: u64 = 64 * 1024;
// Largest collection manifest accepted.
const MANIFEST_LIMIT: u64 = 64 * 1024;
// Deepest subfolder level scanned; Kyber puts each pack one level down.
const MAX_SCAN_DEPTH: usize = 4;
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
    /// A collection's installed member files (absolute paths, manifest order); empty for a single mod.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<String>,
    /// A collection's manifest members that are missing or unreadable in the mods folder; empty when complete.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing_parts: Vec<String>,
}

// A library entry plus the files kyber_cli must load for it (relative to the mods dir).
#[derive(Debug, Clone)]
pub struct Entry {
    pub info: LibraryMod,
    pub load: Vec<String>,
}

static BUNDLED_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Kyber's shared mods folder (`%APPDATA%\ArmchairDevelopers\Kyber\Mods`), where the Kyber launcher's downloads land too.
fn kyber_mods_dir() -> Option<PathBuf> {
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

// Mods folder: GC_MODS_DIR, else Kyber's shared mods folder. Created when missing.
pub fn resolve_mods_dir() -> Result<PathBuf, String> {
    let dir = match std::env::var_os("GC_MODS_DIR").filter(|value| !value.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => kyber_mods_dir().ok_or_else(|| "Could not find Kyber's mods folder (APPDATA is not set).".to_string())?,
    };
    fs::create_dir_all(&dir).map_err(|error| format!("Could not create mods folder {}: {error}", dir.display()))?;
    Ok(dir)
}

// Identities of the installed client-side ("local") mods; none when the mods folder cannot be read.
pub fn client_side_mods() -> Vec<ModIdentity> {
    let Ok(dir) = resolve_mods_dir() else { return Vec::new() };
    scan(&dir)
        .into_iter()
        .filter(|entry| entry.info.scope == "local")
        .map(|entry| ModIdentity { name: entry.info.name, version: entry.info.version })
        .collect()
}

// "server" for gameplay/map categories, otherwise "local".
pub fn classify_scope(category: &str) -> &'static str {
    let lowered = category.trim().to_lowercase();
    if SERVER_CATEGORIES.contains(&lowered.as_str()) { "server" } else { "local" }
}

// Lists every readable mod and collection (and collection members) in dir and its subfolders, as Kyber does. Bad
// files are skipped.
pub fn scan(dir: &Path) -> Vec<Entry> {
    let mut files = Vec::new();
    collect_files(dir, 0, &mut files);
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
    entries
}

// Every file under dir, skipping hidden folders (unfinished installs) and anything deeper than MAX_SCAN_DEPTH.
fn collect_files(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for item in read.filter_map(Result::ok) {
        let Ok(kind) = item.file_type() else { continue };
        let path = item.path();
        if kind.is_file() || (kind.is_symlink() && path.is_file()) {
            out.push(path);
        } else if kind.is_dir() && depth < MAX_SCAN_DEPTH && !item.file_name().to_string_lossy().starts_with('.') {
            collect_files(&path, depth + 1, out);
        }
    }
}

/// True when the entry is a pack (.fbcollection) rather than a single mod.
pub fn is_pack(entry: &Entry) -> bool {
    extension(Path::new(&entry.info.path)).as_deref() == Some("fbcollection")
}

// Adds a collection entry and its nested mods; its parts are looked up in the collection's own folder, as in Kyber.
fn scan_collection(dir: &Path, path: &Path, seen: &mut HashSet<PathBuf>, entries: &mut Vec<Entry>) {
    let Some(manifest) = read_manifest(path) else { return };
    let folder = path.parent().unwrap_or(dir);
    let mut load = Vec::new();
    let mut parts = Vec::new();
    let mut parts_size = 0;
    let mut nested = Vec::new();
    let mut missing_parts = Vec::new();
    for name in &manifest.mods {
        let Some(entry) = member_path(folder, name).and_then(|path| read_mod_entry(dir, &path).map(|entry| (path, entry))) else {
            missing_parts.push(name.clone());
            continue;
        };
        let (nested_path, entry) = entry;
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
            parts,
            missing_parts,
        },
        load,
    });
    entries.extend(nested);
}

// Resolves a manifest member name to a file in the collection's folder; None for traversal or escapes.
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
            parts: Vec::new(),
            missing_parts: Vec::new(),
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

// Deletes mod files that sit inside dir; anything else is refused. A subfolder left with no mod files (a pack's
// folder) goes too.
fn remove_within(dir: &Path, paths: &[String]) -> Result<(), String> {
    let root = dir.canonicalize().map_err(|error| error.to_string())?;
    let mut folders: Vec<PathBuf> = Vec::new();
    for path in paths {
        let Ok(real) = PathBuf::from(path).canonicalize() else { continue };
        let is_mod = matches!(extension(&real).as_deref(), Some("fbmod" | "fbcollection"));
        if !is_mod || !real.starts_with(&root) {
            return Err(format!("Refusing to delete {path}: not a mod file in the mods folder."));
        }
        fs::remove_file(&real).map_err(|error| format!("Could not delete {path}: {error}"))?;
        if let Some(parent) = real.parent().filter(|parent| *parent != root && !folders.iter().any(|seen| seen == parent)) {
            folders.push(parent.to_path_buf());
        }
    }
    for folder in folders {
        let mut left = Vec::new();
        collect_files(&folder, 0, &mut left);
        if !left.iter().any(|file| matches!(extension(file).as_deref(), Some("fbmod" | "fbcollection"))) {
            fs::remove_dir_all(&folder).map_err(|error| format!("Could not delete {}: {error}", folder.display()))?;
        }
    }
    Ok(())
}

// Tauri command: deletes mod files from the mods folder.
#[tauri::command]
pub fn mods_remove(paths: Vec<String>) -> Result<(), String> {
    remove_within(&resolve_mods_dir()?, &paths)
}

/// What one picked file or folder gave: the mods it added, or why it failed. Matches client ImportOutcome.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mods: Option<Vec<LibraryMod>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

// The files one source stands for: itself, or the top level of a folder.
fn files_of(source: &Path) -> Result<Vec<PathBuf>, String> {
    if source.is_file() {
        return Ok(vec![source.to_path_buf()]);
    }
    if !source.is_dir() {
        return Err(format!("{} does not exist.", source.display()));
    }
    Ok(fs::read_dir(source)
        .map_err(|error| format!("Could not read {}: {error}", source.display()))?
        .filter_map(|item| item.ok())
        .map(|item| item.path())
        .filter(|path| path.is_file())
        .collect())
}

// Leaf name of a path, for messages and progress.
fn leaf_name(path: &Path) -> String {
    path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |name| name.to_string_lossy().into_owned())
}

// Imports the picked files and folders into new subfolders of dir: every .fbmod/.fbcollection picked goes into one
// shared folder (so a pack stays with its parts) and every .zip/.rar into its own. Returns one outcome per source.
fn import_from(dir: &Path, sources: &[PathBuf], progress: &mut dyn FnMut(&str, u64, u64)) -> Vec<ImportOutcome> {
    let mut errors: Vec<Option<String>> = vec![None; sources.len()];
    let mut folders: Vec<Vec<PathBuf>> = vec![Vec::new(); sources.len()];
    let (mut loose, mut archives) = (Vec::new(), Vec::new());
    for (index, source) in sources.iter().enumerate() {
        match files_of(source) {
            Err(error) => errors[index] = Some(error),
            Ok(files) => {
                for file in files {
                    match extension(&file).as_deref() {
                        Some("fbmod" | "fbcollection") => loose.push((index, file)),
                        Some("zip" | "rar" | "7z") => archives.push((index, file)),
                        _ => {}
                    }
                }
            }
        }
    }
    if !loose.is_empty() {
        let files: Vec<PathBuf> = loose.iter().map(|(_, file)| file.clone()).collect();
        let result = install_loose(dir, &files, progress);
        for (index, _) in &loose {
            match &result {
                Ok(folder) => folders[*index].push(folder.clone()),
                Err(error) => {
                    errors[*index].get_or_insert_with(|| error.clone());
                }
            }
        }
    }
    for (index, archive) in archives {
        let name = leaf_name(&archive);
        match install_archive(&archive, dir, &name, &mut |written, total| progress(&name, written, total)) {
            Ok(folder) => folders[index].push(folder),
            Err(error) => {
                errors[index].get_or_insert_with(|| format!("{name}: {error}"));
            }
        }
    }
    let library = scan(dir);
    sources
        .iter()
        .enumerate()
        .map(|(index, source)| {
            let mods: Vec<LibraryMod> = library
                .iter()
                .filter(|entry| folders[index].iter().any(|folder| Path::new(&entry.info.path).starts_with(folder)))
                .map(|entry| entry.info.clone())
                .collect();
            let file = leaf_name(source);
            if mods.is_empty() {
                let error = errors[index].take().unwrap_or_else(|| {
                    "No Battlefront II mods (.fbmod, .fbcollection, or a .zip/.rar holding them) were found there.".to_string()
                });
                ImportOutcome { file, mods: None, error: Some(error) }
            } else {
                ImportOutcome { file, mods: Some(mods), error: None }
            }
        })
        .collect()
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

// Tauri command: imports the picked files and folders into the mods folder, reporting progress; one outcome each.
#[tauri::command]
pub async fn mods_import(app: AppHandle, sources: Vec<String>) -> Result<Vec<ImportOutcome>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_mods_dir()?;
        let paths: Vec<PathBuf> = sources.iter().map(|source| PathBuf::from(source.trim())).collect();
        let mut last: Option<Instant> = None;
        Ok(import_from(&dir, &paths, &mut |file, written, total| {
            let due = last.is_none_or(|at| at.elapsed() >= IMPORT_PROGRESS_EVERY) || written >= total;
            if due {
                last = Some(Instant::now());
                let report = ImportProgress { file: file.to_owned(), written_bytes: written, total_bytes: total };
                let _ = app.emit(IMPORT_PROGRESS_EVENT, report);
            }
        }))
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
        assert_eq!(pack.info.missing_parts, vec!["missing.fbmod".to_string()]);
        assert!(alpha.info.missing_parts.is_empty());
        assert!(alpha.info.parts.is_empty());
        assert_eq!(pack.info.file_size, file_size(&dir.join("pack.fbcollection")) + alpha.info.file_size);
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

    // Packs in their own subfolders (Kyber's layout) are listed, two versions side by side, parts found beside each pack.
    #[test]
    fn scans_packs_in_subfolders() {
        let dir = temp_dir("subfolders");
        for (folder, version) in [("pack-1-abcdefgh", "1"), ("pack-2-ijklmnop", "2")] {
            let sub = dir.join(folder);
            fs::create_dir_all(&sub).unwrap();
            fs::write(sub.join("part.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Part", version, "")).unwrap();
            let manifest = format!(r#"{{"title":"Pack","version":"{version}","category":"Gameplay","mods":["part.fbmod"]}}"#);
            fs::write(sub.join("pack.fbcollection"), collection_bytes(&manifest)).unwrap();
        }
        fs::create_dir_all(dir.join(".installing-x")).unwrap();
        fs::write(dir.join(".installing-x").join("half.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Half", "1", "")).unwrap();
        let entries = scan(&dir);
        let packs: Vec<&Entry> = entries.iter().filter(|entry| is_pack(entry)).collect();
        assert_eq!(packs.len(), 2);
        for pack in packs {
            assert!(pack.info.missing_parts.is_empty());
            let folder = if pack.info.version == "1" { "pack-1-abcdefgh" } else { "pack-2-ijklmnop" };
            assert_eq!(pack.load, vec![Path::new(folder).join("part.fbmod").to_string_lossy().into_owned()]);
        }
        assert!(entries.iter().all(|entry| entry.info.name != "Half"), "an unfinished install was listed");
        let _ = fs::remove_dir_all(&dir);
    }

    // Deleting a pack's files also deletes its folder once no mod file is left in it; the top level stays.
    #[test]
    fn remove_clears_an_emptied_pack_folder() {
        let dir = temp_dir("remove-folder");
        let sub = dir.join("pack-1-abcdefgh");
        fs::create_dir_all(&sub).unwrap();
        for file in ["a.fbmod", "b.fbmod"] {
            fs::write(sub.join(file), b"x").unwrap();
        }
        fs::write(sub.join("readme.txt"), b"x").unwrap();
        let path = |file: &str| sub.join(file).to_string_lossy().into_owned();
        remove_within(&dir, &[path("a.fbmod")]).unwrap();
        assert!(sub.join("b.fbmod").exists());
        remove_within(&dir, &[path("b.fbmod")]).unwrap();
        assert!(!sub.exists() && dir.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    // An imported .zip is unpacked into its own subfolder and its mod is listed.
    #[test]
    fn import_unpacks_a_zip() {
        use std::io::Write;
        let root = temp_dir("import-zip");
        let dir = root.join("mods");
        fs::create_dir_all(&dir).unwrap();
        let archive = root.join("Instant Action Overhaul-3658-7-02-1700000000.zip");
        let mut writer = zip::ZipWriter::new(File::create(&archive).unwrap());
        writer.start_file("IOI/ioi.fbmod", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(&fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "IOI", "7.02", "")).unwrap();
        writer.finish().unwrap();
        let outcomes = import_from(&dir, &[archive], &mut |_, _, _| {});
        let found = outcomes[0].mods.as_ref().unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].name.as_str(), found[0].version.as_str()), ("IOI", "7.02"));
        assert!(Path::new(&found[0].path).parent().unwrap().file_name().unwrap().to_string_lossy().starts_with("ioi-702-"));
        let _ = fs::remove_dir_all(&root);
    }

    // Files picked together go into one folder; other files are skipped, and each source gets its own outcome.
    #[test]
    fn import_copies_mod_files() {
        let root = temp_dir("import");
        let dir = root.join("mods");
        let src = root.join("src");
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("a.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", "Alpha", "1", "")).unwrap();
        fs::write(src.join("b.fbmod"), fbmod_bytes("starwarsbattlefrontii", 5, "Skin", "Beta", "1", "")).unwrap();
        fs::write(src.join("notes.txt"), b"no").unwrap();
        let outcomes = import_from(&dir, &[src.join("a.fbmod"), src.join("b.fbmod"), src.join("notes.txt")], &mut |_, _, _| {});
        assert_eq!(outcomes.iter().map(|outcome| outcome.file.as_str()).collect::<Vec<_>>(), ["a.fbmod", "b.fbmod", "notes.txt"]);
        let alpha = &outcomes[0].mods.as_ref().unwrap()[0];
        let beta = &outcomes[1].mods.as_ref().unwrap()[0];
        assert_eq!(Path::new(&alpha.path).parent(), Path::new(&beta.path).parent());
        assert!(outcomes[2].error.as_deref().unwrap().contains("No Battlefront"));
        let again = import_from(&dir, &[src.join("a.fbmod")], &mut |_, _, _| {});
        assert!(again[0].error.as_deref().unwrap().contains("Already installed: Alpha 1"));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "an import left a folder behind");
        let _ = fs::remove_dir_all(&root);
    }
}
