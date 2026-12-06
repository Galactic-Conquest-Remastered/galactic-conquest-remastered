//! Points a loaded DLL's imports at our own functions, in this process's memory only.
//!
//! Debug builds only: Device ID slots (`slot`) and the test faults (`fault`) use this on the EOS SDK DLL. The file on
//! disk never changes.

use std::ffi::{CStr, c_char, c_void};

use windows_sys::Win32::System::Diagnostics::Debug::{IMAGE_DIRECTORY_ENTRY_IMPORT, IMAGE_NT_HEADERS64};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{PAGE_PROTECTION_FLAGS, PAGE_READWRITE, VirtualProtect};
use windows_sys::Win32::System::SystemServices::{IMAGE_DOS_HEADER, IMAGE_IMPORT_DESCRIPTOR};

/// `IMAGE_DOS_SIGNATURE` ("MZ").
const DOS_SIGNATURE: u16 = 0x5A4D;
/// `IMAGE_NT_SIGNATURE` ("PE\0\0").
const NT_SIGNATURE: u32 = 0x0000_4550;
/// `IMAGE_ORDINAL_FLAG64`: a thunk that imports by number, not by name.
const ORDINAL_FLAG: u64 = 1 << 63;
/// The ordinal bits of a by-number thunk.
const ORDINAL_MASK: u64 = 0xFFFF;
/// Bytes before an import's name in `IMAGE_IMPORT_BY_NAME` (its hint).
const HINT_SIZE: usize = 2;

/// How the module imports a function: by name, or by export number (WS2_32 is mostly imported by number).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Import {
    Name(&'static str),
    Ordinal(u16),
}

/// One import to replace and the function that takes its place.
#[derive(Debug, Clone, Copy)]
pub struct Replacement {
    pub import: Import,
    pub with: usize,
}

/// Points the imports of loaded module `module` from DLL `from` at their replacements; returns how many it changed.
///
/// Errors when the module is not loaded or is not a 64-bit PE image.
pub fn redirect(module: &str, from: &str, replacements: &[Replacement]) -> Result<usize, String> {
    let wide: Vec<u16> = module.encode_utf16().chain([0]).collect();
    // SAFETY: a NUL-terminated module name; the handle is only read while the SDK keeps the DLL loaded.
    let base = unsafe { GetModuleHandleW(wide.as_ptr()) };
    if base.is_null() {
        return Err(format!("{module} is not loaded."));
    }
    // SAFETY: `base` is the base of a mapped PE64 image.
    unsafe { rewrite_imports(base.cast(), &|dll| dll.eq_ignore_ascii_case(from.as_bytes()), replacements) }
}

/// Points every loaded module's imports from DLLs that `from` accepts at their replacements; returns how many it
/// changed. Modules loaded later keep their own imports.
pub fn redirect_everywhere(from: &dyn Fn(&[u8]) -> bool, replacements: &[Replacement]) -> Result<usize, String> {
    use windows_sys::Win32::Foundation::HMODULE;
    use windows_sys::Win32::System::ProcessStatus::K32EnumProcessModules;
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    let mut modules: Vec<HMODULE> = vec![std::ptr::null_mut(); 1024];
    let mut needed = 0u32;
    let size = u32::try_from(modules.len() * std::mem::size_of::<HMODULE>()).unwrap_or(u32::MAX);
    // SAFETY: the buffer holds `size` bytes of module handles.
    if unsafe { K32EnumProcessModules(GetCurrentProcess(), modules.as_mut_ptr(), size, &mut needed) } == 0 {
        return Err("Could not list this process's modules.".into());
    }
    modules.truncate((needed as usize / std::mem::size_of::<HMODULE>()).min(modules.len()));
    let mut changed = 0;
    for module in modules {
        // SAFETY: each handle is the base of a module loaded in this process.
        changed += unsafe { rewrite_imports(module.cast(), from, replacements) }?;
    }
    Ok(changed)
}

/// Rewrites the entries from DLLs that `from` accepts in the import table of the image at `base`.
///
/// # Safety
/// `base` must be the base address of a loaded 64-bit PE image.
unsafe fn rewrite_imports(base: *const u8, from: &dyn Fn(&[u8]) -> bool, replacements: &[Replacement]) -> Result<usize, String> {
    // SAFETY: the caller passes a mapped image, whose headers sit at its base.
    let dos = unsafe { &*base.cast::<IMAGE_DOS_HEADER>() };
    if dos.e_magic != DOS_SIGNATURE {
        return Err("The module has no DOS header.".into());
    }
    // SAFETY: `e_lfanew` is the image's offset to its NT headers.
    let nt = unsafe { &*base.add(usize::try_from(dos.e_lfanew).unwrap_or(0)).cast::<IMAGE_NT_HEADERS64>() };
    if nt.Signature != NT_SIGNATURE {
        return Err("The module has no PE header.".into());
    }
    let directory = nt.OptionalHeader.DataDirectory[usize::from(IMAGE_DIRECTORY_ENTRY_IMPORT)];
    if directory.VirtualAddress == 0 {
        return Ok(0);
    }
    let mut changed = 0;
    // SAFETY: the import directory's address is relative to the image base.
    let mut descriptor = unsafe { base.add(directory.VirtualAddress as usize) }.cast::<IMAGE_IMPORT_DESCRIPTOR>();
    loop {
        // SAFETY: the table ends with a zeroed descriptor, so every read before it is in bounds.
        let entry = unsafe { &*descriptor };
        if entry.Name == 0 {
            return Ok(changed);
        }
        // SAFETY: `Name` points at the imported DLL's NUL-terminated name inside the image.
        let dll = unsafe { CStr::from_ptr(base.add(entry.Name as usize).cast::<c_char>()) };
        // Without its name thunks (`OriginalFirstThunk`), a descriptor's imports cannot be told apart.
        if from(dll.to_bytes()) && unsafe { entry.Anonymous.OriginalFirstThunk } != 0 {
            // SAFETY: `OriginalFirstThunk` names the imports and `FirstThunk` holds their addresses, in step.
            let (names, addresses) =
                unsafe { (base.add(entry.Anonymous.OriginalFirstThunk as usize), base.add(entry.FirstThunk as usize)) };
            // SAFETY: as above.
            changed += unsafe { rewrite_thunks(base, names.cast(), addresses.cast_mut().cast(), replacements) }?;
        }
        // SAFETY: still inside the descriptor table, which ends with the zeroed entry checked above.
        descriptor = unsafe { descriptor.add(1) };
    }
}

/// Points each import in one DLL's thunks that has a replacement at it; returns how many it changed.
///
/// # Safety
/// `names` and `addresses` must be one import descriptor's name and address thunk arrays in the image at `base`.
unsafe fn rewrite_thunks(
    base: *const u8,
    names: *const u64,
    addresses: *mut usize,
    replacements: &[Replacement],
) -> Result<usize, String> {
    let mut changed = 0;
    for index in 0.. {
        // SAFETY: the name thunks end with a zero entry.
        let thunk = unsafe { *names.add(index) };
        if thunk == 0 {
            return Ok(changed);
        }
        let found = if thunk & ORDINAL_FLAG != 0 {
            let ordinal = Import::Ordinal((thunk & ORDINAL_MASK) as u16);
            replacements.iter().find(|entry| entry.import == ordinal)
        } else {
            // SAFETY: a by-name thunk holds the RVA of its hint and NUL-terminated name.
            let name = unsafe { CStr::from_ptr(base.add(thunk as usize + HINT_SIZE).cast::<c_char>()) }.to_bytes();
            replacements.iter().find(|entry| matches!(entry.import, Import::Name(want) if want.as_bytes() == name))
        };
        let Some(entry) = found else { continue };
        // SAFETY: the address thunk at `index` belongs to this import.
        unsafe { write_address(addresses.add(index), entry.with) }?;
        changed += 1;
    }
    Ok(changed)
}

/// Writes `with` into the import address `slot`, lifting the page's write protection for the write.
///
/// # Safety
/// `slot` must be an entry of a loaded image's import address table.
unsafe fn write_address(slot: *mut usize, with: usize) -> Result<(), String> {
    let size = std::mem::size_of::<usize>();
    let mut previous: PAGE_PROTECTION_FLAGS = 0;
    // SAFETY: `slot` is a mapped page of this process's image.
    if unsafe { VirtualProtect(slot.cast::<c_void>(), size, PAGE_READWRITE, &mut previous) } == 0 {
        return Err("Could not unprotect the import table.".into());
    }
    // SAFETY: the page is writable now, and the slot is pointer-aligned.
    unsafe { slot.write(with) };
    let mut ignored: PAGE_PROTECTION_FLAGS = 0;
    // SAFETY: restores the protection read above on the same page.
    unsafe { VirtualProtect(slot.cast::<c_void>(), size, previous, &mut ignored) };
    Ok(())
}
