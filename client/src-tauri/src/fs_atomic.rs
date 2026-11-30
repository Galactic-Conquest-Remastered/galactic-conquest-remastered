// Writes files through a temp file beside them, so a crash never leaves one half written.
use std::fs;
use std::path::Path;

// Writes `bytes` to a temp file beside `path` and renames it over the target.
pub fn write_replacing(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temp = path.with_extension(format!("tmp-{}", std::process::id()));
    fs::write(&temp, bytes)?;
    fs::rename(&temp, path).inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}
