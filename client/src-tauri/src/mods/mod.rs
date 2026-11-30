// Local Battlefront mod library: .fbmod parsing, folder scan, raw-mods file for kyber_cli.
pub mod catalogs;
pub mod fbmod;
pub mod install;
pub mod library;
mod menu;
mod unrar;
pub mod raw_mods;

pub use library::{resolve_bundled_mods_dir, set_resource_dir, ModIdentity};
pub use menu::can_load_menu;
pub use raw_mods::raw_mods_for;
