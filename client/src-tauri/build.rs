// Builds the Tauri shell and the slim Kyber join protos, and compiles in the EOS credentials.
use std::path::Path;

/// `.env` keys the EOS service needs, and the compile-time names the app reads them under.
const EOS_KEYS: [(&str, &str); 5] = [
    ("EOS_PRODUCT_ID", "GC_EOS_PRODUCT_ID"),
    ("EOS_SANDBOX_ID", "GC_EOS_SANDBOX_ID"),
    ("EOS_DEPLOYMENT_ID", "GC_EOS_DEPLOYMENT_ID"),
    ("EOS_CLIENT_ID", "GC_EOS_CLIENT_ID"),
    ("EOS_CLIENT_SECRET", "GC_EOS_CLIENT_SECRET"),
];

fn main() {
    let protoc = protoc_bin_vendored::protoc_bin_path().expect("protoc binary");
    // prost-build reads PROTOC from the environment. Edition 2024 marks set_var unsafe.
    unsafe {
        std::env::set_var("PROTOC", protoc);
    }
    tonic_build::configure()
        .build_server(false)
        .compile_protos(
            &[
                "proto/kyber_interface_min.proto",
                "proto/kyber_api_min.proto",
            ],
            &["proto"],
        )
        .expect("compile kyber join protos");
    embed_eos_settings();
    // tauri_build does not watch the icons, and our own rerun lines above turn off cargo's default watch.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build();
}

/// Passes the EOS values from the environment or the repo-root `.env` to the compiler.
/// A missing value leaves that name unset, and the app then builds with EOS off.
fn embed_eos_settings() {
    let env_file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.env");
    println!("cargo:rerun-if-changed={}", env_file.display());
    let file = std::fs::read_to_string(&env_file).unwrap_or_default();
    let lookup = |key: &str| {
        println!("cargo:rerun-if-env-changed={key}");
        std::env::var(key).ok().filter(|value| !value.trim().is_empty()).or_else(|| dotenv_value(&file, key))
    };
    for (key, name) in EOS_KEYS {
        if let Some(value) = lookup(key) {
            println!("cargo:rustc-env={name}={value}");
        }
    }
    if let Some(sdk) = lookup("EOS_SDK_DIR") {
        let dll = Path::new(&sdk).join("Bin").join("EOSSDK-Win64-Shipping.dll");
        println!("cargo:rustc-env=GC_EOS_DEV_DLL={}", dll.display());
    }
}

/// The value of `key` in `.env` text: `KEY=value` lines, `#` comments, optional quotes.
fn dotenv_value(text: &str, key: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .find(|(name, _)| name.trim() == key)
        .map(|(_, value)| value.trim().trim_matches('"').trim_matches('\'').to_string())
        .filter(|value| !value.is_empty())
}
