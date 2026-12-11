# Faction config

A faction is what a side can buy: reinforcements, vehicles and heroes.

## Files

- A faction file is named `<id>.faction.json`. Its `id` must equal the file name without that suffix.
- Built-in factions live in `content/factions/`: `rebel-alliance`, `galactic-empire`, `galactic-republic`, `separatist-alliance`, `resistance`, `first-order`.
- Your own factions go in the user factions folder: `factions.userDir` in the [server config](server-config.md) (default `<dataDir>/factions`). A user id may not reuse a built-in id.
- Pick two different factions per campaign with `campaign.factions.a` and `.b`.

[`examples/bounty-hunters.faction.json`](examples/bounty-hunters.faction.json) is a small valid roster to copy.

**A user file with a mistake is skipped, not fatal.** The server logs `content.host_file.skipped` with the reason, and the faction then reads as unknown ("Unknown faction ...; available: ..."). If a faction or galaxy you added does not show up, read the log (stderr) for that line. A built-in file with a mistake stops the server instead.

There is no colour, emblem or side field. The two sides are the slots `a` and `b`, and the client paints each slot with its own skin whatever faction sits there.

## Faction fields

| Field | Required | Rule |
| --- | --- | --- |
| `schemaVersion` | yes | `1` |
| `id` | yes | Kebab-case slug, equal to the file name. |
| `name` | yes | Non-empty. Shown as the side's name. |
| `description` | no | Free text. |
| `items` | yes | At least one item. Item ids must be unique in the file. |
| `kyber.fallbackKit` | no | A kit path used when every limited kit is exhausted. Stored for the battle plugin; the plugin does not apply it yet. |

## Items

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Kebab-case slug, unique in the faction. It is the key for the shop, holdings, prices and the plugin. Shipped reinforcement and vehicle ids carry the faction prefix (`rebel-ewok-hunter`, `empire-at-st`) so no two factions share one; only cross-era heroes share an id. |
| `name` | yes | Non-empty. Shop label. |
| `category` | yes | `reinforcements`, `vehicles` or `heroes`. |
| `kyber.kits` | no | List of Kyber kit asset paths. Omit `kyber` for an item the battle plugin does not track. |
| `requires` | no | `battlefront-plus`: the item exists only in that mod. The shop offers it, and the battle plugin limits its kits, only when the campaign's mod list has Battlefront+ (a mod named "Battlefront+", "Battlefront Plus", "BF+" or "BFPlus-…"). Omit for a base-game item. |

Prices are not in the faction file. They come from [Gameplay config](gameplay-config.md) (`itemCosts` and `categoryDefaults`). There is no per-item purchase limit field.

`kyber.kits` strings are handed to the battle plugin as they are and matched exactly against the kit name a player spawns as. The server does not check them against a list of real kits, so a wrong path simply never matches. See [Finding kit paths](#finding-kit-paths).

### What the shop does

- Each side has one treasury. The side's commander buys a shop row, or the next rung of an upgrade, outright from it. Teammates can vote on what to buy, but a vote is advisory.
- A count-mode reinforcement or vehicle adds a pack of spawns to the team's stock (see `packScaling` in [Gameplay config](gameplay-config.md)), a hero adds one, and an `unlock`-mode item is bought once and then spawns without limit.
- Stock that dies in battle is spent; unlimited unlock-mode items are not counted down.
- Planets can discount, lock, unlock or grant items; see the bonuses in [Galaxy config](galaxy-config.md#bonuses).

## Shared shop files

These sit next to the factions and apply to every faction. They are read only from the built-in `content/factions/` folder; a user folder cannot replace them.

### `shop-rules.json`

The shop's categories and the four upgrade ladders every faction shares.

| Field | Rule |
| --- | --- |
| `schemaVersion` | `1` |
| `categories` | At least one `{ "id", "label" }`. Ids unique. They are tab labels. The shipped ids are `reinforcements`, `vehicles`, `heroes`, `upgrades`, `bonuses`. |
| `tiered` | Array (may be empty) of upgrades. |

Each `tiered` row:

| Field | Rule |
| --- | --- |
| `id` | Kebab-case, unique. Shipped: `gun-tier`, `star-level`, `star-unlocks`, `gun-attachments`. |
| `name` | Non-empty. |
| `category` | Must be one of the `categories` ids. |
| `tiers` | At least one rung: `{ "label" }`, with optional `color` and optional `unlockRank` (a native Battlefront rank, used by `star-unlocks`). Rung 0 is the free starting rung. |
| `labelPrefix` | Optional text put before each rung label. |

The rung *prices* are in gameplay `tiers`, and each ladder there must have the same number of rungs as here.

### `weapon-tiers.json`

Which trooper guns each gun-tier rung unlocks.

| Field | Rule |
| --- | --- |
| `schemaVersion` | `1` |
| `assault`, `heavy`, `officer`, `specialist` | Optional arrays of `{ "bit", "tier", "name"? }`. `bit` is the Battlefront unlock bit, `tier` is the gun-tier rung from 1 to 4 that grants it (rung 0 is the default gun). Missing classes default to empty. |

### `unlock-tiers.json`

Generated from the game's data; don't edit it. It lists the star cards (`cards`: `bit`, `class`, `rank`, `name`, `kind`) and, per weapon (`weapon`, `weaponBit`), its attachments (`mods`: `bit`, `part`).

## Finding kit paths

1. Play a battle and spawn as the unit you want. The faction can have an empty `kits` list.
2. Finish the match.
3. In Kyber's log, find the `GC_EVENT` line. `seenKits` lists every kit that spawned.
4. Copy the string into `kyber.kits` on that item and restart the server.

## Matchups and EraLock

Any loaded faction can fight any other (`a` and `b` must differ). Some pairings also switch on a bundled EraLock mod that limits the match to one era:

| Pair | EraLock |
| --- | --- |
| `rebel-alliance` and `galactic-empire` | `EraLock_OT.fbmod` |
| `galactic-republic` and `separatist-alliance` | `EraLock_Republic_CIS.fbmod` |
| `resistance` and `first-order` | `EraLock_Resistance_FirstOrder.fbmod` |
| `galactic-empire` and `separatist-alliance` | `EraLock_Empire_CIS.fbmod` |
| `galactic-republic` and `galactic-empire` | `EraLock_Republic_Empire.fbmod` |
| `galactic-republic` and `first-order` | `EraLock_Republic_FirstOrder.fbmod` |

The pair is unordered. Each EraLock lists battles it cannot run (for example Supremacy on Kamino); those are removed from every world's battle list when that pair plays, and a galaxy that is left with a world that has no playable battle is refused. Any other pairing, including your own factions, has no EraLock and no removed battles.
