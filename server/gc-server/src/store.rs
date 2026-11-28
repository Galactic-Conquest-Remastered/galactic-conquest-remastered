//! On-disk state: atomic JSON files, the versioned campaign save, and a background writer.

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use anyhow::{Context, bail};
use gc_domain::Campaign;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tracing::error;

use crate::seats::Seats;

/// Version stamped on every campaign save; a save with another version is refused.
pub const SCHEMA_VERSION: u32 = 1;

/// Writes `bytes` to `path` through a temporary file and a rename, so readers never see half a file.
///
/// # Errors
/// Fails when the folder cannot be created or the file cannot be written.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let dir = path.parent().context("file has no folder")?;
    fs::create_dir_all(dir).with_context(|| format!("Could not create {}", dir.display()))?;
    let temp = path.with_extension("tmp");
    {
        let mut file = fs::File::create(&temp).with_context(|| format!("Could not write {}", temp.display()))?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    restrict(&temp);
    fs::rename(&temp, path).with_context(|| format!("Could not replace {}", path.display()))
}

/// Writes a value as pretty JSON with a trailing newline.
///
/// # Errors
/// Fails when the value cannot be encoded or written.
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> anyhow::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value)?;
    bytes.push(b'\n');
    write_atomic(path, &bytes)
}

/// Reads a JSON file; `None` when it does not exist.
///
/// # Errors
/// Fails when the file exists but cannot be read or parsed.
pub fn read_json<T: DeserializeOwned>(path: &Path) -> anyhow::Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).with_context(|| format!("{} is not valid", path.display())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).with_context(|| format!("Could not read {}", path.display())),
    }
}

/// Limits a secret file to its owner where the platform supports it. On Windows the file inherits the owner-only
/// access that [`restrict_dir`] puts on the data folder.
fn restrict(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if let Err(err) = fs::set_permissions(path, fs::Permissions::from_mode(0o600)) {
            error!(path = %path.display(), error = %err, "store.restrict.failed");
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Limits the data folder, and so every save, auth file and key inside it, to the current user (and SYSTEM on
/// Windows). Logs and carries on when the platform refuses.
pub fn restrict_dir(dir: &Path) {
    if let Err(err) = owner_only_dir(dir) {
        error!(path = %dir.display(), error = %err, "store.restrict_dir.failed");
    }
}

/// Unix: `0700` on the folder.
#[cfg(unix)]
fn owner_only_dir(dir: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).context("chmod failed")
}

/// Windows: replaces the folder's access list with full control for the current user and SYSTEM only, inherited by
/// everything inside. Uses the system `icacls` tool, because this workspace forbids the unsafe Win32 calls.
#[cfg(windows)]
fn owner_only_dir(dir: &Path) -> anyhow::Result<()> {
    let grant = |sid: &str| format!("*{sid}:(OI)(CI)F");
    let user = current_user_sid()?;
    let output = windows_tool("icacls")
        .arg(dir)
        .args(["/inheritance:r", "/grant:r", &grant(&user), &grant(SYSTEM_SID), "/q"])
        .output()
        .context("Could not run icacls")?;
    if !output.status.success() {
        bail!("icacls failed: {}", String::from_utf8_lossy(&output.stderr).trim());
    }
    Ok(())
}

/// Any other platform: nothing to do.
#[cfg(not(any(unix, windows)))]
fn owner_only_dir(_dir: &Path) -> anyhow::Result<()> {
    Ok(())
}

/// The well-known SID of the Windows `SYSTEM` account.
#[cfg(windows)]
const SYSTEM_SID: &str = "S-1-5-18";

/// The SID of the user this process runs as, read from `whoami /user`.
#[cfg(windows)]
fn current_user_sid() -> anyhow::Result<String> {
    let output = windows_tool("whoami").args(["/user", "/fo", "csv", "/nh"]).output().context("Could not run whoami")?;
    parse_whoami_sid(&String::from_utf8_lossy(&output.stdout)).context("whoami printed no user SID")
}

/// The SID from a `whoami /user /fo csv /nh` line (`"domain\user","S-1-5-21-..."`).
#[cfg(any(windows, test))]
fn parse_whoami_sid(text: &str) -> Option<String> {
    let sid = text.trim().rsplit(',').next()?.trim().trim_matches('"');
    let valid = sid.starts_with("S-1-") && sid.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'S');
    valid.then(|| sid.to_owned())
}

/// A tool from `System32` by full path (never from `PATH`), with no console window.
#[cfg(windows)]
fn windows_tool(name: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt as _;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let root = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
    let mut command = std::process::Command::new(root.join("System32").join(format!("{name}.exe")));
    command.creation_flags(CREATE_NO_WINDOW).stdin(std::process::Stdio::null());
    command
}

/// Everything saved for one campaign.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Save {
    /// Format version.
    pub schema_version: u32,
    /// Bumped on every change; clients compare it to drop stale frames.
    pub version: u64,
    /// The rules state.
    pub campaign: Campaign,
    /// Seat credentials, stored hashed.
    pub seats: Seats,
}

/// The folder of one campaign's files.
#[derive(Debug, Clone)]
pub struct CampaignDir(PathBuf);

impl CampaignDir {
    /// `<dataDir>/campaigns/<id>`.
    #[must_use]
    pub fn new(data_dir: &Path, id: &str) -> Self {
        Self(data_dir.join("campaigns").join(id))
    }

    /// The save file.
    #[must_use]
    pub fn state(&self) -> PathBuf {
        self.0.join("state.json")
    }

    /// The chat log, one JSON entry per line.
    #[must_use]
    pub fn chat(&self) -> PathBuf {
        self.0.join("chat.jsonl")
    }

    /// The folder itself.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.0
    }

    /// Loads the save, refusing other schema versions.
    ///
    /// # Errors
    /// Fails when the file is unreadable, invalid, or from another version.
    pub fn load(&self) -> anyhow::Result<Option<Save>> {
        let Some(raw) = read_json::<serde_json::Value>(&self.state())? else {
            return Ok(None);
        };
        let version = raw.get("schemaVersion").and_then(serde_json::Value::as_u64);
        if version != Some(u64::from(SCHEMA_VERSION)) {
            bail!("{} has schema version {version:?}; this server reads {SCHEMA_VERSION}", self.state().display());
        }
        serde_json::from_value(raw).map(Some).with_context(|| format!("{} is not valid", self.state().display()))
    }
}

/// Ids of every saved campaign under `data_dir`, sorted.
///
/// # Errors
/// Fails when the campaigns folder exists but cannot be listed.
pub fn saved_campaigns(data_dir: &Path) -> anyhow::Result<Vec<String>> {
    let root = data_dir.join("campaigns");
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err).context("Could not list saved campaigns"),
    };
    let mut ids: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().join("state.json").is_file())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|id| crate::ids::is_campaign_id(id))
        .collect();
    ids.sort();
    Ok(ids)
}

/// The id among `ids` whose save file was written last; ties and unreadable times fall back to id order.
#[must_use]
pub fn latest_saved(data_dir: &Path, ids: &[String]) -> Option<String> {
    let written = |id: &String| fs::metadata(CampaignDir::new(data_dir, id).state()).and_then(|meta| meta.modified()).ok();
    ids.iter().max_by(|a, b| written(a).cmp(&written(b)).then_with(|| b.cmp(a))).cloned()
}

/// How long a failed save waits before it is written again (a file locked by antivirus or OneDrive, a full disk).
const SAVE_RETRY: std::time::Duration = std::time::Duration::from_millis(500);

/// Writes one save off the actor's thread; returns the bytes when the write failed, so they are retried.
async fn write_off_thread(path: &Path, bytes: Vec<u8>) -> Option<Vec<u8>> {
    let target = path.to_path_buf();
    let copy = bytes.clone();
    match tokio::task::spawn_blocking(move || write_atomic(&target, &copy)).await {
        Ok(Ok(())) => None,
        Ok(Err(err)) => {
            error!(error = %format_args!("{err:#}"), "store.save.failed");
            Some(bytes)
        }
        Err(err) => {
            error!(error = %err, "store.save.panicked");
            Some(bytes)
        }
    }
}

/// Saves campaign snapshots off the actor's thread, keeping only the newest pending one and retrying a failed write.
#[derive(Debug)]
pub struct Saver {
    latest: watch::Sender<Option<Vec<u8>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Saver {
    /// Starts the writer for one save file.
    #[must_use]
    pub fn start(path: PathBuf) -> Self {
        let (latest, mut pending) = watch::channel(None::<Vec<u8>>);
        let task = tokio::spawn(async move {
            let mut unsaved: Option<Vec<u8>> = None;
            loop {
                if unsaved.is_some() {
                    tokio::select! {
                        changed = pending.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                        () = tokio::time::sleep(SAVE_RETRY) => {}
                    }
                } else if pending.changed().await.is_err() {
                    break;
                }
                if let Some(newer) = pending.borrow_and_update().clone() {
                    unsaved = Some(newer);
                }
                if let Some(bytes) = unsaved.take() {
                    unsaved = write_off_thread(&path, bytes).await;
                }
            }
            if let Some(bytes) = unsaved {
                let _ = write_off_thread(&path, bytes).await;
            }
        });
        Self { latest, task }
    }

    /// Queues a save; an older queued save is replaced.
    ///
    /// # Errors
    /// Fails when the save cannot be encoded.
    pub fn save(&self, save: &Save) -> anyhow::Result<()> {
        let mut bytes = serde_json::to_vec(save)?;
        bytes.push(b'\n');
        self.latest.send_replace(Some(bytes));
        Ok(())
    }

    /// Writes whatever is queued and stops.
    pub async fn finish(self) {
        drop(self.latest);
        if let Err(err) = self.task.await {
            error!(error = %err, "store.writer.failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_user_sid_is_read_from_whoami_csv() {
        assert_eq!(parse_whoami_sid(r#""pc\user","S-1-5-21-1-2-3-1001""#).as_deref(), Some("S-1-5-21-1-2-3-1001"));
        assert_eq!(parse_whoami_sid("\"pc\\user\",\"S-1-5-21-1-2-3-1001\"\r\n").as_deref(), Some("S-1-5-21-1-2-3-1001"));
        assert_eq!(parse_whoami_sid(""), None);
        assert_eq!(parse_whoami_sid(r#""pc\user","S-1-5-21 /grant Everyone""#), None);
    }

    /// Windows: after `restrict_dir`, the folder and a file written into it list only the user and SYSTEM.
    #[cfg(windows)]
    #[test]
    fn a_restricted_data_folder_grants_only_the_user_and_system() {
        let dir = tempfile::tempdir().unwrap();
        owner_only_dir(dir.path()).unwrap();
        let file = dir.path().join("auth").join("host.json");
        write_json(&file, &1u32).unwrap();
        for path in [dir.path(), file.as_path()] {
            let output = windows_tool("icacls").arg(path).output().unwrap();
            let listing = String::from_utf8_lossy(&output.stdout);
            assert_eq!(listing.lines().filter(|line| line.contains(":(")).count(), 2, "{listing}");
        }
    }

    #[test]
    fn atomic_writes_replace_and_reads_tolerate_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a/b.json");
        assert_eq!(read_json::<u32>(&path).unwrap(), None);
        write_json(&path, &1u32).unwrap();
        write_json(&path, &2u32).unwrap();
        assert_eq!(read_json::<u32>(&path).unwrap(), Some(2));
        assert!(!path.with_extension("tmp").exists());
    }

    #[test]
    fn saves_from_another_schema_version_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let campaign = CampaignDir::new(dir.path(), "abcd");
        write_json(&campaign.state(), &serde_json::json!({ "schemaVersion": 99 })).unwrap();
        assert!(campaign.load().is_err());
    }
}
