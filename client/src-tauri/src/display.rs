// Refresh rate of the monitor that shows the app window, for the frame rate limit setting.

/// Refresh rate in Hz of the monitor holding `window`, or `None` when Windows does not report one.
#[tauri::command]
pub fn display_refresh_rate(window: tauri::WebviewWindow) -> Option<u32> {
    monitor_refresh_hz(&window)
}

/// Reads the current display mode of the monitor nearest to the window.
#[cfg(windows)]
fn monitor_refresh_hz(window: &tauri::WebviewWindow) -> Option<u32> {
    use windows_sys::Win32::Graphics::Gdi::{
        DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO,
        MONITORINFOEXW, MonitorFromWindow,
    };
    let hwnd = window.hwnd().ok()?.0;
    // SAFETY: plain Win32 queries; both out structs are zeroed and carry their own size as the API requires.
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFOEXW = core::mem::zeroed();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(monitor, (&raw mut info).cast::<MONITORINFO>()) == 0 {
            return None;
        }
        let mut mode: DEVMODEW = core::mem::zeroed();
        mode.dmSize = size_of::<DEVMODEW>() as u16;
        if EnumDisplaySettingsW(info.szDevice.as_ptr(), ENUM_CURRENT_SETTINGS, &mut mode) == 0 {
            return None;
        }
        // 0 and 1 stand for "hardware default", not a real rate.
        (mode.dmDisplayFrequency > 1).then_some(mode.dmDisplayFrequency)
    }
}

/// Non-Windows builds do not read the display mode.
#[cfg(not(windows))]
fn monitor_refresh_hz(_window: &tauri::WebviewWindow) -> Option<u32> {
    None
}
