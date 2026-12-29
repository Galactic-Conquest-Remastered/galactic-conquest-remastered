# Run an external server

Put a campaign on a VM or a spare PC. Players join from the app with a join code.

## What works

The server runs the campaign: map, turns, ships, shop and chat. For battles, pick one:

| Setting | What happens |
| --- | --- |
| `kyber.enabled: false` | You play the battles yourself and the host reports each result. |
| `campaign.battleCheats: true` | Anyone in a battle can win or surrender it at once (`winBattle`, `surrender`). Battles still launch. Good for trying it out. |
| `kyber.enabled: true` | Each battle starts a [Docker container](#battles-in-docker-untested). Never tested with a real Kyber server. |

If you need battles that work today, host from the desktop app instead.

## You need

- A machine with one open TCP port (default `8000`).
- The `gc-master` program and the `content/` folder.
- The address players will use: an IP or domain name, plus the port.

## 1. Build the server

You need the Rust toolchain.

```text
cargo build --release -p gc-master
```

This makes `target/release/gc-master` (`.exe` on Windows). Only tested on Windows.

Copy it to the server with the content folders next to it:

```text
/opt/gc/
  gc-master
  content/
    galaxies/
    factions/
```

To keep `content/` somewhere else, set `GC_CONTENT_DIR`.

## 2. Write the config

Save this as `/opt/gc/config.json`:

```json
{
  "hosting": { "mode": "dedicated" },
  "server": { "host": "0.0.0.0", "port": 8000, "publicAddress": "play.example.com:8000" },
  "dataDir": "/var/lib/galactic-conquest",
  "campaign": {
    "name": "Friday Night Campaign",
    "galaxyId": "classic-galaxy",
    "factions": { "a": "rebel-alliance", "b": "galactic-empire" },
    "gameplay": { "turnSeconds": 90 }
  },
  "kyber": { "enabled": false }
}
```

Change `publicAddress` and `dataDir`. Every setting is in [Server config](server-config.md). There is a [Docker example](examples/config.dedicated.example.json) too.

- `campaign` is only read the first time. After that the saved campaign wins. To start over, use an empty `dataDir`.
- Misspelled settings inside `campaign` are silently ignored.
- Your own galaxies and factions go in `<dataDir>/galaxies` and `<dataDir>/factions`. See [Galaxy config](galaxy-config.md) and [Faction config](faction-config.md).

## 3. Set the secrets

Make a host token of at least 16 characters:

```text
openssl rand -hex 24 > /opt/gc/bootstrap-token
chmod 600 /opt/gc/bootstrap-token
```

To require a join password, set the `GC_JOIN_PASSWORD` environment variable.

## 4. Check it

```text
/opt/gc/gc-master --config /opt/gc/config.json --check-config
```

No output means it's fine. If it says your galaxy or faction is unknown, look above for `content.host_file.skipped`. It tells you what's wrong with the file.

## 5. Start it

```text
/opt/gc/gc-master --config /opt/gc/config.json --mode dedicated --bootstrap-token-file /opt/gc/bootstrap-token
```

It prints one line with your `joinCode` and logs everything else to stderr.

The connection is encrypted. The join code carries the certificate's fingerprint and stays the same unless you delete the certificate in `dataDir`.

## 6. Join

Players choose Join in the app and paste the code.

To run the turns, tick **I run this server** when you join, and enter a host password. The first time, also enter the bootstrap token. This hasn't been tried against a remote server yet.

If joining times out:

- Check the port is open, including any router or cloud firewall.
- Check `publicAddress` is reachable. It's baked into the join code.
- Don't use a proxy that ends TLS. Plain TCP forwarding is fine.

## Keep it running

A systemd unit, saved as `/etc/systemd/system/gc-master.service`:

```ini
[Unit]
Description=Galactic Conquest server
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/opt/gc/gc-master --config /opt/gc/config.json --mode dedicated --bootstrap-token-file /opt/gc/bootstrap-token
Restart=on-failure
User=gc

[Install]
WantedBy=multi-user.target
```

```text
systemctl enable --now gc-master
journalctl -u gc-master
```

Back up `dataDir`. It holds your campaigns, certificate and host login.

## Battles in Docker (untested)

Each battle starts a container from `ghcr.io/armchairdevelopers/kyber-server:latest`, which runs the game under Wine. You need:

- Docker, usable by the account running the server.
- `kyber.battlefrontDir`: a Battlefront II install.
- `KYBER_TOKEN` (from `kyber_cli get_token`) and `MAXIMA_CREDENTIALS` (`persona:password` for the server's EA account) as environment variables. The password can't contain a colon.
- The `gc-conquest` plugin in `kyber-plugin/gc-conquest` next to `content/`, or set `kyber.pluginsPath`.
- Optional `kyber.modsDir`: a folder with one `.kbcollection` and its mods. You build it yourself.

Players connect through Kyber, so no extra port is needed. Don't expose the plugin's port to the internet. One battle runs at a time.
