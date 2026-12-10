//! The battle rig's after-battle hand-off check: a stand-in map window in this process, and the app's own `bf2_window`
//! present and hand-off steps run against a live Battlefront, read back as who holds the foreground afterwards.
use std::ptr::null_mut;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetForegroundWindow, GetMessageW,
    GetWindowThreadProcessId, IsIconic, MSG, PostThreadMessageW, RegisterClassW, SW_SHOW, SetForegroundWindow, ShowWindow,
    TranslateMessage, WM_QUIT, WNDCLASSW, WS_OVERLAPPEDWINDOW, WS_VISIBLE,
};

use crate::bf2_window;

/// How long each foreground change may take to land.
const SETTLE: Duration = Duration::from_secs(10);
/// How often the foreground is read while it settles.
const POLL: Duration = Duration::from_millis(100);

/// Where the foreground ended up after one hand-off.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandOffOutcome {
    /// The game held the foreground before the hand-off (the case the app's hand-off must pass on).
    pub game_was_in_front: bool,
    /// The game window is minimized afterwards.
    pub game_minimized: bool,
    /// Who holds the foreground afterwards: "map", "other" (another app's stand-in), "game", or "elsewhere".
    pub foreground: &'static str,
}

/// Both hand-off cases: from a game in front (the foreground goes to the map) and from a game behind another app (the
/// foreground stays with that app).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandOffReport {
    pub from_front: HandOffOutcome,
    pub from_behind: HandOffOutcome,
}

/// Two top-level windows of this process on their own message thread: the map, and another app the player moved to.
struct StandIns {
    map: HWND,
    other: HWND,
    thread_id: u32,
}

/// Runs both hand-off cases on Battlefront `pid`, as the app does after a battle, and reports where the foreground went.
pub fn check(pid: u32) -> Result<HandOffReport, String> {
    let windows = StandIns::open()?;
    bf2_window::start(pid, Arc::new(|_| {}))?;
    let report = run_cases(pid, &windows);
    bf2_window::stop();
    windows.close();
    report
}

/// Presents the game from the map, then hands it off once with the game in front and once with another app in front.
fn run_cases(pid: u32, windows: &StandIns) -> Result<HandOffReport, String> {
    let game = present_game(pid, windows)?;
    let from_front = hand_off(game, windows);
    present_game(pid, windows)?;
    force_foreground(windows.other);
    wait_for(|| foreground_is(windows.other));
    let from_behind = hand_off(game, windows);
    Ok(HandOffReport { from_front, from_behind })
}

/// Gives the map the foreground, then brings the game forward through `bf2_window::present` as the app does at battle
/// start; returns the game window that took the foreground.
fn present_game(pid: u32, windows: &StandIns) -> Result<HWND, String> {
    force_foreground(windows.map);
    if !wait_for(|| foreground_is(windows.map)) {
        return Err("the stand-in map window did not get the foreground".to_string());
    }
    bf2_window::present();
    if !wait_for(|| foreground_pid() == pid) {
        return Err(format!("Battlefront ({pid}) did not come to the front when presented"));
    }
    Ok(unsafe { GetForegroundWindow() })
}

/// Runs the app's after-battle hand-off to the map and reads where the foreground settled.
fn hand_off(game: HWND, windows: &StandIns) -> HandOffOutcome {
    let game_was_in_front = foreground_is(game);
    bf2_window::hand_off(windows.map as isize);
    wait_for(|| unsafe { IsIconic(game) != 0 });
    // The activation that follows a minimize lands a moment later.
    wait_for(|| !foreground_is(game) && !unsafe { GetForegroundWindow() }.is_null());
    let foreground = unsafe { GetForegroundWindow() };
    HandOffOutcome {
        game_was_in_front,
        game_minimized: unsafe { IsIconic(game) != 0 },
        foreground: if foreground == windows.map {
            "map"
        } else if foreground == windows.other {
            "other"
        } else if foreground == game {
            "game"
        } else {
            "elsewhere"
        },
    }
}

/// True once `ready` holds; false after `SETTLE`.
fn wait_for(ready: impl Fn() -> bool) -> bool {
    let start = Instant::now();
    while !ready() {
        if start.elapsed() > SETTLE {
            return false;
        }
        thread::sleep(POLL);
    }
    true
}

/// True while `hwnd` is the foreground window.
fn foreground_is(hwnd: HWND) -> bool {
    unsafe { GetForegroundWindow() == hwnd }
}

/// The process that owns the foreground window, or 0.
fn foreground_pid() -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
    pid
}

/// Takes the foreground for a stand-in from whatever app holds it (a test console has no input of its own to earn it).
fn force_foreground(hwnd: HWND) {
    unsafe {
        let me = GetCurrentThreadId();
        let front = GetWindowThreadProcessId(GetForegroundWindow(), null_mut());
        let target = GetWindowThreadProcessId(hwnd, null_mut());
        for thread in [front, target] {
            if thread != 0 && thread != me {
                AttachThreadInput(me, thread, 1);
            }
        }
        ShowWindow(hwnd, SW_SHOW);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        for thread in [front, target] {
            if thread != 0 && thread != me {
                AttachThreadInput(me, thread, 0);
            }
        }
    }
}

/// Default handling for the stand-ins' messages.
unsafe extern "system" fn stand_in_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
}

/// A NUL-terminated UTF-16 string.
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

impl StandIns {
    /// Creates both windows on a thread that pumps their messages, as a real window's thread does.
    fn open() -> Result<StandIns, String> {
        let (sender, receiver) = mpsc::channel::<Result<(isize, isize, u32), String>>();
        thread::spawn(move || {
            let created = unsafe { create_windows() };
            let ok = created.is_ok();
            let _ = sender.send(created);
            if ok {
                pump_messages();
            }
        });
        let (map, other, thread_id) = receiver.recv().map_err(|error| error.to_string())??;
        Ok(StandIns { map: map as HWND, other: other as HWND, thread_id })
    }

    /// Destroys both windows and ends their thread.
    fn close(self) {
        unsafe {
            DestroyWindow(self.map);
            DestroyWindow(self.other);
            PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
        }
    }
}

/// Registers the stand-in class and opens the map and the other app's window; returns both hwnds and this thread's id.
unsafe fn create_windows() -> Result<(isize, isize, u32), String> {
    let class = wide("GcRigHandOffStandIn");
    unsafe {
        let instance = GetModuleHandleW(null_mut());
        let mut window_class: WNDCLASSW = std::mem::zeroed();
        window_class.lpfnWndProc = Some(stand_in_proc);
        window_class.hInstance = instance;
        window_class.lpszClassName = class.as_ptr();
        RegisterClassW(&window_class);
        let open = |title: &str, x: i32| {
            let title = wide(title);
            CreateWindowExW(0, class.as_ptr(), title.as_ptr(), WS_OVERLAPPEDWINDOW | WS_VISIBLE, x, 80, 360, 240, null_mut(), null_mut(), instance, null_mut())
        };
        let map = open("GC rig stand-in map", 80);
        let other = open("GC rig stand-in other app", 480);
        if map.is_null() || other.is_null() {
            return Err("could not open the stand-in windows".to_string());
        }
        Ok((map as isize, other as isize, GetCurrentThreadId()))
    }
}

/// Pumps this thread's messages until WM_QUIT.
fn pump_messages() {
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}
