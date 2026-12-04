// Installs mod files the player imports into a new subfolder of the mods folder, as the Kyber launcher does for packs:
// unpacks .zip and .rar archives or copies .fbmod/.fbcollection files through a hidden staging folder, with size caps.
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use super::library::{is_pack, scan, Entry};

// Longest folder name an install creates, before its random suffix.
const FOLDER_NAME_MAX: usize = 60;
// Random letters after an install folder's name, as Kyber adds.
const FOLDER_SUFFIX_LETTERS: usize = 8;

// Largest single extracted file and total extraction accepted (Battlefront+ alone is 4.4 GB).
const MAX_ENTRY_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const MAX_EXTRACT_BYTES: u64 = MAX_ENTRY_BYTES;

// Deletes unfinished install folders (`.installing-*`) a crash left in `dir`; returns how many went.
pub fn remove_unfinished_installs(dir: &Path) -> usize {
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().starts_with(STAGING_PREFIX) && entry.path().is_dir())
        .filter(|entry| fs::remove_dir_all(entry.path()).is_ok())
        .count()
}

// Keeps a plain file name: no separators or reserved characters.
pub fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|ch| if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '%') { '_' } else { ch })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() { "mod".to_string() } else { trimmed }
}

// What a file is, by magic bytes first and extension second.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Payload {
    Zip,
    SevenZip,
    Rar,
    RawMod,
    Unknown,
}

// Sniffs the payload type.
pub fn detect_payload(head: &[u8], file_name: &str) -> Payload {
    if head.starts_with(b"PK\x03\x04") {
        return Payload::Zip;
    }
    if head.starts_with(b"7z\xBC\xAF\x27\x1C") {
        return Payload::SevenZip;
    }
    if head.starts_with(b"Rar!") {
        return Payload::Rar;
    }
    let lowered = file_name.to_lowercase();
    if lowered.ends_with(".fbmod") || lowered.ends_with(".fbcollection") {
        return Payload::RawMod;
    }
    Payload::Unknown
}

// True for the files Battlefront mod installs keep.
pub(super) fn is_mod_file(name: &str) -> bool {
    let lowered = name.to_lowercase();
    lowered.ends_with(".fbmod") || lowered.ends_with(".fbcollection")
}

/// Prefix of the hidden folders installs write into before their files move into the mods folder.
const STAGING_PREFIX: &str = ".installing-";
/// Chunk size for copies that report progress.
const COPY_CHUNK: usize = 1024 * 1024;

/// A hidden folder inside the mods folder that an install writes into, so the library never lists a half-written
/// mod. It is removed, with anything an unfinished install left in it, when dropped.
pub(super) struct Staging {
    path: PathBuf,
}

impl Staging {
    /// Creates a fresh staging folder in `dir` (same volume, so finished files move in by rename).
    pub(super) fn new(dir: &Path) -> Result<Self, String> {
        let path = dir.join(format!("{STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).map_err(|error| format!("Could not create {}: {error}", path.display()))?;
        Ok(Self { path })
    }

    /// The staging folder.
    pub(super) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Staging {
    /// Deletes the folder and whatever an unfinished install left in it.
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

// Copies the picked .fbmod/.fbcollection files together into one new subfolder of `dir`, so a pack stays with its
// parts; returns the folder. `progress` gets (file, bytes written, bytes expected).
pub fn install_loose(dir: &Path, files: &[PathBuf], progress: &mut dyn FnMut(&str, u64, u64)) -> Result<PathBuf, String> {
    let staging = Staging::new(dir)?;
    for file in files {
        let name = safe_file_name(&file.file_name().unwrap_or_default().to_string_lossy());
        let mut out = OpenOptions::new().write(true).create_new(true).open(staging.path().join(&name)).map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                format!("Two picked files are named {name}. Import them one at a time.")
            } else {
                format!("Could not copy {}: {error}", file.display())
            }
        })?;
        let total = fs::metadata(file).map(|meta| meta.len()).unwrap_or(0);
        File::open(file)
            .and_then(|mut input| copy_counted(&mut input, &mut out, &mut |written| progress(&name, written, total)))
            .map_err(|error| format!("Could not copy {}: {error}", file.display()))?;
    }
    let fallback = files.first().and_then(|file| file.file_stem()).map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    settle(staging, dir, &fallback)
}

// Unpacks a .zip or .rar into one new subfolder of `dir`; returns the folder. `progress` gets (bytes written, bytes
// expected), the latter 0 when unknown.
pub fn install_archive(archive: &Path, dir: &Path, file_name: &str, progress: &mut dyn FnMut(u64, u64)) -> Result<PathBuf, String> {
    let mut head = [0u8; 8];
    let read = File::open(archive).and_then(|mut file| file.read(&mut head)).map_err(|error| format!("Could not read {file_name}: {error}"))?;
    let staging = Staging::new(dir)?;
    let stage = staging.path();
    match detect_payload(&head[..read], file_name) {
        Payload::Zip => extract_zip(archive, stage, stage, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::Rar => super::unrar::extract_rar(archive, stage, stage, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::SevenZip => {
            return Err("This file is a .7z archive, which is not supported yet. Extract it manually into the mods folder.".to_string());
        }
        Payload::RawMod | Payload::Unknown => return Err("This is not a mod archive (.zip or .rar).".to_string()),
    };
    let stem = Path::new(file_name).file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
    settle(staging, dir, &stem)
}

// Name and version of a scanned entry.
fn identity(entry: &Entry) -> (String, String) {
    (entry.info.name.clone(), entry.info.version.clone())
}

// Drops staged single mods that are already installed, refuses a pack that is, then renames the staging folder into
// `dir` after its pack or single mod (else `fallback`), like Kyber's `<name>-<version>-<letters>`; returns the folder.
fn settle(staging: Staging, dir: &Path, fallback: &str) -> Result<PathBuf, String> {
    let staged = scan(staging.path());
    let installed: HashSet<(String, String)> = scan(dir).iter().map(identity).collect();
    let packs: Vec<&Entry> = staged.iter().filter(|entry| is_pack(entry)).collect();
    if let Some(pack) = packs.iter().find(|pack| installed.contains(&identity(pack))) {
        return Err(format!("{} {} is already installed.", pack.info.name, pack.info.version));
    }
    let pack_parts: HashSet<&str> = packs.iter().flat_map(|pack| pack.info.parts.iter().map(String::as_str)).collect();
    let (copies, fresh): (Vec<&Entry>, Vec<&Entry>) = staged
        .iter()
        .filter(|entry| !is_pack(entry) && !pack_parts.contains(entry.info.path.as_str()))
        .partition(|entry| installed.contains(&identity(entry)));
    for copy in &copies {
        fs::remove_file(&copy.info.path).map_err(|error| format!("Could not install: {error}"))?;
    }
    if packs.is_empty() && fresh.is_empty() {
        if copies.is_empty() {
            return Err("No Battlefront II mods (.fbmod or .fbcollection) were found there.".to_string());
        }
        let names: Vec<String> = copies.iter().map(|copy| format!("{} {}", copy.info.name, copy.info.version)).collect();
        return Err(format!("Already installed: {}.", names.join(", ")));
    }
    let title = match (packs.first(), fresh.as_slice()) {
        (Some(pack), _) | (None, [pack]) => format!("{} {}", pack.info.name, pack.info.version),
        _ => fallback.to_string(),
    };
    let folder = dir.join(format!("{}-{}", folder_slug(&title), random_letters()));
    fs::rename(staging.path(), &folder).map_err(|error| format!("Could not install into {}: {error}", folder.display()))?;
    Ok(folder)
}

// A folder name from a title the way Kyber's slugify makes one: lowercase letters, digits and underscores kept, spaces
// and dashes as dashes, everything else dropped.
fn folder_slug(title: &str) -> String {
    let mut slug = String::new();
    for ch in title.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            slug.push(ch);
        } else if ch.is_whitespace() || ch == '-' {
            slug.push('-');
        }
    }
    let short: String = slug.trim_matches('-').chars().take(FOLDER_NAME_MAX).collect();
    let short = short.trim_end_matches('-');
    if short.is_empty() { "mod".to_string() } else { short.to_string() }
}

// Random lowercase letters that keep two installs of the same title apart.
fn random_letters() -> String {
    uuid::Uuid::new_v4().as_bytes().iter().take(FOLDER_SUFFIX_LETTERS).map(|byte| char::from(b'a' + byte % 26)).collect()
}

// Refuses a mod file name the mods folder already holds, so an import never swaps a mod for another file of the
// same name.
pub(super) fn refuse_taken(dir: &Path, name: &str) -> Result<(), String> {
    let existing = dir.join(name);
    if existing.exists() { Err(already_installed(&existing)) } else { Ok(()) }
}

// Copies `reader` into `writer` in chunks, telling `on_bytes` the running total after each one.
pub(super) fn copy_counted(reader: &mut dyn Read, writer: &mut dyn Write, on_bytes: &mut dyn FnMut(u64)) -> io::Result<u64> {
    let mut buffer = vec![0u8; COPY_CHUNK];
    let mut written = 0u64;
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) => return Ok(written),
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        writer.write_all(&buffer[..read])?;
        written += read as u64;
        on_bytes(written);
    }
}

// Creates a new mod file, never over one already there.
pub(super) fn create_mod_file(target: &Path) -> Result<File, String> {
    OpenOptions::new().write(true).create_new(true).open(target).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            already_installed(target)
        } else {
            format!("Could not write {}: {error}", target.display())
        }
    })
}

// Why a file already in the mods folder was not installed again.
pub(super) fn already_installed(target: &Path) -> String {
    let name = target.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    format!("A mod file named {name} is already in the mods folder. Remove it first to import this one.")
}

// Extracts .fbmod/.fbcollection entries flat into `stage` with size caps. Every name is checked against `dir` before
// anything is written; real bytes are counted (declared sizes only feed the progress total).
fn extract_zip(
    zip_path: &Path,
    stage: &Path,
    dir: &Path,
    max_entry: u64,
    max_total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    let file = File::open(zip_path).map_err(|error| format!("Could not open the archive: {error}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|error| format!("The archive is damaged: {error}"))?;
    let (mut wanted, mut seen, mut expected) = (Vec::new(), HashSet::new(), 0u64);
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| format!("The archive is damaged: {error}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(name) = entry.enclosed_name().and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned())) else { continue };
        if !is_mod_file(&name) {
            continue;
        }
        let name = safe_file_name(&name);
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("The archive contains more than one file named {name}."));
        }
        refuse_taken(dir, &name)?;
        expected += entry.size();
        wanted.push((index, name));
    }
    if wanted.is_empty() {
        return Err("The archive contains no .fbmod or .fbcollection files.".to_string());
    }
    let (mut total, mut installed) = (0u64, Vec::with_capacity(wanted.len()));
    for (index, name) in wanted {
        let mut entry = archive.by_index(index).map_err(|error| format!("The archive is damaged: {error}"))?;
        let target = stage.join(&name);
        let mut out = create_mod_file(&target)?;
        let budget = max_entry.min(max_total - total);
        let done = total;
        let written = copy_counted(&mut (&mut entry).take(budget + 1), &mut out, &mut |bytes| progress(done + bytes, expected))
            .map_err(|error| format!("Could not extract {name}: {error}"))?;
        if written > budget {
            return Err("The archive expands beyond the allowed size.".to_string());
        }
        total += written;
        installed.push(target);
    }
    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::fbmod::fixtures::{collection_bytes, fbmod_bytes};
    use std::io::Write;

    // Fresh temp directory per test.
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gc-install-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    // Unfinished install folders a crash left behind are removed; finished files stay.
    #[test]
    fn unfinished_installs_left_by_a_crash_are_removed() {
        let dir = temp_dir("unfinished");
        fs::write(dir.join("kept.fbmod"), b"whole").unwrap();
        fs::create_dir(dir.join(".installing-abc")).unwrap();
        fs::write(dir.join(".installing-abc").join("half.fbmod"), b"half").unwrap();
        assert_eq!(remove_unfinished_installs(&dir), 1);
        assert!(dir.join("kept.fbmod").is_file() && !dir.join(".installing-abc").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_are_made_safe() {
        assert_eq!(safe_file_name("../evil:name.fbmod"), "_evil_name.fbmod");
        assert_eq!(safe_file_name(".."), "mod");
    }

    #[test]
    fn payload_is_sniffed() {
        assert_eq!(detect_payload(b"PK\x03\x04rest", "a.bin"), Payload::Zip);
        assert_eq!(detect_payload(b"Rar!\x1a", "a.rar"), Payload::Rar);
        assert_eq!(detect_payload(b"7z\xBC\xAF\x27\x1C", "a.7z"), Payload::SevenZip);
        assert_eq!(detect_payload(b"Frosty", "Mod.FBMOD"), Payload::RawMod);
        assert_eq!(detect_payload(b"junk", "a.exe"), Payload::Unknown);
    }

    // A valid Battlefront II .fbmod with this name and version.
    fn mod_bytes(name: &str, version: &str) -> Vec<u8> {
        fbmod_bytes("starwarsbattlefrontii", 5, "Gameplay", name, version, "")
    }

    // The subfolders an install made in `dir`, sorted.
    fn folders(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir).unwrap().filter_map(Result::ok).map(|item| item.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    // An archive's mod files land in their own subfolder, named like Kyber's; other files and escapes are dropped.
    #[test]
    fn archive_goes_into_its_own_folder() {
        let dir = temp_dir("zip");
        let zip_path = dir.join("in.zip");
        let one = mod_bytes("One Mod", "1.2");
        write_zip(&zip_path, &[("pack/One.fbmod", &one), ("readme.txt", b"hi"), ("../escape.fbcollection", b"two")]);
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let folder = install_archive(&zip_path, &out, "in.zip", &mut |_, _| {}).unwrap();
        let name = folder.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("one-mod-12-") && name.len() == "one-mod-12-".len() + FOLDER_SUFFIX_LETTERS, "{name}");
        assert_eq!(fs::read(folder.join("One.fbmod")).unwrap(), one);
        assert!(!folder.join("readme.txt").exists() && !folder.join("escape.fbcollection").exists());
        assert_eq!(folders(&out), vec![name], "an install left its staging folder behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_names_follow_kyber() {
        assert_eq!(folder_slug("Battlefront Expanded - Kyber Collection v7.4.1"), "battlefront-expanded---kyber-collection-v741");
        assert_eq!(folder_slug("Battlefront Plus 10.0_Final_1b"), "battlefront-plus-100_final_1b");
        assert_eq!(folder_slug("..."), "mod");
    }

    // Builds a zip at `path` from (name, bytes) entries.
    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = zip::ZipWriter::new(File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
    }

    // Oversized entries and totals are refused; progress reaches every byte written.
    #[test]
    fn zip_size_caps_apply() {
        let dir = temp_dir("caps");
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("a.fbmod", &[1u8; 64]), ("b.fbmod", &[2u8; 64])]);
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let none = &mut |_: u64, _: u64| {};
        assert!(extract_zip(&zip_path, Staging::new(&out).unwrap().path(), &out, 32, 1000, none).is_err());
        assert!(extract_zip(&zip_path, Staging::new(&out).unwrap().path(), &out, 64, 100, none).is_err());
        let staging = Staging::new(&out).unwrap();
        let mut seen = 0;
        assert_eq!(extract_zip(&zip_path, staging.path(), &out, 64, 128, &mut |written, _| seen = seen.max(written)).unwrap().len(), 2);
        assert_eq!(seen, 128);
        let _ = fs::remove_dir_all(&dir);
    }

    // Two entries with the same leaf name fail instead of overwriting.
    #[test]
    fn zip_leaf_collisions_fail() {
        let dir = temp_dir("collide");
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("x/Same.fbmod", b"1"), ("y/same.FBMOD", b"2")]);
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let staging = Staging::new(&out).unwrap();
        assert!(extract_zip(&zip_path, staging.path(), &out, 100, 100, &mut |_, _| {}).unwrap_err().contains("more than one"));
        assert_eq!(fs::read_dir(staging.path()).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    // Two versions of a mod install side by side; the same version again is refused and the first copy stays as it was.
    #[test]
    fn versions_install_side_by_side() {
        let dir = temp_dir("versions");
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let (v1, v2) = (dir.join("v1.zip"), dir.join("v2.zip"));
        write_zip(&v1, &[("Cool.fbmod", &mod_bytes("Cool", "1"))]);
        write_zip(&v2, &[("Cool.fbmod", &mod_bytes("Cool", "2"))]);
        let first = install_archive(&v1, &out, "v1.zip", &mut |_, _| {}).unwrap();
        install_archive(&v2, &out, "v2.zip", &mut |_, _| {}).unwrap();
        assert_eq!(scan(&out).len(), 2);
        assert!(install_archive(&v1, &out, "v1.zip", &mut |_, _| {}).unwrap_err().contains("Already installed: Cool 1"));
        assert_eq!(fs::read(first.join("Cool.fbmod")).unwrap(), mod_bytes("Cool", "1"));
        assert_eq!(folders(&out).len(), 2, "a refused install left a folder behind");
        let _ = fs::remove_dir_all(&dir);
    }

    // Loose files picked together share one folder, so a pack finds its parts; the same pack again is refused.
    #[test]
    fn loose_pack_keeps_its_parts() {
        let dir = temp_dir("loose");
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let part = dir.join("a.fbmod");
        fs::write(&part, mod_bytes("Part", "1")).unwrap();
        let pack = dir.join("pack.fbcollection");
        fs::write(&pack, collection_bytes(r#"{"title":"Pack","version":"3","category":"Gameplay","mods":["a.fbmod"]}"#)).unwrap();
        let folder = install_loose(&out, &[pack.clone(), part.clone()], &mut |_, _, _| {}).unwrap();
        assert!(folder.file_name().unwrap().to_string_lossy().starts_with("pack-3-"));
        let entries = scan(&out);
        let listed = entries.iter().find(|entry| entry.info.name == "Pack").unwrap();
        assert!(listed.info.missing_parts.is_empty());
        assert!(listed.load[0].ends_with("a.fbmod") && listed.load[0].len() > "a.fbmod".len());
        assert!(install_loose(&out, &[pack, part], &mut |_, _, _| {}).unwrap_err().contains("Pack 3 is already installed"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn non_archives_and_7z_are_rejected() {
        let dir = temp_dir("raw");
        let src = dir.join("src.part");
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        fs::write(&src, b"7z\xBC\xAF\x27\x1C....").unwrap();
        assert!(install_archive(&src, &out, "x.7z", &mut |_, _| {}).unwrap_err().contains(".7z"));
        fs::write(&src, b"Rar!\x1a\x07\x00not-an-archive").unwrap();
        let rar = install_archive(&src, &out, "x.rar", &mut |_, _| {}).unwrap_err();
        assert!(!rar.contains("not supported yet"), "{rar}");
        fs::write(&src, b"junk").unwrap();
        assert!(install_archive(&src, &out, "x.bin", &mut |_, _| {}).is_err());
        assert!(folders(&out).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
