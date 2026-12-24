//! Headless stand-in for one PC's desktop shell: JSON commands on stdin, one JSON reply line per command on stdout.
//!
//! `battle_rig --log-dir <dir> [--eos-slot <name>] [--eos-fault <kind>] [--no-kyber]`. `--eos-slot` (debug builds)
//! signs EOS in with its own Device ID slot, a separate EOS player; `--eos-fault` (debug builds) makes this rig a PC
//! whose network drops EOS UDP (`udp-dropped`, `udp-over-<bytes>`) or whose clock is off (`clock-ahead-<n>[m|h]`,
//! `clock-behind-<n>[m|h]`); `--no-kyber` skips the Kyber setup for rigs that only test EOS.
//! Commands: `signIn`, `park {mods}`, `hostShell`, `hostProxy {bindHost, port, fingerprint}`, `proxy {targets,
//! fingerprint}`, `join {serverId, password, mods}`, `leave`, `eosHost {port}`, `eosClose`, `eosProxy {peer,
//! fingerprint}`, `eosPublish {listing}`, `eosUnpublish`, `eosSearch`. Each carries an `id`; the reply is
//! `{id, ok, value}` or `{id, ok: false, error}`. A game the battle shell launches is reported as
//! `{event: "game", pid}`. Closing stdin stops this process's games and EOS, then exits.
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::Mutex;

use client_lib::rig::{self, Kyber, Listing, ModIdentity, ShellHost};
use serde::Deserialize;
use serde_json::{Value, json};

/// The battle shell, kept alive for gc-master until the rig exits.
static SHELL: Mutex<Option<ShellHost>> = Mutex::new(None);

/// One proxy address from a join code.
#[derive(Deserialize)]
struct Target {
    host: String,
    port: u16,
}

/// A command line from the test.
#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    SignIn,
    Park { mods: Vec<ModIdentity> },
    OwnMods { mods: Vec<ModIdentity> },
    HostShell,
    HostProxy { bind_host: String, port: u16, fingerprint: String },
    Proxy { targets: Vec<Target>, fingerprint: String },
    Join { server_id: String, password: String, mods: Vec<ModIdentity> },
    Leave,
    Console { line: String },
    EosHost { port: u16 },
    EosClose,
    EosProxy { peer: String, fingerprint: String },
    EosPublish { listing: Listing },
    EosUnpublish,
    EosSearch,
    HandOff { pid: u32 },
}

/// The command line: where to log, and the optional EOS slot and Kyber skip.
struct Args {
    log_dir: PathBuf,
    eos_slot: Option<String>,
    eos_fault: Option<String>,
    kyber: Kyber,
}

/// Prints one JSON line on stdout.
fn emit(line: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

/// Reads `--log-dir`, `--eos-slot`, `--eos-fault`, and `--no-kyber`.
fn args() -> Result<Args, String> {
    let args: Vec<String> = std::env::args().collect();
    let value = |flag: &str| args.iter().position(|arg| arg == flag).map(|at| args.get(at + 1).cloned().ok_or(format!("{flag} needs a value")));
    let log_dir = value("--log-dir").ok_or("usage: battle_rig --log-dir <dir> [--eos-slot <name>] [--eos-fault <kind>] [--no-kyber]")??;
    let kyber = if args.iter().any(|arg| arg == "--no-kyber") { Kyber::Skip } else { Kyber::Install };
    Ok(Args {
        log_dir: PathBuf::from(log_dir),
        eos_slot: value("--eos-slot").transpose()?,
        eos_fault: value("--eos-fault").transpose()?,
        kyber,
    })
}

/// Gives EOS its own Device ID slot; release builds have no slots.
fn use_eos_slot(name: &str) -> Result<(), String> {
    #[cfg(debug_assertions)]
    return rig::use_eos_slot(name);
    #[cfg(not(debug_assertions))]
    Err(format!("--eos-slot {name} needs a debug build"))
}

/// Switches on an EOS network fault; release builds have none.
fn use_eos_fault(name: &str) -> Result<(), String> {
    #[cfg(debug_assertions)]
    return rig::use_eos_fault(name);
    #[cfg(not(debug_assertions))]
    Err(format!("--eos-fault {name} needs a debug build"))
}

/// Runs one command and returns its value.
fn run(command: Command) -> Result<Value, String> {
    match command {
        Command::SignIn => rig::sign_in().map(Value::from),
        Command::Park { mods } => rig::park(&mods).map(Value::from),
        Command::OwnMods { mods } => {
            rig::set_own_mods(mods);
            Ok(Value::Null)
        }
        Command::HostShell => {
            let (shell, plugin_dir) = rig::host_shell(|pid| {
                emit(&json!({ "event": "game", "pid": pid }));
                Ok(())
            })?;
            let value = json!({ "url": format!("http://127.0.0.1:{}", shell.port()), "token": shell.token(), "pluginDir": plugin_dir });
            *SHELL.lock().unwrap_or_else(|poison| poison.into_inner()) = Some(shell);
            Ok(value)
        }
        Command::HostProxy { bind_host, port, fingerprint } => {
            tauri::async_runtime::block_on(rig::open_host_proxy(&bind_host, port, &fingerprint)).map(Value::from)
        }
        Command::Proxy { targets, fingerprint } => {
            let targets: Vec<(String, u16)> = targets.into_iter().map(|target| (target.host, target.port)).collect();
            tauri::async_runtime::block_on(rig::open_proxy(&targets, &fingerprint)).map(Value::from)
        }
        Command::Join { server_id, password, mods } => rig::join(&server_id, &password, &mods).map(|pid| json!(pid)),
        Command::Leave => rig::leave().map(|()| Value::Null),
        Command::Console { line } => rig::console(&line).map(|()| Value::Null),
        Command::EosHost { port } => tauri::async_runtime::block_on(rig::eos_host(port)).map(Value::from),
        Command::EosClose => {
            rig::eos_close();
            Ok(Value::Null)
        }
        Command::EosProxy { peer, fingerprint } => {
            tauri::async_runtime::block_on(rig::eos_proxy(&peer, &fingerprint)).map(Value::from)
        }
        Command::EosPublish { listing } => tauri::async_runtime::block_on(rig::eos_publish(listing)).map(|()| Value::Null),
        Command::EosUnpublish => {
            rig::eos_unpublish();
            Ok(Value::Null)
        }
        Command::EosSearch => tauri::async_runtime::block_on(rig::eos_search())
            .and_then(|found| serde_json::to_value(found).map_err(|error| error.to_string())),
        Command::HandOff { pid } => {
            rig::check_hand_off(pid).and_then(|report| serde_json::to_value(report).map_err(|error| error.to_string()))
        }
    }
}

/// Answers one stdin line on its own thread, so a long join does not hold up the next command.
fn answer(line: String) {
    std::thread::spawn(move || {
        let parsed: Result<(Value, Command), String> = serde_json::from_str::<Value>(&line)
            .map_err(|error| error.to_string())
            .and_then(|raw| {
                let command = serde_json::from_value(raw.clone()).map_err(|error| error.to_string())?;
                Ok((raw["id"].clone(), command))
            });
        match parsed {
            Ok((id, command)) => match run(command) {
                Ok(value) => emit(&json!({ "id": id, "ok": true, "value": value })),
                Err(error) => emit(&json!({ "id": id, "ok": false, "error": error })),
            },
            Err(error) => emit(&json!({ "event": "badCommand", "error": error })),
        }
    });
}

// Sets up like the app's boot, then serves commands until stdin closes.
fn main() {
    let setup = args().and_then(|args| {
        std::fs::create_dir_all(&args.log_dir).map_err(|error| error.to_string())?;
        rig::setup(&args.log_dir, args.kyber)?;
        args.eos_slot.as_deref().map_or(Ok(()), use_eos_slot)?;
        args.eos_fault.as_deref().map_or(Ok(()), use_eos_fault)
    });
    if let Err(error) = setup {
        emit(&json!({ "event": "fatal", "error": error }));
        std::process::exit(1);
    }
    emit(&json!({ "event": "ready" }));
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        if !line.trim().is_empty() {
            answer(line);
        }
    }
    SHELL.lock().unwrap_or_else(|poison| poison.into_inner()).take();
    rig::eos_shutdown();
    rig::stop_games();
}
