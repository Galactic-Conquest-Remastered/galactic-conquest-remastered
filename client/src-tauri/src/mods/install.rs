// Installs mod files the player imports: unpacks .zip and .rar archives or copies .fbmod/.fbcollection files into the
// mods folder through a hidden staging folder, with size caps, never replacing a mod file already there.
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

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

// Extracts or copies the file into a staging folder, then moves every file into `dir` at once; returns the
// installed paths. `progress` gets (bytes written, bytes expected), the latter 0 when unknown.
pub fn install_file(
    temp: &Path,
    dir: &Path,
    file_name: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<Vec<PathBuf>, String> {
    let mut head = [0u8; 8];
    let read = File::open(temp).and_then(|mut file| file.read(&mut head)).map_err(|error| format!("Could not read {file_name}: {error}"))?;
    let staging = Staging::new(dir)?;
    let stage = staging.path();
    let staged = match detect_payload(&head[..read], file_name) {
        Payload::Zip => extract_zip(temp, stage, dir, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::RawMod => vec![install_raw(temp, stage, dir, file_name, progress)?],
        Payload::SevenZip => {
            return Err("This file is a .7z archive, which is not supported yet. Extract it manually into the mods folder.".to_string());
        }
        Payload::Rar => super::unrar::extract_rar(temp, stage, dir, MAX_ENTRY_BYTES, MAX_EXTRACT_BYTES, progress)?,
        Payload::Unknown => return Err("This is not a mod file or archive (.fbmod, .fbcollection, .zip, or .rar).".to_string()),
    };
    move_into(&staged, dir)
}

// Copies an .fbmod or .fbcollection into the staging folder; refused when `dir` already has that name.
fn install_raw(temp: &Path, stage: &Path, dir: &Path, file_name: &str, progress: &mut dyn FnMut(u64, u64)) -> Result<PathBuf, String> {
    refuse_taken(dir, file_name)?;
    let target = stage.join(file_name);
    let mut out = create_mod_file(&target)?;
    let total = fs::metadata(temp).map(|meta| meta.len()).unwrap_or(0);
    File::open(temp)
        .and_then(|mut source| copy_counted(&mut source, &mut out, &mut |written| progress(written, total)))
        .map_err(|error| format!("Could not install {}: {error}", target.display()))?;
    Ok(target)
}

// Moves staged files into `dir`, refusing any name already there; a failed move takes back the files already moved.
fn move_into(files: &[PathBuf], dir: &Path) -> Result<Vec<PathBuf>, String> {
    let targets: Vec<PathBuf> = files.iter().map(|file| dir.join(file.file_name().unwrap_or_default())).collect();
    if let Some(taken) = targets.iter().find(|target| target.exists()) {
        return Err(already_installed(taken));
    }
    let mut moved = Vec::with_capacity(targets.len());
    for (from, to) in files.iter().zip(&targets) {
        if let Err(error) = fs::rename(from, to) {
            for path in &moved {
                let _ = fs::remove_file(path);
            }
            return Err(format!("Could not install {}: {error}", to.display()));
        }
        moved.push(to.clone());
    }
    Ok(moved)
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

    #[test]
    fn zip_extracts_only_mod_files_flat() {
        let dir = temp_dir("zip");
        let zip_path = dir.join("in.zip");
        {
            let mut writer = zip::ZipWriter::new(File::create(&zip_path).unwrap());
            let options = zip::write::SimpleFileOptions::default();
            writer.start_file("pack/One.fbmod", options).unwrap();
            writer.write_all(b"one").unwrap();
            writer.start_file("readme.txt", options).unwrap();
            writer.write_all(b"hi").unwrap();
            writer.start_file("../escape.fbcollection", options).unwrap();
            writer.write_all(b"two").unwrap();
            writer.finish().unwrap();
        }
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let installed = install_file(&zip_path, &out, "in.zip", &mut |_, _| {}).unwrap();
        assert_eq!(installed.len(), 1);
        assert_eq!(fs::read(out.join("One.fbmod")).unwrap(), b"one");
        assert!(!out.join("readme.txt").exists());
        let _ = fs::remove_dir_all(&dir);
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

    // Only https Nexus download hosts are accepted.
    // An import never replaces a mod file already in the folder, and leaves that file as it was.
    #[test]
    fn installs_never_overwrite_an_existing_mod_file() {
        let dir = temp_dir("existing");
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("Cool.fbmod"), b"trusted").unwrap();
        let src = dir.join("src.part");
        fs::write(&src, b"Frosty-other").unwrap();
        assert!(install_file(&src, &out, "Cool.fbmod", &mut |_, _| {}).unwrap_err().contains("already in the mods folder"));
        let zip_path = dir.join("in.zip");
        write_zip(&zip_path, &[("New.fbmod", b"new"), ("pack/Cool.fbmod", b"swapped")]);
        assert!(install_file(&zip_path, &out, "in.zip", &mut |_, _| {}).unwrap_err().contains("Cool.fbmod"));
        assert_eq!(fs::read(out.join("Cool.fbmod")).unwrap(), b"trusted");
        assert!(!out.join("New.fbmod").exists(), "a refused archive left part of its files behind");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 1, "an install left its staging folder behind");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn raw_mod_is_copied_and_7z_rejected() {
        let dir = temp_dir("raw");
        let src = dir.join("src.part");
        fs::write(&src, b"Frosty-bytes").unwrap();
        let out = dir.join("mods");
        fs::create_dir_all(&out).unwrap();
        let installed = install_file(&src, &out, "Cool.fbmod", &mut |_, _| {}).unwrap();
        assert_eq!(installed, vec![out.join("Cool.fbmod")]);
        fs::write(&src, b"7z\xBC\xAF\x27\x1C....").unwrap();
        assert!(install_file(&src, &out, "x.7z", &mut |_, _| {}).unwrap_err().contains(".7z"));
        fs::write(&src, b"Rar!\x1a\x07\x00not-an-archive").unwrap();
        let rar = install_file(&src, &out, "x.rar", &mut |_, _| {}).unwrap_err();
        assert!(!rar.contains("not supported yet"), "{rar}");
        let _ = fs::remove_dir_all(&dir);
    }
}
