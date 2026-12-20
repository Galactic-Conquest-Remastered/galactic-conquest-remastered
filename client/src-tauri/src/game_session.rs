// One running Battlefront II session: the game process and its kyber_cli. The map lives in our window.
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use tauri::{AppHandle, Emitter};
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Threading::{
    BELOW_NORMAL_PRIORITY_CLASS, GetExitCodeProcess, INFINITE, NORMAL_PRIORITY_CLASS, OpenProcess,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    SetPriorityClass, TerminateProcess, WaitForSingleObject,
};

use crate::bf2_window;
use crate::kyber_cli;

// Event the main window hears when the game process is gone.
pub const CLOSED_EVENT: &str = "bf2-closed";
// Event the main window hears when Battlefront gains (true) or loses (false) the foreground.
pub const FRONT_EVENT: &str = "battlefront-in-front";

struct Session {
    pid: u32,
    process: isize,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

// Ties a freshly started game to a background park and a process watcher.
pub fn begin(app: &AppHandle, pid: u32) -> Result<(), String> {
    if current_pid() == Some(pid) {
        return Ok(());
    }
    replace_previous();
    let process = unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_TERMINATE | PROCESS_SET_INFORMATION,
            0,
            pid,
        )
    };
    if process.is_null() {
        return Err(format!("Could not open the Battlefront process ({pid})."));
    }
    *lock() = Some(Session {
        pid,
        process: process as isize,
    });
    spawn_watcher(app.clone(), pid)?;
    let notify = app.clone();
    bf2_window::start(
        pid,
        Arc::new(move |front| {
            crate::app_log::info("bf2", if front { "Battlefront is in front of the map" } else { "Battlefront left the front" });
            if front {
                set_background_priority(false);
                kyber_cli::set_parked_throttle_async(false);
            } else if kyber_cli::is_parked_idle() {
                set_background_priority(true);
                kyber_cli::set_parked_throttle_async(true);
            }
            let _ = notify.emit_to("main", FRONT_EVENT, front);
        }),
    )
}

// Lowers or restores the tracked Battlefront process priority so a parked game does not starve the map.
pub fn set_background_priority(background: bool) {
    let guard = lock();
    let Some(session) = guard.as_ref() else {
        return;
    };
    let class = if background {
        BELOW_NORMAL_PRIORITY_CLASS
    } else {
        NORMAL_PRIORITY_CLASS
    };
    unsafe {
        SetPriorityClass(session.process as _, class);
    }
}

// Returns the tracked Battlefront pid when the process is still alive.
pub fn current_pid() -> Option<u32> {
    let guard = lock();
    let session = guard.as_ref()?;
    let wait = unsafe { WaitForSingleObject(session.process as _, 0) };
    if wait == 0 {
        None
    } else {
        Some(session.pid)
    }
}

// Kills the game and tears the session down, and cancels a boot still in flight so it never parks a game for a
// campaign that is gone. Safe to call with no session.
pub fn kill(app: &AppHandle) {
    kyber_cli::cancel_boots();
    let had_session = lock().as_ref().map(|session| terminate_and_wait(session.process)).is_some();
    end(app, None);
    if !had_session {
        kyber_cli::stop();
    }
}

// Drops the parked game before a relaunch replaces it, so its exit watcher can no longer stop the new boot.
pub fn retire() {
    replace_previous();
}

// App is quitting: kill the game and the CLI without touching windows.
// The game must be gone before Origin (kyber_cli) is stopped, or Origin's "being terminated" dialog holds it open.
pub fn shutdown() {
    bf2_window::stop();
    if let Some(session) = lock().take() {
        terminate_and_wait(session.process);
        unsafe {
            CloseHandle(session.process as _);
        }
    }
    kyber_cli::stop();
}

// Kills the game and waits briefly for it to exit, so Origin is never stopped while the game still runs.
fn terminate_and_wait(process: isize) {
    unsafe {
        TerminateProcess(process as _, 1);
        WaitForSingleObject(process as _, 5000);
    }
}

// Drops a stale session before a relaunch, without notifying the window or touching the new kyber_cli.
fn replace_previous() {
    let Some(session) = lock().take() else {
        return;
    };
    bf2_window::stop();
    unsafe {
        TerminateProcess(session.process as _, 1);
        CloseHandle(session.process as _);
    }
}

// Locks the session state, surviving a poisoned lock.
fn lock() -> MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Clears the session (only if it is still `pid`, when given) and tells the main window.
fn end(app: &AppHandle, pid: Option<u32>) {
    let session = {
        let mut guard = lock();
        match (guard.as_ref(), pid) {
            (None, _) => return,
            (Some(current), Some(pid)) if current.pid != pid => return,
            _ => guard.take(),
        }
    };
    let Some(session) = session else {
        return;
    };
    bf2_window::stop();
    unsafe {
        CloseHandle(session.process as _);
    }
    kyber_cli::stop();
    let _ = app.emit_to("main", CLOSED_EVENT, ());
}

// Waits on its own process handle so the session handle can be closed independently; logs the exit code, so a crash
// (an NTSTATUS such as 0xC0000005) tells apart from a normal quit or our own kill (code 1).
fn spawn_watcher(app: AppHandle, pid: u32) -> Result<(), String> {
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return Err(format!("Could not watch the Battlefront process ({pid})."));
    }
    let handle = handle as isize;
    thread::spawn(move || {
        unsafe {
            WaitForSingleObject(handle as _, INFINITE);
            let mut code = 0u32;
            let read = GetExitCodeProcess(handle as _, &mut code) != 0;
            CloseHandle(handle as _);
            let code = if read { format!("{code:#010X}") } else { "unknown".to_string() };
            crate::app_log::info("bf2", &format!("Battlefront exited (pid {pid}, exit code {code})"));
        }
        end(&app, Some(pid));
    });
    Ok(())
}
