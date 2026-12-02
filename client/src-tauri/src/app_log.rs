//! App log file: timestamped lines from the shell and the web page, for debugging installed builds.
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// Largest log before it is moved to `app.log.1` and a fresh one starts.
const MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Open log file and its path, once `init` ran.
static LOG: OnceLock<Mutex<LogFile>> = OnceLock::new();

/// The open file and where it lives.
struct LogFile {
    path: PathBuf,
    file: Option<File>,
}

/// Severity of one log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Normal progress.
    Info,
    /// Something odd that did not stop the app.
    Warn,
    /// A failure the user sees or should know about.
    Error,
}

impl Level {
    /// Upper-case label written in each line.
    fn label(self) -> &'static str {
        match self {
            Level::Info => "INFO",
            Level::Warn => "WARN",
            Level::Error => "ERROR",
        }
    }

    /// Reads a level name from the web page; anything unknown is info.
    pub fn parse(name: &str) -> Level {
        match name.to_ascii_lowercase().as_str() {
            "error" => Level::Error,
            "warn" | "warning" => Level::Warn,
            _ => Level::Info,
        }
    }
}

/// Opens `<dir>/app.log` for appending, rotating a large one, and logs panics into it.
pub fn init(dir: &Path) {
    let path = dir.join("app.log");
    let file = fs::create_dir_all(dir).ok().and_then(|()| open(&path));
    if LOG.set(Mutex::new(LogFile { path, file })).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write(Level::Error, "panic", &info.to_string());
        previous(info);
    }));
}

/// Writes one line: UTC time, level, area, and the message (newlines folded).
pub fn write(level: Level, area: &str, message: &str) {
    let Some(log) = LOG.get() else {
        return;
    };
    let Ok(mut log) = log.lock() else {
        return;
    };
    rotate_if_large(&mut log);
    let line = format!("{} {} [{area}] {}\n", timestamp(), level.label(), message.replace(['\r', '\n'], " | "));
    if let Some(file) = log.file.as_mut() {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
}

/// Writes an info line.
pub fn info(area: &str, message: &str) {
    write(Level::Info, area, message);
}

/// Writes a warning line.
pub fn warn(area: &str, message: &str) {
    write(Level::Warn, area, message);
}

/// Writes an error line.
pub fn error(area: &str, message: &str) {
    write(Level::Error, area, message);
}

/// Opens the log for appending.
fn open(path: &Path) -> Option<File> {
    OpenOptions::new().create(true).append(true).open(path).ok()
}

/// Moves a log past `MAX_BYTES` to `app.log.1` and reopens a fresh file.
fn rotate_if_large(log: &mut LogFile) {
    let large = fs::metadata(&log.path).map(|meta| meta.len() > MAX_BYTES).unwrap_or(false);
    if !large {
        return;
    }
    log.file = None;
    let _ = fs::rename(&log.path, log.path.with_extension("log.1"));
    log.file = open(&log.path);
}

/// Current UTC time as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
fn timestamp() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    format_utc(now.as_secs(), now.subsec_millis())
}

/// Formats Unix seconds and milliseconds as a UTC ISO 8601 time.
fn format_utc(secs: u64, millis: u32) -> String {
    let days = i64::try_from(secs / 86_400).unwrap_or(0);
    let rest = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// Days since 1970-01-01 to a proleptic Gregorian (year, month, day) (Howard Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, u32::try_from(month).unwrap_or(1), u32::try_from(day).unwrap_or(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_known_times_in_utc() {
        assert_eq!(format_utc(0, 0), "1970-01-01T00:00:00.000Z");
        assert_eq!(format_utc(951_782_400, 5), "2000-02-29T00:00:00.005Z");
        assert_eq!(format_utc(1_795_388_212, 173), "2026-11-22T22:56:52.173Z");
    }

    #[test]
    fn reads_level_names_from_the_page() {
        assert_eq!(Level::parse("ERROR"), Level::Error);
        assert_eq!(Level::parse("warning"), Level::Warn);
        assert_eq!(Level::parse("debug"), Level::Info);
    }
}
