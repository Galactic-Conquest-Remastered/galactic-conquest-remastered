// Dev-only battle shell: the same loopback listener the app runs, without a window.
use client_lib::instance::Profile;
use client_lib::kyber_cli::{ensure_local_plugin, ShellHost};

fn main() {
    let plugin_dir = ensure_local_plugin().expect("plugin dir should sync");
    let shell = ShellHost::spawn(std::path::Path::new(&plugin_dir), Profile::Main, |pid| {
        eprintln!("[dev_shell] launched Battlefront pid {pid}");
        Ok(())
    })
    .expect("battle shell should bind");
    println!("PLUGIN_DIR={plugin_dir}");
    println!("SHELL_TOKEN={}", shell.token());
    println!("SHELL_PORT={}", shell.port());
    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}
