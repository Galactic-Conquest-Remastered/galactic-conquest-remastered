# Docs

- [Run an external server](external-server.md)
- [Server config](server-config.md)
- [Gameplay config](gameplay-config.md): prices, rewards, packs, elections
- [Galaxy config](galaxy-config.md): planets, lanes, battles, bonuses
- [Faction config](faction-config.md): what each side can buy

Examples are in [`examples/`](examples/).

Config files need `"schemaVersion": 1`. Ids use lowercase letters, digits and hyphens. Check a server config with `gc-master --config <file> --check-config`.
