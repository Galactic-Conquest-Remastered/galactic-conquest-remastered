// Mod Manager Download (nxm://) is not supported: a click in the Nexus window says to use Manual Download instead, and
// the system nxm:// handler an earlier version registered is handed back.
use tauri::AppHandle;

use super::nexus_download;
use super::nexus_hosts::NxmLink;

/// Shown when the player clicks Mod Manager Download in the Nexus window.
pub const UNSUPPORTED: &str = "Mod Manager Download doesn't work. Use Manual Download.";

/// Reports a Mod Manager Download click as a failed download, so the toolbar and the Browse tab say what to do.
pub fn refuse(app: &AppHandle, link: Option<NxmLink>) {
    let (mod_id, file_id) = link.map_or((0, 0), |link| (link.mod_id, link.file_id));
    nexus_download::report_failure(app, mod_id, file_id, UNSUPPORTED);
}

/// Removes the per-user nxm:// handler when it still opens this app, so the player's own mod manager gets its links
/// back. Another app's handler is left alone.
#[cfg(windows)]
pub fn release_scheme() {
    const KEY: &str = r"Software\Classes\nxm";
    let registry = windows_registry::CURRENT_USER;
    let Ok(command) = registry.open(format!(r"{KEY}\shell\open\command")).and_then(|key| key.get_string("")) else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else { return };
    if opens_exe(&command, &exe.to_string_lossy()) {
        match registry.remove_tree(KEY) {
            Ok(()) => crate::app_log::info("nexus", "removed the nxm:// handler an earlier version registered"),
            Err(error) => crate::app_log::error("nexus", &format!("could not remove the old nxm:// handler: {error}")),
        }
    }
}

/// Non-Windows builds never registered a handler.
#[cfg(not(windows))]
pub fn release_scheme() {}

// True when a registry open command runs this executable.
fn opens_exe(command: &str, exe: &str) -> bool {
    command.to_lowercase().contains(&exe.to_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_handler_for_this_exe_counts_as_ours() {
        let exe = r"C:\Users\a\AppData\Local\Galactic Conquest Remastered\app.exe";
        assert!(opens_exe(&format!("\"{}\" \"%1\"", exe.to_uppercase()), exe));
        assert!(!opens_exe(r#""C:\Program Files\Black Tree Gaming Ltd\Vortex\Vortex.exe" -d "%1""#, exe));
    }
}
