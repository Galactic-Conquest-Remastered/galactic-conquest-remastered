# Galaxy config

A galaxy is the campaign map: planets, lanes, starting owners, battles and bonuses.

## Files

- A galaxy file is named `<id>.galaxy.json`. Its `id` must equal the file name without that suffix.
- Built-in galaxies live in the content folder (`content/galaxies/`): `classic-galaxy` ("Classic", the default: the 13 worlds of the 2005 Galactic Conquest map, with its hyperspace junctions as waypoints), `classic-expanded` ("Classic Expanded": every Battlefront II ground world near its canon position, with Classic's junctions and no dead ends). Both name [era fallbacks](#era-fallbacks) for their matches. The old `full-galaxy-large` (57 worlds), `full-galaxy-medium` and `full-galaxy-small` are no longer shipped; they live in `content/test/galaxies` as test fixtures.
- Your own galaxies go in the user galaxies folder: `galaxies.userDir` in the [server config](server-config.md) (default `<dataDir>/galaxies`). Both sets load together. The app's map editor saves there too.
- To play one, set `campaign.galaxyId` (server config) or pick it in the app's campaign settings.

[`examples/tiny.galaxy.json`](examples/tiny.galaxy.json) is a small valid galaxy you can copy.

Unknown keys are ignored without a warning, so a misspelled field silently does nothing. Run `gc-master --check-config` after editing.

A user galaxy with a mistake is skipped, not fatal: the server logs `content.host_file.skipped` with the reason (on stderr), and the galaxy then reads as unknown (`Unknown galaxy "tiny"; available: ...`). If a galaxy you added does not show up, look for that log line. A built-in file with a mistake stops the server instead.

## Top-level fields

| Field | Required | Rule |
| --- | --- | --- |
| `schemaVersion` | yes | `1` |
| `id` | yes | Kebab-case slug, equal to the file name. |
| `name` | yes | Non-empty. |
| `description` | no | Non-empty when present. |
| `planetScale` | no | 0.2 to 5. Scales every planet's drawn size. |
| `cameraZoom` | no | 10 to 160. Starting camera distance. |
| `planets` | yes | At least one. |
| `lanes` | yes | Pairs of planet ids. See [Lanes](#lanes). |
| `fleetStart` | yes | `{ "a": "<planet id>", "b": "<planet id>" }`. Where each side's first ship starts. |
| `spaceBattle` | yes | One [battle link](#battles) used for every orbit fight. Planets have no space map of their own. |
| `fallbackBattle` | no | A fixed `{ map, gamemode }` used when no option on a world can be played. |
| `matchups` | no | Per-faction-pair overrides. See [Matchup overrides](#matchup-overrides). |

## Planets

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Non-empty and unique in the file. Any text; lanes and `fleetStart` refer to it. |
| `name` | yes | Non-empty. Shown on the map. |
| `capturable` | no | Default `true`. `false` makes a hyperlane waypoint. |
| `owner` | no | `"a"`, `"b"` or `null`. Default `null` (a neutral world). |
| `winMultiplier` | no | Not negative. Default `1` (`0` on a waypoint). Multiplies the gameplay `winReward`. |
| `lossMultiplier` | no | Not negative. Default `1` (`0` on a waypoint). Multiplies the gameplay `lossReward`. |
| `bonuses` | no | Default `[]`. See [Bonuses](#bonuses). |
| `capital` | no | `"a"` or `"b"`. |
| `hero` | no | Non-empty text. Shown on the planet card; no server rule reads it. It does not unlock anything. |
| `layout` | yes | See [Layout](#layout). |
| `battle` | yes if capturable | A [battle link](#battles). |
| `fallbackBattle` | no | A fixed `{ map, gamemode }` tried when no option in `battle` can be played, before the galaxy's. |

An old `kind` field is ignored. A file that still has `battleReward` or `lossReward` on a planet is rejected; use the multipliers.

### Ownership rules

- Side `a` must own at least one planet and side `b` must own at least one.
- A neutral capturable world has `owner: null`.
- If any planet sets `capital`, there must be exactly one `"a"` capital and one `"b"` capital, each owned by that side. `winCondition: "capital"` needs a galaxy where both exist.

### Waypoints

`"capturable": false` makes a waypoint: a stop on a lane that nobody owns. It cannot have an `owner`, `bonuses`, a non-zero multiplier, a `battle`, a `fallbackBattle` or a `capital`. A move onto a waypoint captures nothing and starts no battle. Waypoints still count for the lane graph: every planet, waypoint included, must be reachable from every other.

### Layout

| Field | Required | Rule |
| --- | --- | --- |
| `x`, `z` | yes | Position on the galactic plane. |
| `y` | no | Height above the plane. Not used by the spacing check. |
| `radius` | yes | Positive. Drawn size. |
| `look` | worlds | `desert`, `ice`, `forest`, `ocean`, `lava`, `city`, `gas`, `rock` or `jungle`. Required on a capturable world. A waypoint has no world type: leave it out (one there is ignored). |
| `blurb` | worlds | One-liner shown on the planet card. Required and non-empty on a capturable world; optional and may be empty on a waypoint. |
| `seed` | no | 0 to 1. Surface shader seed. |
| `relief` | no | 0 to 0.6. Surface relief. |
| `erosionColor` | no | 0 to 1. How much erosion channels and ridges tint the land color. Leave out for 0. |
| `clouds` | no | 0 to 1. Cloud cover. |
| `lights` | no | 0 to 3. City lights. |
| `tilt` | no | -1.6 to 1.6. Axial tilt in radians. |

Two planets whose `x`/`z` centers are closer than `0.5` are rejected.

### Lanes

Each lane is `["idA", "idB"]`. A planet cannot connect to itself, both ids must exist, and the same pair cannot appear twice (order does not matter). The lanes must connect every planet into one network.

## Battles

A world's `battle` says what is played when a side attacks it. It is either one fixed battle:

```json
{ "map": "Hoth", "gamemode": "Galactic Assault" }
```

or a weighted list. Each match rolls one option by its weight:

```json
{
  "options": [
    { "map": "Endor", "gamemode": "Galactic Assault", "weight": 70 },
    { "map": "Endor", "gamemode": "Strike", "weight": 30 }
  ]
}
```

- `weight` (or `probability`) must be a positive number. Weights are relative, not percentages.
- The same battle cannot appear twice in one list, and no other keys are allowed.
- Names are plain English and ignore case and extra spaces. They are translated to Kyber ids by the shipped map catalog. A map is only valid for the modes that play it; see the [map and mode list](#maps-and-modes). An unknown mode or a map that mode does not offer is an error that names the problem.
- Some short names are aliases (for example `Death Star`, `Yavin`, `Cloud City`, `Jabba's Palace`).

### Which battle actually plays

1. The campaign's era (the bundled EraLock for the faction pair) removes battles it cannot run.
2. In a multiplayer campaign, CO-OP Attack and CO-OP Defend are removed everywhere. They are singleplayer only.
3. A weighted roll picks from what is left.
4. If nothing is left, the world's `fallbackBattle` is used, then the galaxy's.

A campaign refuses to start if any world has no playable battle after step 3 and no usable fallback. Give every world at least one battle that is not CO-OP, or set a non-CO-OP `fallbackBattle`.

### Era fallbacks

With cross-era battles off, a match from another era cannot be played. A planet's match may name what each era plays instead, in `eraFallbacks` on the match itself (the fixed `battle`, or each entry of `options`):

```json
{ "map": "Hoth", "gamemode": "Blast", "weight": 0.35,
  "eraFallbacks": { "prequel": { "map": "Kamino", "gamemode": "Blast" } } }
```

The keys are `ot`, `prequel` and `sequel`, one per same-era matchup. An era with no entry, or one whose entry cannot be played, gets a random world of the planet's type. Cross-era battles ignore the block. The map editor writes it from the Match tab.

### Orbit versus ground

- Moving onto an empty enemy planet queues one ground battle, from that planet's `battle`.
- Moving onto an enemy planet that has an enemy ship queues an orbit battle (the galaxy's `spaceBattle`), then the ground battle.
- An orbit loss destroys the attacker's ship and drops the ground battle. An orbit win destroys the defender's ship and then plays the ground battle. Orbit pays no credits.
- A ground win flips the planet and keeps the attacker's ship. A ground loss keeps the owner and destroys the attacker's ship.

## Bonuses

A bonus is a row on a capturable planet. Every row works only while the side owns the planet, and can be limited to some factions with `"factions": ["faction-id", ...]` (at least one id). Extra fields are rejected.

```json
{ "type": "battle-income", "percent": 25 }
{ "type": "shipyard", "percent": 20 }
{ "type": "trade-hub", "units": 0.25 }
{ "type": "recruitment-center", "itemId": "empire-at-st", "percent": 25 }
{ "type": "shop-discount", "itemId": "empire-death-trooper", "percent": 10 }
{ "type": "unlock", "itemId": "rebel-ewok-hunter" }
{ "type": "grant", "itemId": "rebel-rocket-trooper", "packs": 2 }
```

| Type | Fields | Effect |
| --- | --- | --- |
| `battle-income` | `percent` 1 to 100 | Raises every ground battle payout the owner earns anywhere, win or loss, by the summed percent of its owned rows. Win credits = round(`winReward` x `winMultiplier` x `scale` x (1 + percent/100)); loss credits likewise. A neutral-world capture payout is not changed. |
| `shipyard` | `percent` 0 to 100 | Sells ships to the owner and cuts the ship price by the summed percent (capped at 100; 0 is no discount). It is also a respawn site for a side's last ship: the free capital or shipyard nearest the death by hyperlane jumps, the capital winning a tie. |
| `trade-hub` | `units` above 0 | At the end of every turn the owner earns `units` x `scale` credits per hub. |
| `recruitment-center` | `itemId`, `percent` 1 to 100 | Every pack the owner buys of that count-mode unit, and the bot pack it adds, is `percent` bigger; granted packs too. Percents for the same id add up (two 25s make 50) and the pack is rounded up. Galaxies written before percents use `amount` instead, a flat number of extra spawns per pack (at least 1) that comes on top of any percents; a row takes one of the two. |
| `shop-discount` | `itemId`, `percent` 1 to 100 | Cuts the owner's price for that shop item or upgrade. Several owned rows for one id add up to at most 100. |
| `unlock` | `itemId`, optional `free` (default `false`) | If any planet lists `unlock` for an id, that shop row cannot be bought until the side owns such a planet. Losing it re-locks buying; what was already bought stays. With `free: true` and the unit's category in permanent unlock mode, holding the planet (from the start or after a capture) also unlocks the unit for good, as if bought; losing the planet later does not take it back. In shared stock mode `free` does nothing. |
| `grant` | `itemId`, `packs` at least 1 | Only on conquest: while a side holds a planet it captured during the campaign, adds `packs` packs of that item for free. A pack is what one purchase adds (it grows with the lobby size and includes owned recruitment centers; the bot quota gets the same number of bot packs); for a hero or an upgrade a pack is one copy or rung. Galaxies written before packs use `qty` instead, an exact number of spawns, copies or rungs, and keep behaving that way; a row takes one of the two, and a row with neither grants one. A side that owns the planet from the start gets nothing until it loses and retakes it, and does not see the row meanwhile; a side whose faction the row does not apply to never sees it. Grants refresh each battle; losing the planet drops them, bought copies stay. A grant of a unit whose category is in permanent unlock mode does nothing and is not shown on the planet card. |

`itemId` is a shop item id or one of the upgrade ids (`gun-tier`, `gun-attachments`, `star-level`, `star-unlocks`). It is not checked against a catalog; an id that matches nothing is a no-op.

## Matchup overrides

`matchups` changes the map for one pair of factions: who owns which world, where the capitals are, where the fleets start. The key is `<factionA>@<factionB>` (two different faction ids).

```json
"matchups": {
  "galactic-republic@separatist-alliance": {
    "planets": {
      "geonosis": { "owner": "b", "capital": "b" },
      "kamino": { "owner": "a", "capital": "a" }
    },
    "fleetStart": { "a": "kamino", "b": "geonosis" }
  }
}
```

- Each entry in `planets` may set `owner` (`"a"`, `"b"` or `null` for neutral) and `capital` (`"a"`, `"b"`, or `null` for "not a capital in this matchup"). Leave a field out to keep the base value; see [Matchup capitals](#matchup-capitals).
- `fleetStart` may set `a`, `b` or both.
- The key also works in reverse: when the campaign plays `b@a`, the same override applies with the sides swapped.
- After the override each side must still own a planet, and capitals must still be exactly one per side and owned by that side.

### Matchup capitals

A side's capital in a matchup is the first of these that exists:

1. A capital the matchup's own override sets (`"capital": "a"` or `"b"` on a planet). It replaces the base map's capital for that side.
2. The capital its faction has in its **era matchup**: the matchup the faction belongs to by default. The eras are `rebel-alliance@galactic-empire`, `galactic-republic@separatist-alliance` and `resistance@first-order`. Set the Separatists' capital to Geonosis in the Clone Wars override and every other matchup with the Separatists, on either side, gets Geonosis too, unless it sets a capital of its own. The capital takes its planet for that side. The era matchup itself uses its own override, and an inherited capital is skipped if the matchup clears that planet (`"capital": null`), if the matchup pins the planet to another owner, or if the planet is the other side's capital.
3. The base map's `capital` on a planet owned by that side.

`"capital": null` on a planet says it is not a capital in this matchup, even if the base map or the era matchup would make it one. A matchup that sets a capital for one side by hand must leave exactly one capital per side; a capital that only came from an era matchup does not need a partner, and the `capital` win condition simply is not offered for a pair where one side has none.
- Bonuses limited with `factions` are dropped from the map when none of the playing factions is on the list.

## Maps and modes

The shipped catalog, from Kyber Launcher. A map name is valid only for the modes listed here.

- **Galactic Assault**: Geonosis, Kamino, Naboo, Kashyyyk, Tatooine, Yavin 4, Hoth, Endor, Death Star II, Jakku, Takodana, Starkiller Base, Crait
- **Supremacy**: Geonosis, Kamino, Naboo, Kashyyyk, Felucia, Scarif, Tatooine, Yavin 4, Hoth, Death Star II, Jakku, Takodana, Ajan Kloss, Starkiller Base, Crait, Tatooine - Mos Eisley
- **Starfighter Assault**: Ryloth, Kamino, Fondor, Endor, Unknown Regions, D'Qar
- **Blast**: Geonosis, Kamino, Naboo - Theed Palace, Naboo - Palace Hangar, Kashyyyk, Kessel, Tatooine - Mos Eisley, Yavin 4, Hoth, Bespin, Tatooine - Jabba's Palace, Endor - Research Station 9, Endor - Ewok Village, Death Star II, Jakku, Takodana, Starkiller Base, Crait
- **Strike**: Kamino, Naboo, Kashyyyk, Tatooine, Yavin 4, Hoth, Endor, Death Star II, Jakku, Takodana, Starkiller Base, Crait
- **Extraction**: Kessel, Jabba's Palace
- **Jetpack Cargo**: Tatooine, Yavin 4, Bespin
- **CO-OP Attack** (singleplayer only): Geonosis, Kamino, Naboo, Kashyyyk, Felucia, Republic Venator, Separatist Dreadnought, Kessel, Scarif, Tatooine - Mos Eisley, Yavin 4, Hoth, Tatooine - Jabba's Palace, Endor, Death Star II, Jakku, Takodana, Starkiller Base, Ajan Kloss, MC85 Star Cruiser, First Order Star Destroyer
- **CO-OP Defend** (singleplayer only): the same maps as CO-OP Attack
- **Ewok Hunt**: Endor - Ewok Village, Endor - Research Station 9
- **Heroes Versus Villains**: Geonosis, Kamino, Naboo, Kashyyyk, Felucia, Republic Venator, Separatist Dreadnought, Kessel, Scarif, Tatooine - Mos Eisley, Yavin 4, Hoth, Bespin, Tatooine - Jabba's Palace, Endor, Death Star II, Jakku, Takodana, Starkiller Base, Crait, Ajan Kloss, MC85 Star Cruiser, Resurgent Star Destroyer
- **Hero Showdown**: the same maps as Heroes Versus Villains
- **Hero Starfighters**: Ryloth, Kamino, Fondor, Endor, Unknown Regions, D'Qar

Only maps and modes in this catalog can be named in a galaxy file. A level a mod adds can't be used until it is added to `server/gc-content/data/map-catalog.json` and the server is rebuilt.
