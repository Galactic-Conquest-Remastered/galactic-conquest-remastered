//! Debug builds only: faults put into the EOS SDK DLL, so live tests can play a PC whose network or clock is off.
//!
//! `UdpDropped` stands in for a network that silently drops UDP (a firewall, VPN, or carrier): the SDK still signs in
//! over HTTPS, but every UDP packet it sends to Epic's NAT check and P2P relays is thrown away. `UdpOver(limit)` stands
//! in for a path with a small MTU that drops UDP datagrams larger than `limit` bytes: small packets (connection setup)
//! pass, full-size ones do not. Only this process's copy of the DLL changes (see `imports`).
//!
//! `ClockShift(seconds)` stands in for a PC whose Windows clock is off by that much: every module loaded in this
//! process reads a shifted wall clock (the app, the SDK, and the system DLLs they use), not only the SDK, so the
//! app's clock check (`clock`) is tested as it runs on such a PC.

/// Seconds in a minute and an hour, for the `clock-ahead-<n>[m|h]` and `clock-behind-<n>[m|h]` flags.
const MINUTE_SECONDS: i64 = 60;
const HOUR_SECONDS: i64 = 3600;

/// A fault a test can switch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    UdpDropped,
    UdpOver(usize),
    ClockShift(i64),
}

impl TryFrom<&str> for Kind {
    type Error = String;

    // Reads the rig's `--eos-fault` value.
    fn try_from(raw: &str) -> Result<Self, Self::Error> {
        let raw = raw.trim();
        // `<n>m` is minutes; `<n>h` and a bare `<n>` are hours.
        let seconds = |prefix: &str| {
            let amount = raw.strip_prefix(prefix)?;
            match amount.strip_suffix('m') {
                Some(minutes) => minutes.parse::<i64>().ok().map(|minutes| minutes * MINUTE_SECONDS),
                None => amount.trim_end_matches('h').parse::<i64>().ok().map(|hours| hours * HOUR_SECONDS),
            }
        };
        if raw == "udp-dropped" {
            Ok(Self::UdpDropped)
        } else if let Some(limit) = raw.strip_prefix("udp-over-").and_then(|limit| limit.parse().ok()) {
            Ok(Self::UdpOver(limit))
        } else if let Some(seconds) = seconds("clock-ahead-") {
            Ok(Self::ClockShift(seconds))
        } else if let Some(seconds) = seconds("clock-behind-") {
            Ok(Self::ClockShift(-seconds))
        } else {
            Err(format!(
                "{raw:?} is not an EOS fault (known: udp-dropped, udp-over-<bytes>, clock-ahead-<n>[m|h], clock-behind-<n>[m|h])."
            ))
        }
    }
}

#[cfg(windows)]
pub use hooks::inject;

/// The replaced socket and clock calls.
#[cfg(windows)]
mod hooks {
    use std::ffi::c_char;
    use std::sync::atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering};

    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::Networking::WinSock::sendto;
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
    use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};

    use super::super::imports::{self, Import, Replacement};
    use super::Kind;

    /// The DLL the SDK imports its sockets from.
    const SOCKET_DLL: &str = "ws2_32.dll";
    /// `sendto`'s export number in WS2_32, which is how the SDK imports it.
    const SENDTO_ORDINAL: u16 = 20;
    /// Where the Windows clock calls live; the true clock is read from here, past every rewritten import.
    const CLOCK_DLL: &str = "kernelbase.dll";
    /// The true clock read: the most precise one Windows has.
    const TRUE_CLOCK: &[u8] = b"GetSystemTimePreciseAsFileTime\0";
    /// API set DLLs that forward the Windows clock calls.
    const CLOCK_API_SET_PREFIX: &[u8] = b"api-ms-win-core-sysinfo-";
    /// FILETIME ticks (100 ns) in a second.
    const TICKS_PER_SECOND: i64 = 10_000_000;

    /// Set once the first dropped packet is logged.
    static LOGGED: AtomicBool = AtomicBool::new(false);
    /// The size above which datagrams are dropped; `usize::MAX` passes all, 0 drops all.
    static LIMIT: AtomicUsize = AtomicUsize::new(usize::MAX);
    /// How far this process's clock reads are shifted, in FILETIME ticks.
    static SHIFT_TICKS: AtomicI64 = AtomicI64::new(0);
    /// The address of Windows' own `GetSystemTimePreciseAsFileTime`.
    static TRUE_CLOCK_AT: AtomicUsize = AtomicUsize::new(0);

    /// Switches `kind` on: the socket faults in the loaded SDK DLL `dll_name`, the clock fault in the whole process.
    ///
    /// Errors when the DLL is not loaded or does not import what the fault replaces.
    pub fn inject(dll_name: &str, kind: Kind) -> Result<(), String> {
        match kind {
            Kind::UdpDropped => drop_udp(dll_name, 0),
            Kind::UdpOver(limit) => drop_udp(dll_name, limit),
            Kind::ClockShift(seconds) => shift_process_clock(seconds),
        }
        .map_err(|error| format!("The EOS test fault cannot be set: {error}"))?;
        crate::app_log::warn("eos", &format!("test fault {kind:?} is on"));
        Ok(())
    }

    /// Drops the SDK's UDP datagrams over `limit` bytes.
    fn drop_udp(dll_name: &str, limit: usize) -> Result<(), String> {
        LIMIT.store(limit, Ordering::Relaxed);
        let replacements = [Replacement { import: Import::Ordinal(SENDTO_ORDINAL), with: dropped_sendto as *const () as usize }];
        match imports::redirect(dll_name, SOCKET_DLL, &replacements)? {
            0 => Err("the SDK does not import sendto by number; the fault needs SDK 1.20".into()),
            _ => Ok(()),
        }
    }

    /// Shifts the wall clock of every module loaded in this process by `seconds`.
    fn shift_process_clock(seconds: i64) -> Result<(), String> {
        let module: Vec<u16> = CLOCK_DLL.encode_utf16().chain([0]).collect();
        // SAFETY: a NUL-terminated module name and export name; KERNELBASE stays loaded for the process's life.
        let true_clock = unsafe { GetProcAddress(GetModuleHandleW(module.as_ptr()), TRUE_CLOCK.as_ptr()) }
            .ok_or("Windows has no GetSystemTimePreciseAsFileTime")?;
        TRUE_CLOCK_AT.store(true_clock as usize, Ordering::Relaxed);
        SHIFT_TICKS.store(seconds * TICKS_PER_SECOND, Ordering::Relaxed);
        let replacements = [
            Replacement { import: Import::Name("GetSystemTimeAsFileTime"), with: skewed_file_time as *const () as usize },
            Replacement { import: Import::Name("GetSystemTimePreciseAsFileTime"), with: skewed_file_time as *const () as usize },
            Replacement { import: Import::Name("GetSystemTime"), with: skewed_system_time as *const () as usize },
            Replacement { import: Import::Name("GetLocalTime"), with: skewed_local_time as *const () as usize },
        ];
        let forwards_clock = |dll: &[u8]| {
            dll.eq_ignore_ascii_case(b"kernel32.dll")
                || dll.eq_ignore_ascii_case(CLOCK_DLL.as_bytes())
                || dll.to_ascii_lowercase().starts_with(CLOCK_API_SET_PREFIX)
        };
        match imports::redirect_everywhere(&forwards_clock, &replacements)? {
            0 => Err("no loaded module imports the Windows clock".into()),
            _ => Ok(()),
        }
    }

    /// `sendto` that reports a datagram over the limit as sent and sends none, as a network that drops it does.
    unsafe extern "system" fn dropped_sendto(
        socket: usize,
        buffer: *const c_char,
        length: i32,
        flags: i32,
        to: *const std::ffi::c_void,
        to_length: i32,
    ) -> i32 {
        if usize::try_from(length).unwrap_or(0) <= LIMIT.load(Ordering::Relaxed) {
            // SAFETY: the SDK's own arguments, passed through unchanged.
            return unsafe { sendto(socket, buffer.cast(), length, flags, to.cast(), to_length) };
        }
        if !LOGGED.swap(true, Ordering::Relaxed) {
            crate::app_log::warn("eos", &format!("test fault: dropped the first EOS UDP datagram ({length} bytes)"));
        }
        length
    }

    /// The true UTC clock plus the shift, in FILETIME ticks.
    fn skewed_ticks() -> i64 {
        let mut now = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        // SAFETY: `TRUE_CLOCK_AT` holds Windows' `GetSystemTimePreciseAsFileTime`, set before any import points here.
        unsafe {
            let read: unsafe extern "system" fn(*mut FILETIME) = std::mem::transmute(TRUE_CLOCK_AT.load(Ordering::Relaxed));
            read(&mut now);
        }
        to_ticks(&now) + SHIFT_TICKS.load(Ordering::Relaxed)
    }

    /// FILETIME as one tick count.
    fn to_ticks(time: &FILETIME) -> i64 {
        (i64::from(time.dwHighDateTime) << 32) | i64::from(time.dwLowDateTime)
    }

    /// A tick count as FILETIME.
    fn from_ticks(ticks: i64) -> FILETIME {
        FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 }
    }

    /// `GetSystemTimeAsFileTime` and `GetSystemTimePreciseAsFileTime`, skewed.
    unsafe extern "system" fn skewed_file_time(out: *mut FILETIME) {
        // SAFETY: the caller passes a FILETIME to fill.
        unsafe { out.write(from_ticks(skewed_ticks())) };
    }

    /// `GetSystemTime`, skewed.
    unsafe extern "system" fn skewed_system_time(out: *mut SYSTEMTIME) {
        // SAFETY: the caller passes a SYSTEMTIME to fill.
        unsafe { FileTimeToSystemTime(&from_ticks(skewed_ticks()), out) };
    }

    /// `GetLocalTime`, skewed: the skewed UTC time in the PC's time zone.
    unsafe extern "system" fn skewed_local_time(out: *mut SYSTEMTIME) {
        // SAFETY: the caller passes a SYSTEMTIME to fill; a null zone is the PC's own.
        unsafe {
            let mut utc = std::mem::zeroed::<SYSTEMTIME>();
            FileTimeToSystemTime(&from_ticks(skewed_ticks()), &mut utc);
            SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faults_parse_from_their_flag_names() {
        assert_eq!(Kind::try_from("udp-dropped"), Ok(Kind::UdpDropped));
        assert_eq!(Kind::try_from("udp-over-1200"), Ok(Kind::UdpOver(1200)));
        assert_eq!(Kind::try_from("clock-ahead-8"), Ok(Kind::ClockShift(8 * 3600)));
        assert_eq!(Kind::try_from("clock-behind-2h"), Ok(Kind::ClockShift(-2 * 3600)));
        assert_eq!(Kind::try_from("clock-ahead-10m"), Ok(Kind::ClockShift(600)));
        assert!(Kind::try_from("udp-over-x").is_err());
        assert!(Kind::try_from("tcp-dropped").is_err());
    }
}
