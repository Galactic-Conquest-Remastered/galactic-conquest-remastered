# Forking

How to get a fork running on Windows.

## What you need

- [Node.js](https://nodejs.org) 22.12 or newer.
- [Rust](https://rustup.rs) (stable) with the Visual Studio C++ Build Tools. See [Tauri's Windows prerequisites](https://tauri.app/start/prerequisites/#windows).
- To play matches from your build: Battlefront II, IOI, and the [Kyber launcher](https://kyber.gg) with one match played, as in the [README](README.md#installation-tutorial).

## Get the code

```
git clone --recurse-submodules https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered.git
cd galactic-conquest-remastered
npm --prefix client install
```

## Assets

The game art, sound and music are not in this repo. They belong to their owners, not to us, so they aren't under our license. Everything lives in `client/game-assets/`, which git ignores. [ASSETS.md](ASSETS.md) lists every file.

Fill that folder one of two ways.

### Placeholders

```
npm run assets:placeholders
```

Puts a stand-in file at every missing path. The app runs and looks unfinished. Nothing gets overwritten.

### From the installed app

Install Galactic Conquest from the [releases page](https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered/releases), then:

```
npm run assets:import
```

Copies the real art, sound and music from `%LOCALAPPDATA%\Galactic Conquest Remastered\game-assets` into `client/game-assets`. It fills gaps and replaces placeholders, but never your own files. If you installed somewhere else, pass the folder:

```
npm run assets:import -- "D:\Games\Galactic Conquest Remastered"
```

Installers from before 2026-12-03 keep the art inside `client.exe`, so they can't be imported from. Reinstall from the current release.

### Other commands

- `npm run assets:check`: lists what's missing or still a placeholder.
- `npm run assets:clean`: deletes the placeholders. Your own files stay.

## Run it

Build the campaign server once, and again whenever you change `server/`:

```
cargo build -p gc-master
```

Then start the app:

```
npm --prefix client run tauri dev
```

That starts Vite on port 1420 and opens the app. A dev build reads `content/`, `kyber-plugin/` and the newest `target/{debug,release}/gc-master.exe` straight from the repo, so there's nothing to stage.

To test multiplayer on one PC, open a second client with `npm --prefix client run dev:instance`.

## Kyber

The menus, galaxy map and shop work without Kyber. Launching a battle from a dev build also needs:

- **The Kyber CLI** in `third_party/kyber-cli`. Build it with `scripts/build/build-kyber-cli.ps1`. It needs Flutter, Dart, protoc and Rust nightly.
- **Our Kyber.dll**, built with Bazel in `third_party/Kyber/Module`. Without it, a dev build launches on Kyber's own module, which lacks our changes.

## Epic hosting

Optional. Put the EOS SDK path and your own `EOS_*` values from the Epic Developer Portal in a `.env` at the repo root. Without them, Direct mode still works.

## Build the installer

```
npm run build:installer
```

It builds gc-master, Kyber.dll and the Kyber CLI itself, so it needs the tools above (Bazel included). Every asset must be a real file, not a placeholder, and the music folder can't be empty.

## Your own art

Drop a file at the same path with the same name and format.
