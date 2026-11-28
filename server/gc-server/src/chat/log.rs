//! The chat log on disk: one JSON entry per line, appended off the actor's thread and trimmed on load.

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use anyhow::Context as _;
use tokio::sync::mpsc;
use tracing::{error, warn};

use super::Entry;
use crate::store::write_atomic;

/// A log longer than this many lines is cut back when the campaign loads, so the file stays bounded
/// over a long campaign. Raising it only costs disk and load time.
const TRIM_AT: usize = 5000;
/// Lines a trimmed log keeps. Far more than a client is ever sent, so trimming loses nobody's view.
const TRIM_TO: usize = 1000;

/// Appends entries to one campaign's chat file.
#[derive(Debug)]
pub struct ChatLog {
    lines: mpsc::UnboundedSender<Vec<u8>>,
    task: tokio::task::JoinHandle<()>,
}

impl ChatLog {
    /// Reads the saved entries, trims a long file or ends a torn last line, and starts the appender;
    /// returns the log and the entries.
    ///
    /// # Errors
    /// Fails when the file exists but cannot be read, trimmed, or ended.
    pub fn open(path: PathBuf) -> anyhow::Result<(Self, Vec<Entry>)> {
        let (mut entries, torn) = read(&path)?;
        if entries.len() > TRIM_AT {
            entries.drain(..entries.len() - TRIM_TO);
            write_atomic(&path, &encode_all(&entries)).context("Could not trim the chat log")?;
        } else if torn {
            append(&path, b"\n").context("Could not end the chat log's last line")?;
        }
        let (lines, pending) = mpsc::unbounded_channel();
        let kept = entries.iter().filter_map(|entry| encode(entry).ok()).collect();
        let task = tokio::spawn(append_all(path, pending, kept));
        Ok((Self { lines, task }, entries))
    }

    /// Queues one entry for the file.
    pub fn append(&self, entry: &Entry) {
        match encode(entry) {
            Ok(line) => {
                let _ = self.lines.send(line);
            }
            Err(err) => warn!(error = %err, "chat.log.encode.failed"),
        }
    }

    /// Writes whatever is queued and stops.
    pub async fn finish(self) {
        drop(self.lines);
        if let Err(err) = self.task.await {
            error!(error = %err, "chat.log.writer.failed");
        }
    }
}

/// Every readable entry in the file, oldest first, and whether the last line lacks its newline (a write
/// cut short). Lines that are not entries, including bytes that are not UTF-8, are skipped.
fn read(path: &Path) -> anyhow::Result<(Vec<Entry>, bool)> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok((Vec::new(), false)),
        Err(err) => return Err(err).with_context(|| format!("Could not read {}", path.display())),
    };
    let torn = bytes.last().is_some_and(|byte| *byte != b'\n');
    let mut entries = Vec::new();
    for raw in bytes.split(|byte| *byte == b'\n') {
        let line = String::from_utf8_lossy(raw);
        match serde_json::from_str(&line) {
            Ok(entry) => entries.push(entry),
            Err(_) if line.trim().is_empty() => {}
            Err(err) => warn!(error = %err, "chat.log.line.skipped"),
        }
    }
    Ok((entries, torn))
}

/// One entry as a JSON line.
fn encode(entry: &Entry) -> serde_json::Result<Vec<u8>> {
    let mut line = serde_json::to_vec(entry)?;
    line.push(b'\n');
    Ok(line)
}

/// Every entry as JSON lines; an entry that cannot be encoded is left out.
fn encode_all(entries: &[Entry]) -> Vec<u8> {
    entries.iter().filter_map(|entry| encode(entry).ok()).flatten().collect()
}

/// Appends queued lines until the sender is dropped, batching whatever is waiting. `kept` starts as the file's
/// lines; once the file passes [`TRIM_AT`] lines it is rewritten with the newest [`TRIM_TO`], while running.
async fn append_all(path: PathBuf, mut pending: mpsc::UnboundedReceiver<Vec<u8>>, mut kept: std::collections::VecDeque<Vec<u8>>) {
    while let Some(first) = pending.recv().await {
        let mut lines = vec![first];
        while let Ok(more) = pending.try_recv() {
            lines.push(more);
        }
        let batch: Vec<u8> = lines.iter().flatten().copied().collect();
        kept.extend(lines);
        let trim = kept.len() > TRIM_AT;
        if trim {
            kept.drain(..kept.len() - TRIM_TO);
        }
        let target = path.clone();
        let whole: Option<Vec<u8>> = trim.then(|| kept.iter().flatten().copied().collect());
        let written = tokio::task::spawn_blocking(move || match whole {
            Some(bytes) => write_atomic(&target, &bytes).context("Could not trim the chat log"),
            None => append(&target, &batch),
        });
        match written.await {
            Ok(Ok(())) => {}
            Ok(Err(err)) => error!(error = %format_args!("{err:#}"), "chat.log.append.failed"),
            Err(err) => error!(error = %err, "chat.log.append.panicked"),
        }
    }
}

/// Appends bytes to the file, creating it and its folder when missing.
fn append(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).with_context(|| format!("Could not create {}", dir.display()))?;
    }
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path).with_context(|| format!("Could not open {}", path.display()))?;
    file.write_all(bytes)?;
    file.flush()?;
    Ok(())
}
