//! `gc-master --check-config` on dedicated configs: cross-era battles need IOI 7.02 in the mod list.

use std::path::{Path, PathBuf};
use std::process::Output;

use serde_json::{Value, json};

/// The repository's built-in content folder.
fn content_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content")
}

/// A dedicated config with Kyber on, mounted folders under `dir`, and `campaign` as the campaign settings.
fn dedicated(dir: &Path, campaign: &Value) -> Value {
    let (battlefront, mods) = (dir.join("battlefront"), dir.join("mods"));
    std::fs::create_dir_all(&battlefront).unwrap();
    std::fs::create_dir_all(&mods).unwrap();
    json!({
        "server": { "host": "127.0.0.1", "port": 0, "publicAddress": "127.0.0.1:0" },
        "dataDir": dir.join("data"),
        "hosting": { "mode": "dedicated" },
        "kyber": { "enabled": true, "battlefrontDir": battlefront, "modsDir": mods },
        "campaign": campaign,
    })
}

/// Runs `gc-master --config <file> --check-config` on `config`, with stand-in Docker secrets.
fn check(dir: &Path, config: &Value) -> Output {
    let file = dir.join("config.json");
    std::fs::write(&file, config.to_string()).unwrap();
    std::process::Command::new(env!("CARGO_BIN_EXE_gc-master"))
        .arg("--config")
        .arg(&file)
        .arg("--check-config")
        .env("GC_CONTENT_DIR", content_dir())
        .env("KYBER_TOKEN", "test-kyber-token")
        .env("MAXIMA_CREDENTIALS", "test-maxima-credentials")
        .env("GC_LOG", "error")
        .output()
        .unwrap()
}

#[test]
fn a_dedicated_config_on_native_maps_without_ioi_passes_the_check() {
    let dir = tempfile::tempdir().unwrap();

    let output = check(dir.path(), &dedicated(dir.path(), &json!({ "expandedMaps": false })));

    assert!(output.status.success(), "a valid dedicated config failed the check: {}", String::from_utf8_lossy(&output.stderr));
}

#[test]
fn a_dedicated_config_with_expanded_maps_and_no_ioi_702_fails_the_check() {
    let dir = tempfile::tempdir().unwrap();

    let output = check(dir.path(), &dedicated(dir.path(), &json!({ "expandedMaps": true })));

    assert!(!output.status.success(), "--check-config accepts cross-era battles on a dedicated server whose mods lack IOI 7.02");
}
