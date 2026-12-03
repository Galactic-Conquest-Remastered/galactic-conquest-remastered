# Builds the Kyber submodule from source and copies kyber_cli into third_party/kyber-cli.
$ErrorActionPreference = "Stop"
# Keep this machine's paths (and user name) out of the Rust programs built below.
$env:CARGO_ENCODED_RUSTFLAGS = & node (Join-Path $PSScriptRoot "portable-rustflags.mjs")

$Root = Resolve-Path (Join-Path $PSScriptRoot "../..")
$Kyber = Join-Path $Root "third_party\Kyber"
$Maxima = Join-Path $Kyber "CLI\ThirdParty\Maxima"
$Cli = Join-Path $Kyber "CLI"
$BundleBin = Join-Path $Cli "build\cli\windows_x64\bundle\bin"
$RustLib = Join-Path $Cli "rust\target\release\rust_lib.dll"
$Dest = Join-Path $Root "third_party\kyber-cli"

# Stops when a build tool is not on PATH.
function Require-Command {
    param([string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing $Name."
    }
}

# Builds maxima-service and maxima-bootstrap from the Maxima submodule.
# Cargo loads every workspace member even with -p, so the build trims the members list and restores the
# original manifest afterwards to leave the submodule clean.
function Build-Maxima {
    Require-Command rustup
    if (-not (& rustup toolchain list | Select-String -Quiet "^nightly-x86_64")) { & rustup toolchain install nightly }
    $manifest = Join-Path $Maxima "Cargo.toml"
    $original = [System.IO.File]::ReadAllBytes($manifest)
    $env:CARGO_TARGET_DIR = Join-Path $Maxima "target"
    Push-Location $Maxima
    try {
        $toml = [System.Text.Encoding]::UTF8.GetString($original)
        if ($toml -match "maxima-ui") {
            $toml = $toml -replace '(?s)members = \[.*?\]', @"
members = [
    `"maxima-bootstrap`",
    `"maxima-lib`",
    `"maxima-service`",
    `"maxima-resources`",
]
"@
            [System.IO.File]::WriteAllText($manifest, $toml)
        }
        $lock = Get-Content "Cargo.lock" -Raw
        if ($lock -notmatch "ArmchairDevelopers/flate2-rs.git#42daaa1") {
            & rustup run nightly cargo update -p flate2 --precise 1.0.28
            if ($LASTEXITCODE -ne 0) { throw "Could not lock the flate2 fork." }
        }
        & rustup run nightly cargo build --release -p maxima-service -p maxima-bootstrap
        if ($LASTEXITCODE -ne 0) { throw "Maxima build failed." }
    } finally {
        [System.IO.File]::WriteAllBytes($manifest, $original)
        Pop-Location
    }
}

# Builds kyber_cli from the CLI package in the Kyber tree.
function Build-KyberCli {
    Require-Command flutter
    Require-Command dart
    Require-Command protoc
    Require-Command rustup
    if (-not (Get-Command flutter_rust_bridge_codegen -ErrorAction SilentlyContinue)) {
        & cargo install flutter_rust_bridge_codegen --version "2.11.1"
        if ($LASTEXITCODE -ne 0) { throw "flutter_rust_bridge_codegen install failed." }
        $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
    }
    if (-not (Get-Command melos -ErrorAction SilentlyContinue)) {
        & dart pub global activate melos
        if ($LASTEXITCODE -ne 0) { throw "melos install failed." }
        $env:Path = "$env:LOCALAPPDATA\Pub\Cache\bin;$env:Path"
    }

    # Kyber's install_deps uses Windows mkdir, which fails if the folder already exists.
    foreach ($dir in @(
        (Join-Path $Kyber "Packages\kyber\lib\gen"),
        (Join-Path $Kyber "Launcher\lib\gen\rust"),
        (Join-Path $Cli "lib\src\gen")
    )) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }

    Push-Location $Kyber
    try {
        & melos bootstrap
        if ($LASTEXITCODE -ne 0) {
            if (-not (Test-Path (Join-Path $Kyber ".dart_tool"))) {
                throw "melos bootstrap failed."
            }
            Write-Host "melos bootstrap post-hook failed (Windows mkdir); continuing the CLI build."
        }
    } finally {
        Pop-Location
    }

    $env:CARGO_TARGET_DIR = Join-Path $Cli "rust\target"
    Push-Location $Cli
    try {
        & flutter pub get
        if ($LASTEXITCODE -ne 0) { throw "flutter pub get failed." }
        # The generator reads dependency sources by path, so it must not see rewritten paths.
        $flags = $env:CARGO_ENCODED_RUSTFLAGS
        Remove-Item Env:CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue
        & flutter_rust_bridge_codegen generate
        $env:CARGO_ENCODED_RUSTFLAGS = $flags
        if ($LASTEXITCODE -ne 0) { throw "flutter_rust_bridge_codegen failed." }
    } finally {
        Pop-Location
    }

    Push-Location (Join-Path $Cli "rust")
    try {
        & rustup run nightly cargo build --release
        if ($LASTEXITCODE -ne 0) { throw "Kyber rust library build failed." }
    } finally {
        Pop-Location
    }

    Push-Location $Cli
    try {
        & dart run build_runner build
        if ($LASTEXITCODE -ne 0) { throw "CLI build_runner failed." }
    } finally {
        Pop-Location
    }

    # kyber_cli records the path of its Dart source, so build it from a temporary drive letter.
    $letter = @("K", "Q", "R", "V", "W") | Where-Object { -not (Test-Path "${_}:\") } | Select-Object -First 1
    if (-not $letter) { throw "No free drive letter for the CLI build." }
    & subst "${letter}:" $Kyber
    try {
        Push-Location "${letter}:\CLI"
        try {
            & dart build cli
            if ($LASTEXITCODE -ne 0) { throw "dart build cli failed." }
        } finally {
            Pop-Location
        }
    } finally {
        & subst "${letter}:" /D
    }
}

# Copies kyber_cli, its rust library, and the Maxima binaries into the Tauri crate.
function Copy-CliBundle {
    $release = Join-Path $Maxima "target\release"
    # Dart's build hook compiles a second library without our compiler flags, so ship the one built above.
    $files = @(
        (Join-Path $BundleBin "kyber_cli.exe"),
        $RustLib,
        (Join-Path $release "maxima-service.exe"),
        (Join-Path $release "maxima-bootstrap.exe")
    )
    New-Item -ItemType Directory -Path $Dest -Force | Out-Null
    foreach ($file in $files) {
        if (-not (Test-Path $file)) { throw "Missing build output $file." }
        $target = Join-Path $Dest (Split-Path $file -Leaf)
        # A running program, such as the Maxima service, cannot be overwritten but can be renamed.
        if (Test-Path $target) {
            try { [System.IO.File]::OpenWrite($target).Close() }
            catch { Move-Item $target "$target.running-$(Get-Date -Format yyyyMMddHHmmss)" }
        }
        Copy-Item $file -Destination $target -Force
    }
}

if (-not (Test-Path (Join-Path $Kyber ".git"))) {
    throw "Kyber submodule is missing at $Kyber."
}

Require-Command git
& git -C $Kyber submodule update --init --recursive
if ($LASTEXITCODE -ne 0) { throw "Kyber nested submodules failed to init." }

Build-Maxima
Build-KyberCli
Copy-CliBundle
Write-Host "Extracted kyber_cli to $Dest"
