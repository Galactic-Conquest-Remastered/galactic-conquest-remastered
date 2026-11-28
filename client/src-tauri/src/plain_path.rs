//! Turns Windows verbatim paths (`\\?\C:\...`) into plain ones, which child programs like kyber_cli accept.
use std::path::{Path, PathBuf};

/// Verbatim prefix of a local path.
const VERBATIM: &str = r"\\?\";

/// Verbatim prefix of a network share path.
const VERBATIM_UNC: &str = r"\\?\UNC\";

/// The same path without a verbatim prefix: `\\?\C:\x` becomes `C:\x`, `\\?\UNC\host\share` becomes `\\host\share`.
pub fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(VERBATIM_UNC) {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(VERBATIM) {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_local_and_share_prefixes_and_keeps_plain_paths() {
        assert_eq!(plain(Path::new(r"\\?\C:\Users\x\App")), PathBuf::from(r"C:\Users\x\App"));
        assert_eq!(plain(Path::new(r"\\?\UNC\host\share\App")), PathBuf::from(r"\\host\share\App"));
        assert_eq!(plain(Path::new(r"C:\Users\x\App")), PathBuf::from(r"C:\Users\x\App"));
    }
}
