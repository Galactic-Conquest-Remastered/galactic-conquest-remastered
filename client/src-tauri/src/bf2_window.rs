// Tracks the Battlefront window. Lobby launch does not touch it.
// Parking and presenting are one-shot; a timer must not keep minimizing or focusing.
use std::mem::{size_of, zeroed};
use std::ptr::null_mut;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, EVENT_OBJECT_DESTROY, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, EnumWindows, GWL_EXSTYLE,
    GW_OWNER, GetClassNameW, GetForegroundWindow, GetMessageW, GetWindow, GetWindowLongPtrW,
    GetWindowPlacement, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
    IsWindow, IsWindowVisible, KillTimer, MSG, PostThreadMessageW, SW_RESTORE, SW_SHOW,
    SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE, SetForegroundWindow, SetTimer, SetWindowPlacement,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_MINIMIZE, SetWindowPos, ShowWindow, ShowWindowAsync, WINDOWPLACEMENT,
    WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    WM_QUIT, WM_TIMER, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

// How often to notice a game window that the destroy hook missed.
const SAFETY_TICK_MS: u32 = 250;
// Smaller than this, a visible Frostbite window is still the splash.
const MIN_GAME_AREA: i64 = 320 * 200;

// What to do the next time the real game window is on screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Intent {
    // Leave the game alone. Lobby launch stays here.
    Watch,
    // Minimize the real game window once.
    ParkOnce,
    // Bring the real game window forward once.
    PresentOnce,
    // Minimize the game once after a battle and hand the foreground to our window.
    HandOffOnce,
}

// One Win32 change, or nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowAction {
    None,
    Minimize,
    Raise,
    HandOff,
}

// Which top-level window a hwnd is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowRole {
    Ignore,
    // Title mentions the game, but the class is not Frostbite.
    Provisional,
    Game,
}

// Facts the chooser needs. No hwnd, so tests can build these.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowFacts {
    role: WindowRole,
    visible: bool,
    iconic: bool,
    area: i64,
    offscreen: bool,
}

/// Told whether Battlefront just became (true) or stopped being (false) the foreground window.
pub type FrontListener = Arc<dyn Fn(bool) + Send + Sync>;

struct Tracking {
    pid: u32,
    // Whether a window of `pid` is the foreground window, and who hears when that flips.
    in_front: bool,
    on_front: FrontListener,
    // Zero until the real game window exists. Replaced if that hwnd dies.
    game: isize,
    thread_id: u32,
    intent: Intent,
    // Hwnd the current intent was already applied to. Zero if not yet.
    applied_to: isize,
    // Our main window, which a hand-off gives the foreground to. Zero until a hand-off asks.
    map: isize,
}

static TRACKING: Mutex<Option<Tracking>> = Mutex::new(None);

// Tracks `pid` without minimizing or focusing its window; `on_front` hears when it gains or loses the foreground.
pub fn start(pid: u32, on_front: FrontListener) -> Result<(), String> {
    stop();
    *lock() = Some(Tracking {
        pid,
        in_front: false,
        on_front,
        game: 0,
        thread_id: 0,
        intent: Intent::Watch,
        applied_to: 0,
        map: 0,
    });
    let thread_id = spawn_tracker(pid)?;
    if let Some(tracking) = lock().as_mut() {
        tracking.thread_id = thread_id;
    }
    Ok(())
}

// Asks for the game window once. Does not repeat if the user leaves it.
pub fn present() {
    set_intent(Intent::PresentOnce);
    sync();
}

// Minimizes the game window once so our window can sit in front.
pub fn resume_park() {
    set_intent(Intent::ParkOnce);
    sync();
}

// After a battle: minimizes the game once and lets Windows give the foreground to `map`, our main window.
pub fn hand_off(map: isize) {
    if let Some(tracking) = lock().as_mut() {
        tracking.map = map;
    }
    set_intent(Intent::HandOffOnce);
    sync();
}

// Stops tracking and ends the hook thread; a game that was in front is reported as gone from it.
pub fn stop() {
    let Some(tracking) = lock().take() else {
        return;
    };
    if tracking.thread_id != 0 {
        unsafe {
            PostThreadMessageW(tracking.thread_id, WM_QUIT, 0, 0);
        }
    }
    if tracking.in_front {
        (tracking.on_front)(false);
    }
}

// True while the tracked game owns the foreground window.
pub fn in_front() -> bool {
    lock().as_ref().is_some_and(|tracking| tracking.in_front)
}

// Locks the tracking state, surviving a poisoned lock.
fn lock() -> MutexGuard<'static, Option<Tracking>> {
    TRACKING.lock().unwrap_or_else(|poison| poison.into_inner())
}

// Replaces the pending intent and lets it run on the current hwnd again.
fn set_intent(intent: Intent) {
    if let Some(tracking) = lock().as_mut() {
        tracking.intent = intent;
        tracking.applied_to = 0;
    }
}

// Starts the hook thread and waits for its thread id.
fn spawn_tracker(pid: u32) -> Result<u32, String> {
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || run_tracker(pid, sender));
    receiver
        .recv()
        .map_err(|_| "The Battlefront window tracker did not start.".to_string())?
}

// Hooks minimize, restore, destroy and foreground changes, and pumps messages until stop() posts WM_QUIT.
fn run_tracker(pid: u32, ready: mpsc::Sender<Result<u32, String>>) {
    let hooks = [
        hook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, pid),
        hook(EVENT_OBJECT_DESTROY, EVENT_OBJECT_DESTROY, pid),
        foreground_hook(),
    ];
    if hooks.iter().any(|hook| hook.is_null()) {
        unhook_all(&hooks);
        let _ = ready.send(Err("Could not hook the Battlefront window.".to_string()));
        return;
    }
    unsafe {
        let timer = SetTimer(null_mut(), 0, SAFETY_TICK_MS, None);
        let _ = ready.send(Ok(GetCurrentThreadId()));
        refresh_front();
        let mut message: MSG = zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            if message.message == WM_TIMER {
                sync();
                // Also catches a park or restore whose event was missed, so "in front" never sticks.
                refresh_front();
            }
            DispatchMessageW(&message);
        }
        KillTimer(null_mut(), timer);
    }
    unhook_all(&hooks);
}

// Registers an out-of-context WinEvent hook for one process.
fn hook(min: u32, max: u32, pid: u32) -> HWINEVENTHOOK {
    unsafe {
        SetWinEventHook(
            min,
            max,
            null_mut(),
            Some(on_win_event),
            pid,
            0,
            WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
        )
    }
}

// Hooks foreground changes in every process: leaving the game raises the event in the window that gains it.
fn foreground_hook() -> HWINEVENTHOOK {
    unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            null_mut(),
            Some(on_win_event),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
    }
}

// Re-reads whether the game is showing in front and tells the listener (outside the lock) when that flipped.
fn refresh_front() {
    let (owner, iconic) = unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            (0, false)
        } else {
            let mut owner = 0u32;
            GetWindowThreadProcessId(foreground, &mut owner);
            (owner, IsIconic(foreground) != 0)
        }
    };
    let flipped = {
        let mut guard = lock();
        let Some(tracking) = guard.as_mut() else { return };
        let now = shows_game(owner, iconic, tracking.pid);
        (now != tracking.in_front).then(|| {
            tracking.in_front = now;
            (tracking.on_front.clone(), now)
        })
    };
    if let Some((listener, front)) = flipped {
        listener(front);
    }
}

// True when the foreground window is the game's and is on screen. A parked game is minimized without
// activation (SW_SHOWMINNOACTIVE), so it can stay the foreground window while hidden; that does not count.
fn shows_game(foreground_pid: u32, foreground_iconic: bool, game_pid: u32) -> bool {
    foreground_pid != 0 && foreground_pid == game_pid && !foreground_iconic
}

// Removes the hooks that were registered.
fn unhook_all(hooks: &[HWINEVENTHOOK]) {
    for hook in hooks.iter().filter(|hook| !hook.is_null()) {
        unsafe {
            UnhookWinEvent(*hook);
        }
    }
}

// A user restore cancels parking. Anything else only applies a pending one-shot.
unsafe extern "system" fn on_win_event(
    _hook: HWINEVENTHOOK,
    event: u32,
    hwnd: HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    if event == EVENT_SYSTEM_FOREGROUND {
        refresh_front();
        return;
    }
    if event == EVENT_SYSTEM_MINIMIZEEND {
        release_park_if_user_restored(hwnd);
    }
    sync();
    refresh_front();
}

// Stops parking after the user opens a window we already minimized.
fn release_park_if_user_restored(hwnd: HWND) {
    if hwnd.is_null() {
        return;
    }
    let mut guard = lock();
    let Some(tracking) = guard.as_mut() else {
        return;
    };
    let applied_to_this = tracking.applied_to == hwnd as isize;
    tracking.intent = intent_after_user_restore(tracking.intent, applied_to_this);
}

// Applies the pending one-shot, if the real game window is ready.
fn sync() {
    let Some((game, intent, map)) = next_action() else {
        return;
    };
    match intent {
        Intent::ParkOnce => minimize_without_activation(game),
        Intent::PresentOnce => raise(game),
        Intent::HandOffOnce => hand_off_to(game, map as HWND),
        Intent::Watch => {}
    }
}

// Claims the pending action for the current game hwnd, or waits for that hwnd; also returns our main window.
fn next_action() -> Option<(HWND, Intent, isize)> {
    let mut guard = lock();
    let tracking = guard.as_mut()?;
    let game = refresh_game(tracking);
    let action = plan_action(
        tracking.intent,
        !game.is_null(),
        !game.is_null() && tracking.applied_to == game as isize,
    );
    if action == WindowAction::None {
        return None;
    }
    tracking.applied_to = game as isize;
    Some((game, tracking.intent, tracking.map))
}

// Keeps the live game hwnd, or searches again when it is gone or still a splash.
fn refresh_game(tracking: &mut Tracking) -> HWND {
    let current = tracking.game as HWND;
    if acceptable_game(current, tracking.pid) {
        return current;
    }
    let found = find_game_window(tracking.pid).unwrap_or(null_mut());
    tracking.game = found as isize;
    found
}

// True when this hwnd is still the on-screen Frostbite window we should keep.
fn acceptable_game(hwnd: HWND, pid: u32) -> bool {
    window_facts(hwnd, pid).is_some_and(|facts| selectable(&facts))
}

// Minimizes without activating us or the game.
fn minimize_without_activation(game: HWND) {
    unsafe {
        ShowWindowAsync(game, SW_SHOWMINNOACTIVE);
    }
}

// Minimizes the game after a battle. While the game holds the foreground, Windows refuses our own focus request, so
// the game is minimized normally with our window placed right under it: Windows then activates our window. A game the
// player already left is minimized without activation, so the app they moved to keeps the foreground.
fn hand_off_to(game: HWND, map: HWND) {
    let game_active = unsafe { GetForegroundWindow() == game && IsIconic(game) == 0 };
    match hand_off_kind(game_active, !map.is_null()) {
        HandOffKind::PassForeground => unsafe {
            SetWindowPos(map, game, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            ShowWindowAsync(game, SW_MINIMIZE);
        },
        HandOffKind::Quiet => minimize_without_activation(game),
    }
    crate::app_log::info(
        "bf2",
        if game_active { "minimized Battlefront and handed the foreground to the map" } else { "minimized Battlefront; it was not in front" },
    );
}

// Restores the game once. Does not retry, and does not grab foreground from another app.
fn raise(game: HWND) {
    unsafe {
        if !should_request_foreground(process_is_foreground()) {
            if IsIconic(game) != 0 {
                restore_without_activation(game);
            }
            return;
        }
        if IsIconic(game) != 0 {
            ShowWindow(game, SW_RESTORE);
        } else {
            ShowWindow(game, SW_SHOW);
        }
        SetForegroundWindow(game);
    }
}

// Restores a minimized window without making it the foreground.
fn restore_without_activation(game: HWND) {
    unsafe {
        let mut placement: WINDOWPLACEMENT = zeroed();
        placement.length = size_of::<WINDOWPLACEMENT>() as u32;
        if GetWindowPlacement(game, &mut placement) == 0 {
            return;
        }
        placement.showCmd = SW_SHOWNOACTIVATE as u32;
        SetWindowPlacement(game, &placement);
    }
}

// True when this process owns the foreground window.
fn process_is_foreground() -> bool {
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(foreground, &mut pid);
        pid == GetCurrentProcessId()
    }
}

struct Search {
    pid: u32,
    best: HWND,
    best_score: i64,
}

// The Frostbite window of `pid`. Skips splash, console, Qt, and EA dialogs.
fn find_game_window(pid: u32) -> Option<HWND> {
    let mut search = Search {
        pid,
        best: null_mut(),
        best_score: i64::MIN,
    };
    unsafe {
        EnumWindows(Some(on_window), &mut search as *mut Search as LPARAM);
    }
    if search.best.is_null() {
        None
    } else {
        Some(search.best)
    }
}

// Keeps the best selectable window. Does not stop at the first title match.
unsafe extern "system" fn on_window(hwnd: HWND, lparam: LPARAM) -> i32 {
    let search = unsafe { &mut *(lparam as *mut Search) };
    if let Some(facts) = window_facts(hwnd, search.pid) {
        if selectable(&facts) {
            let score = score_window(&facts);
            if search.best.is_null() || score > search.best_score {
                search.best = hwnd;
                search.best_score = score;
            }
        }
    }
    1
}

// Reads size, styles, class, and title for one top-level window of `pid`.
fn window_facts(hwnd: HWND, pid: u32) -> Option<WindowFacts> {
    if hwnd.is_null() {
        return None;
    }
    unsafe {
        let mut window_pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut window_pid);
        if window_pid != pid || IsWindow(hwnd) == 0 {
            return None;
        }
        let owned = !GetWindow(hwnd, GW_OWNER).is_null();
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        let tool_window = style & WS_EX_TOOLWINDOW != 0;
        let app_window = style & WS_EX_APPWINDOW != 0;
        let visible = IsWindowVisible(hwnd) != 0;
        let iconic = IsIconic(hwnd) != 0;
        let mut rect: RECT = zeroed();
        let (area, offscreen) = if GetWindowRect(hwnd, &mut rect) != 0 {
            let width = (rect.right - rect.left) as i64;
            let height = (rect.bottom - rect.top) as i64;
            let offscreen = rect.left <= -32000 || rect.top <= -32000;
            (width.max(0) * height.max(0), offscreen)
        } else {
            (0, false)
        };
        let role = classify(
            &window_class(hwnd),
            &window_title(hwnd),
            owned,
            tool_window,
            app_window,
        );
        Some(WindowFacts {
            role,
            visible,
            iconic,
            area,
            offscreen,
        })
    }
}

// Reads the window title text.
fn window_title(hwnd: HWND) -> String {
    let mut buffer = [0u16; 512];
    let length = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    String::from_utf16_lossy(&buffer[..length.max(0) as usize])
}

// Reads the Win32 window class name.
fn window_class(hwnd: HWND) -> String {
    let mut buffer = [0u16; 256];
    let length = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    String::from_utf16_lossy(&buffer[..length.max(0) as usize])
}

// Classifies a top-level window. Splash and launcher classes are not the game.
fn classify(
    class_name: &str,
    title: &str,
    owned: bool,
    tool_window: bool,
    app_window: bool,
) -> WindowRole {
    let on_taskbar = app_window || (!owned && !tool_window);
    if !on_taskbar || is_denied_class(class_name) {
        return WindowRole::Ignore;
    }
    if is_frostbite_class(class_name) {
        return WindowRole::Game;
    }
    if title_looks_like_game(title) {
        return WindowRole::Provisional;
    }
    WindowRole::Ignore
}

// True for consoles, dialogs, Qt, splash, and IME windows.
fn is_denied_class(class_name: &str) -> bool {
    let class = class_name.trim();
    if class.is_empty() {
        return true;
    }
    const EXACT: &[&str] = &[
        "ConsoleWindowClass",
        "#32770",
        "ApplicationFrameWindow",
        "Windows.UI.Core.CoreWindow",
        "SplashScreenClass",
        "IME",
        "MSCTFIME UI",
        "tooltips_class32",
    ];
    if EXACT.iter().any(|name| class.eq_ignore_ascii_case(name)) {
        return true;
    }
    let lower = class.to_ascii_lowercase();
    lower.starts_with("qt") || lower.starts_with("splash")
}

// True for the Frostbite game window class.
fn is_frostbite_class(class_name: &str) -> bool {
    class_name.trim().eq_ignore_ascii_case("Frostbite")
}

// True when the title names Battlefront. Not enough to treat it as the game.
fn title_looks_like_game(title: &str) -> bool {
    title.to_lowercase().contains("battlefront")
}

// The real on-screen game window, or a minimized one. Never a splash-sized window.
fn selectable(facts: &WindowFacts) -> bool {
    if facts.role != WindowRole::Game {
        return false;
    }
    if facts.iconic {
        return true;
    }
    facts.visible && !facts.offscreen && facts.area >= MIN_GAME_AREA
}

// Prefers a visible game window over a minimized one, then the larger area.
fn score_window(facts: &WindowFacts) -> i64 {
    let size = if facts.offscreen {
        0
    } else {
        facts.area.max(0)
    };
    let shown = if facts.iconic { 0 } else { 1_000_000_000 };
    shown + size
}

// Picks the selectable game window. None when every candidate is provisional.
#[cfg(test)]
fn choose_game(windows: &[WindowFacts]) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut best_score = i64::MIN;
    for (index, facts) in windows.iter().enumerate() {
        if !selectable(facts) {
            continue;
        }
        let score = score_window(facts);
        if best.is_none() || score > best_score {
            best = Some(index);
            best_score = score;
        }
    }
    best
}

// Minimize, raise or hand off once. An applied intent, and Watch, do nothing.
fn plan_action(intent: Intent, has_game: bool, already_applied: bool) -> WindowAction {
    if !has_game || already_applied {
        return WindowAction::None;
    }
    match intent {
        Intent::Watch => WindowAction::None,
        Intent::ParkOnce => WindowAction::Minimize,
        Intent::PresentOnce => WindowAction::Raise,
        Intent::HandOffOnce => WindowAction::HandOff,
    }
}

// How the after-battle minimize treats the foreground.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandOffKind {
    // A normal minimize, which activates our window placed under the game.
    PassForeground,
    // A minimize that leaves the foreground where it is.
    Quiet,
}

// Passes the foreground only when the game holds it and our window is known; never takes it from another app.
fn hand_off_kind(game_active: bool, has_map: bool) -> HandOffKind {
    if game_active && has_map {
        HandOffKind::PassForeground
    } else {
        HandOffKind::Quiet
    }
}

// A restored parked or handed-off window is left alone. Presenting is not cancelled by that.
fn intent_after_user_restore(intent: Intent, applied_to_restored: bool) -> Intent {
    if matches!(intent, Intent::ParkOnce | Intent::HandOffOnce) && applied_to_restored {
        Intent::Watch
    } else {
        intent
    }
}

// SetForegroundWindow only while our process is already the foreground process.
fn should_request_foreground(process_is_foreground: bool) -> bool {
    process_is_foreground
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(area: i64, iconic: bool) -> WindowFacts {
        WindowFacts {
            role: WindowRole::Game,
            visible: !iconic,
            iconic,
            area,
            offscreen: iconic,
        }
    }

    // Lobby tracking must not minimize or raise.
    #[test]
    fn watch_never_touches_the_window() {
        assert_eq!(plan_action(Intent::Watch, true, false), WindowAction::None);
        assert_eq!(plan_action(Intent::Watch, true, true), WindowAction::None);
        assert_eq!(plan_action(Intent::Watch, false, false), WindowAction::None);
    }

    // Parking and presenting each fire once per hwnd.
    #[test]
    fn park_and_present_are_one_shot() {
        assert_eq!(
            plan_action(Intent::ParkOnce, true, false),
            WindowAction::Minimize
        );
        assert_eq!(plan_action(Intent::ParkOnce, true, true), WindowAction::None);
        assert_eq!(
            plan_action(Intent::PresentOnce, true, false),
            WindowAction::Raise
        );
        assert_eq!(
            plan_action(Intent::PresentOnce, true, true),
            WindowAction::None
        );
        assert_eq!(plan_action(Intent::ParkOnce, false, false), WindowAction::None);
        assert_eq!(
            plan_action(Intent::PresentOnce, false, false),
            WindowAction::None
        );
    }

    // The after-battle hand-off fires once per hwnd, like a park.
    #[test]
    fn hand_off_is_one_shot() {
        assert_eq!(plan_action(Intent::HandOffOnce, true, false), WindowAction::HandOff);
        assert_eq!(plan_action(Intent::HandOffOnce, true, true), WindowAction::None);
        assert_eq!(plan_action(Intent::HandOffOnce, false, false), WindowAction::None);
    }

    // Only a game in front passes the foreground to the map; a game the player left keeps the quiet minimize.
    #[test]
    fn hand_off_passes_the_foreground_only_from_an_active_game() {
        assert_eq!(hand_off_kind(true, true), HandOffKind::PassForeground);
        assert_eq!(hand_off_kind(false, true), HandOffKind::Quiet);
        assert_eq!(hand_off_kind(true, false), HandOffKind::Quiet);
        assert_eq!(hand_off_kind(false, false), HandOffKind::Quiet);
    }

    // The user opening a parked game cancels any further minimize.
    #[test]
    fn user_restore_releases_a_park_and_leaves_present() {
        assert_eq!(
            intent_after_user_restore(Intent::ParkOnce, true),
            Intent::Watch
        );
        assert_eq!(
            intent_after_user_restore(Intent::ParkOnce, false),
            Intent::ParkOnce
        );
        assert_eq!(
            intent_after_user_restore(Intent::PresentOnce, true),
            Intent::PresentOnce
        );
        assert_eq!(intent_after_user_restore(Intent::Watch, true), Intent::Watch);
        assert_eq!(
            intent_after_user_restore(Intent::HandOffOnce, true),
            Intent::Watch
        );
    }

    // Only the game's own, non-minimized foreground window counts as in front.
    #[test]
    fn a_parked_game_is_not_in_front_even_while_still_foreground() {
        assert!(shows_game(42, false, 42));
        assert!(!shows_game(42, true, 42));
        assert!(!shows_game(7, false, 42));
        assert!(!shows_game(0, false, 42));
    }

    // A background timer must not call SetForegroundWindow.
    #[test]
    fn foreground_is_requested_only_from_our_process() {
        assert!(should_request_foreground(true));
        assert!(!should_request_foreground(false));
    }

    // Launcher, splash, Qt, and title-only windows are not the game.
    #[test]
    fn only_the_frostbite_window_is_the_game() {
        assert_eq!(
            classify("Frostbite", "STAR WARS Battlefront II", false, false, false),
            WindowRole::Game
        );
        assert_eq!(
            classify("frostbite", "", false, false, false),
            WindowRole::Game
        );
        assert_eq!(
            classify("Qt6QWindowIcon", "STAR WARS Battlefront II", false, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("ConsoleWindowClass", "Battlefront", false, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("#32770", "STAR WARS Battlefront II", false, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("SplashScreenClass", "Battlefront", false, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("", "STAR WARS Battlefront II", false, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("EADesktop", "STAR WARS Battlefront II", false, false, false),
            WindowRole::Provisional
        );
        assert_eq!(
            classify("Frostbite", "STAR WARS Battlefront II", true, false, false),
            WindowRole::Ignore
        );
        assert_eq!(
            classify("Frostbite", "STAR WARS Battlefront II", true, false, true),
            WindowRole::Game
        );
        assert_eq!(
            classify("Frostbite", "STAR WARS Battlefront II", false, true, false),
            WindowRole::Ignore
        );
    }

    // The chooser waits for the real window instead of latching onto a splash.
    #[test]
    fn choose_game_skips_splash_and_provisional_windows() {
        let splash = WindowFacts {
            role: WindowRole::Game,
            visible: true,
            iconic: false,
            area: 100 * 80,
            offscreen: false,
        };
        let launcher = WindowFacts {
            role: WindowRole::Provisional,
            visible: true,
            iconic: false,
            area: 1920 * 1080,
            offscreen: false,
        };
        assert_eq!(choose_game(&[splash, launcher]), None);

        let real = game(1920 * 1080, false);
        let minimized = game(1920 * 1080, true);
        assert_eq!(choose_game(&[splash, launcher, minimized, real]), Some(3));
        assert_eq!(choose_game(&[minimized]), Some(0));

        let smaller = game(1280 * 720, false);
        assert_eq!(choose_game(&[smaller, real]), Some(1));
    }
}
