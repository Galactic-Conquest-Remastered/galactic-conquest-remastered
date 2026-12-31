# Server config

The settings file for `gc-master`, the campaign server. It's JSON. A misspelled key stops the server, except inside `campaign`, where it's ignored.

## Where the config comes from

Later entries win:

1. The JSON document: `--config <file>`, `--config -` (the first JSON value on stdin), or the `GC_CONFIG_JSON` variable.
2. `GC_*` environment variables (table below).
3. Command-line flags.

## Top level

| Key | Required | Default | Meaning |
| --- | --- | --- | --- |
| `server` | yes | | Socket and public identity. See below. |
| `dataDir` | no | `./data` | Where campaigns, the TLS certificate and host login data are saved. On start the server limits this folder to the user it runs as (plus SYSTEM on Windows). The desktop app puts it under `%LOCALAPPDATA%\com.battlefront.conquest\master-data`. |
| `auth` | no | registration off | Host login. |
| `hosting` | no | `local` mode | Who runs battles. |
| `campaign` | no | shipped defaults | Settings of the first campaign. See [campaign](#campaign). |
| `kyber` | no | disabled | Battle server settings. |
| `galaxies.userDir` | no | `<dataDir>/galaxies` | Extra galaxy files, added to the built-in ones. |
| `factions.userDir` | no | `<dataDir>/factions` | Extra faction files, added to the built-in ones. |
| `loadSave` | no | none | Local mode only, set by the desktop app: the id of one of the campaign's saves to go back to before serving it. A dedicated server refuses to start with it, as it would go back to the save on every restart. |

## `server`

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | `0.0.0.0` | Address to bind. `127.0.0.1`, `localhost` and `::1` count as loopback. |
| `port` | `8000` | Port to bind. `0` picks a free one. |
| `publicAddress` | required | `host:port` that players use to reach the server. Must not be empty. It goes into the join code and the TLS certificate names. |
| `tls` | on unless loopback | `true` or `false`. Any non-loopback bind turns TLS on by default. |
| `joinPassword` | none | Password every joiner must give. Prefer `GC_JOIN_PASSWORD`. |

With TLS on, the certificate is created on first start. The join code carries its SHA-256 fingerprint, and the app pins it, so a proxy in front of the server must pass TCP through (one that ends TLS breaks the pin).

## `auth`

| Key | Default | Meaning |
| --- | --- | --- |
| `bootstrapToken` | none | One-time token for registering the host. At least 16 characters. Without it, host registration is off. |
| `loginLockoutBaseMs` | `1000` | First lockout after a failed host login. |
| `loginLockoutMaxMs` | `60000` | Longest lockout. |

Pass the token with `GC_BOOTSTRAP_TOKEN` or `--bootstrap-token-file`, not in the file you commit. The ready line prints the token only while no host has registered.

## `hosting`

| Key | Default | Meaning |
| --- | --- | --- |
| `mode` | `local` | `local` (the desktop app launches battles on the host's own game) or `dedicated` (a VM with Docker). |
| `singleplayer` | `false` | Singleplayer against the AI. |
| `shellUrl`, `shellToken` | none | Used by the desktop app in local mode only. Leave them out on a server. |

For dedicated mode, see [Run an external server](external-server.md).

## `kyber`

Battle server settings. Ignored unless `enabled` is `true`.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Battles launch Kyber at all. `--battlefront-dir` turns it on. |
| `image` | `ghcr.io/armchairdevelopers/kyber-server:latest` | Docker image (dedicated). |
| `containerName` | `gc-kyber` | Docker container name (dedicated). |
| `battlefrontDir` | none | Battlefront II install, mounted read-only. Required for dedicated battles. |
| `modsDir` | none | Folder with one `.kbcollection` and its mods, mounted read-only and set as `KYBER_MOD_FOLDER` (dedicated). You build it; the server does not publish mods. |
| `pluginsPath` | none | The unpacked `gc-conquest` plugin, copied per match. |
| `pluginsDataPath` | none | Parent folder for the per-match plugin copies. |
| `maxPlayers` | `40` | Player cap of a battle server. |
| `readyTimeoutSeconds` | `300` | How long to wait for a battle server to register. |
| `stopTimeoutSeconds` | `30` | How long to wait for a stop. |
| `pull` | `true` | Pull the image before each battle; a failed pull uses the local copy. When `false` the image must already be present. |
| `readyLogRegex` | `\[Server\] Registered server successfully, id: (.+)` | Log line that announces the server id. |
| `hostingLimitPattern` | `hosting limit of` | Log text that marks a hosting-limit failure. |

## `campaign`

The settings of the first campaign. Unlike every other section it is merged over the shipped defaults, so you only list what you change. Anything you leave out keeps its default. It is read only while `dataDir` has no saved campaign; after that the saved campaign wins.

Unknown keys here are ignored without a warning, so check spelling.

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | `New campaign` | Display name. |
| `galaxyId` | `classic-galaxy` | The galaxy to play. Must be a built-in or user galaxy; see [Galaxy config](galaxy-config.md). |
| `factions.a`, `factions.b` | `rebel-alliance`, `galactic-empire` | Faction on each side. Must exist, and must differ. |
| `winCondition` | `all-planets` | `all-planets` (own every capturable world) or `capital` (own the enemy capital; the galaxy needs a capital for both sides). |
| `maxPlayers` | `40` | Most players, an even number from 2 to 40. |
| `battleSize` | `"vanilla"` | With `botFillCapacity`: `"vanilla"` fills each battle to its mode's player count (from `server/gc-content/data/map-catalog.json`), and past it bots only even the sides; `"custom"` fills every battle to `maxPlayers`. Saves without it read `"custom"`. |
| `botAim` | `3` | How widely bots miss, 0 to 6: `0` never misses, `5` is the unmodded game. Every bot in PvP; the bots on the players' team in singleplayer and co-op. |
| `enemyBotAim` | `botAim` | The same for the second faction's bots in PvP (`botAim` is then the first faction's) and for the AI team's bots in singleplayer and co-op. |
| `allowAiReinforcements` | `false` | Bots on human teams get their own copy of the reinforcement stock. |
| `botFillTeams` | `false` | Fill uneven teams with bots. |
| `botFillCapacity` | `true` | Fill matches with bots up to the battle size (see `battleSize`). |
| `aiIncomePercent` | `250` | Singleplayer: the percent of each battle credit the AI side earns, 100 to 500. From `350` the AI may also buy more rows a turn and waits two turns between ship buys. Its starting treasury is the usual one. |
| `battleCheats` | `false` | Debug: anyone in a battle may win or surrender it at once, in every mode. |
| `gameplay` | shipped balance | See [Gameplay config](gameplay-config.md). |

Configs written for 0.1.1 still work: `botDifficulty` (`padawan`, `knight`, `master`) is read as `botAim` 4, 3 or 2, and `cruelAi` (`true`, `false`) as `aiIncomePercent` 350 or 200.

`mods` is ignored here; mods are chosen in the app's campaign settings.

The server checks the whole block at startup and refuses to start on an unknown galaxy or faction, identical factions, a `capital` win on a galaxy without capitals, a bad `maxPlayers`, or an out-of-range gameplay value.

## Environment variables

| Variable | Sets |
| --- | --- |
| `GC_CONFIG_JSON` | The whole config document, when no `--config` is given. |
| `GC_PORT` | `server.port` |
| `GC_PUBLIC_ADDRESS` | `server.publicAddress` |
| `GC_JOIN_PASSWORD` | `server.joinPassword` |
| `GC_DATA_DIR` | `dataDir` |
| `GC_GALAXIES_DIR` | `galaxies.userDir` |
| `GC_FACTIONS_DIR` | `factions.userDir` |
| `GC_BOOTSTRAP_TOKEN` | `auth.bootstrapToken` |
| `GC_SHELL_BATTLE_URL`, `GC_SHELL_TOKEN` | `hosting.shellUrl`, `hosting.shellToken` (desktop app only) |
| `GC_CONTENT_DIR` | The folder holding the built-in `galaxies/` and `factions/`. Without it the server looks for a `content` folder next to the binary, then in the working directory. |
| `GC_LOG` | Log filter, for example `debug` or `gc_server=debug`. Default `info`. Logs go to stderr. |
| `KYBER_TOKEN`, `MAXIMA_CREDENTIALS`, `GC_JOIN_PASSWORD` | Secrets for battles; keep them in the environment, never in the file. |

## Command-line flags

| Flag | Sets |
| --- | --- |
| `--config <file\|->` | Where to read the document. `-` reads the first JSON value from stdin; closing stdin afterwards asks for a graceful shutdown. |
| `--check-config` | Load and validate the config and content, then exit. |
| `--mode local\|dedicated` | `hosting.mode` |
| `--port` | `server.port` |
| `--public-address` | `server.publicAddress` |
| `--bootstrap-token-file <file>` | `auth.bootstrapToken`, read from the file (trimmed; an empty file is an error). |
| `--kyber-image` | `kyber.image` |
| `--battlefront-dir` | `kyber.battlefrontDir`, and turns `kyber.enabled` on |
| `--mods-dir` | `kyber.modsDir` |
| `--plugins-path` | `kyber.pluginsPath` |
| `--plugins-data-path` | `kyber.pluginsDataPath` |
| `--container-name` | `kyber.containerName` |

Any other flag is an error.

## The ready line

When the server is up it prints one JSON line on stdout (everything else goes to stderr):

```json
{"event":"ready","port":8000,"publicAddress":"203.0.113.10:8000","joinCode":"203.0.113.10:8000/<campaign id>#<sha-256>","matchID":"<campaign id>","bindHost":"0.0.0.0","certFingerprint":"<sha-256>","bootstrapToken":"..."}
```

`bootstrapToken` only appears until a host registers, and `certFingerprint` only with TLS on.
