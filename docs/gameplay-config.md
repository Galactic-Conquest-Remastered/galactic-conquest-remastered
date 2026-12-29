# Gameplay config

Credits, prices, rewards, spawn packs, the turn timer and elections.

You can give gameplay as:

- the `campaign.gameplay` block of the [server config](server-config.md) (merged over the defaults), or
- a `.gameplay.json` file a host imports in the app's campaign settings.

## How a value is merged

Your gameplay object is merged over the shipped balance, so you list only what you change. `{ "turnSeconds": 90 }` is a complete, valid override.

- A file that contains all 15 root keys (`scale`, `rounding`, `winReward`, `lossReward`, `startingUnits`, `categoryDefaults`, `itemCosts`, `shipCost`, `tiers`, `modes`, `packScaling`, `loadout`, `turnSeconds`, `maxShips`, `elections`) *replaces* the balance instead of merging. Fields it leaves out then take the schema defaults, not the shipped values.
- `rounding`, `categoryDefaults`, `modes`, `elections` and `tiers` merge one level deep: you set the fields you name.
- `itemCosts` merges per key. A number sets a price; `null` removes your override of that key.
- `factionDefaults` and `matchupOverrides` merge per entry and per field; `null` removes an entry or a field.
- `loadout.a` and `loadout.b` merge: `counts` merges per key, `unlocked` is replaced as a whole, the tier numbers are overwritten.
- `packScaling.reinforcements` and `packScaling.vehicles` merge their own fields.

The server rejects any result that breaks the ranges below and tells you the dotted path (for example `maxShips: Must be between 1 and 16`). Unknown keys are ignored without a warning, so check spelling.

## Units and rounding

A *unit* is one `scale` of credits. At the default `scale` of 1000, `1.0` unit is 1000 credits. All prices and rewards below are in units unless they say otherwise.

Every credit amount is converted once (`units * scale`) and then rounded with `rounding`. A positive amount never rounds below one step. The rounded amount is the real amount: it is what the treasury gains or pays, and what the UI shows.

- Planet payouts apply the planet multiplier and owned bonus percents to the exact amount, then round once. Example: 1249.2 pays 1300 with `magnitude` and `up`.
- Shop discounts cut the exact price, then round once. Example: 1249.2 is listed at 1300; 20% off is 999.36, which pays 1000. A full discount still costs one step.

## Fields

Defaults are from the shipped file.

| Field | Default | Rule |
| --- | --- | --- |
| `scale` | `1000` | Positive. Credits per unit. Internal balance setting: not shown in campaign settings. |
| `rounding.step` | `"magnitude"` | `"magnitude"` (one order of magnitude below the amount: hundreds to tens, thousands to hundreds; under 100 to whole credits) or a whole number of credits, at least 1. |
| `rounding.mode` | `"up"` | `"up"`, `"nearest"` or `"down"`. |
| `winReward` | `1` | Units. The capture reward. Capture credits = round(`winReward` x planet `winMultiplier` x `scale`), then the attacker's battle income. Paid to the attacker that takes an owned world in a ground or space battle. The side that loses its world is paid `lossReward`. Not negative. |
| `lossReward` | `0.4` | Units. Paid to the side that loses a ground or space battle, attacking or defending: round(`lossReward` x planet `lossMultiplier` x `scale`), then that side's battle income. Not negative. |
| `defendReward` | `0.7` | Share of the capture payout. A side that holds its own world against a ground or space attack earns round(capture credits x `defendReward`), counting the planet multiplier and its battle income. `0` pays nothing. Not negative. |
| `conquerPercent` | `50` | 0 to 100. Percent of the capture reward paid for taking a neutral world. No multiplier or bonus applies to it. |
| `startingUnits` | `0` (schema default `1`) | Starting treasury in units. Not negative. |
| `categoryDefaults` | reinforcement `0.1`, vehicle `0.4`, hero `1.5` (schema default hero `1`) | Fallback unit cost per shop category. Not negative. |
| `itemCosts` | 50 shipped entries | Stock (count-mode) unit cost per shop item. Keys: `item`, `faction/item` or `own@enemy/item`. Not negative. |
| `unlockCategoryDefaults` | reinforcement `0.5`, vehicle `2`, hero `4` (schema default hero `5`) | Fallback unlock-mode cost per shop category. Not negative. |
| `unlockCosts` | 50 shipped entries | Unlock-mode unit cost per shop item, same keys as `itemCosts`. Not negative. |
| `priceMultiplier` | `1` | Multiplies every shop (stock and unlock), upgrade rung and ship price at once. Positive. Payouts are not scaled. Campaign settings: Economy > Pricing > Price multiplier (0.25× to 4×). |
| `shipCost` | `3` (schema default `1.5`) | Units. Written onto each side at setup, rounded. |
| `tiers` | see below | Unit prices of the four upgrade ladders. Not negative. |
| `modes` | all `"count"` | Per category (`reinforcement`, `vehicle`, `hero`): `"count"` or `"unlock"`. A new singleplayer campaign in the app starts with `reinforcement` and `vehicle` on `"unlock"` and `hero` on `"count"`; multiplayer keeps all `"count"`. |
| `packScaling` | see below | How many spawns one purchase adds, by lobby size. |
| `loadout` | empty per side | Starting stock and upgrade rungs, per side `a` and `b`. |
| `respawnTurns` | `1` | Turns a side's lost last ship waits before it is back, 0 to 3. `0` respawns it at once. |
| `turnSeconds` | `180` | Planning clock, 0 to 3600. `0` means no clock. Singleplayer never has a clock, whatever this says. |
| `maxShips` | `3` | Ships per side, 1 to 16. |
| `elections` | see below | Commander elections. |
| `factionDefaults` | `{}` | Per-faction overrides keyed by faction id. |
| `matchupOverrides` | `{}` | Per-matchup overrides keyed `own@enemy`. |

### `tiers`

Prices in units for each rung, rung 0 first (usually free). Shipped values:

| Ladder | Rungs |
| --- | --- |
| `gun-tier` | `[0, 0.8, 1.3, 1.5, 1.5]` |
| `gun-attachments` | `[0, 0.5, 0.7, 0.9]` |
| `star-level` | `[0, 0.7, 0.7, 0.7]` |
| `star-unlocks` | `[0, 0.5, 0.8, 1.2, 1.5]` |

A file that leaves `tiers` out gets the older schema ladders `[0, 0.3, 0.6, 1, 1.5]`, `[0, 0.25, 0.5, 0.8]`, `[0, 0.2, 0.5, 0.9]`, `[0, 0.4, 0.8, 1.3, 2]`.

The ladders' labels and the rank each star-unlock rung grants live in `shop-rules.json`; see [Faction config](faction-config.md). A ladder here must have one price per rung there; a mismatch stops the server with a "ladder" message.

### `modes` and `packScaling`

- `count`: each purchase adds a pack of spawns to the side's budget.
- `unlock`: one purchase unlocks the item for the whole side, with unlimited spawns afterwards. It is priced from `unlockCosts` and `unlockCategoryDefaults`; count mode is priced from `itemCosts` and `categoryDefaults`.
- Heroes and unlock-mode items always add exactly 1.
- A pack is `base + perPlayer x players on a side`, rounded and kept between 1 and 64. `base` is 0 to 64 and `perPlayer` 0 to 16. Defaults: reinforcements `{ "base": 8, "perPlayer": 0.4 }`, vehicles `{ "base": 2, "perPlayer": 0.15 }`.
- `bots` is a flat pack, default `{ "reinforcements": 10, "vehicles": 4 }`, each 1 to 64. It's what one purchase adds to a human side's bots, or to an AI side's stock.

### `loadout`

```json
"loadout": {
  "a": { "counts": { "rebel-rocket-trooper": 4 }, "unlocked": ["luke"], "gunTier": 1, "attachmentTier": 0, "starLevel": 0, "starUnlocks": 0 },
  "b": {}
}
```

`counts` is starting stock of count-mode items, `unlocked` is starting unlock-mode item ids, and the four tier numbers are the starting rungs of the upgrade ladders.

### `elections`

Defaults: `petitionMinimum` 2, `ballotSeconds` 30, `quorumPercent` 40, `immunityTurns` 2, `callCooldownTurns` 1, `commanderDisconnectGraceSeconds` 5.

Ranges: `petitionMinimum` at least 1, `ballotSeconds` at least 1, `quorumPercent` 0 to 100, `commanderDisconnectGraceSeconds` 0 to 60.

`quorumPercent` of a side's connected players must stand to open a ballot (never fewer than `petitionMinimum`) and must then vote for the result to count. The commander does neither, so both numbers are capped at the rest of the side.

## Price lookup order

For one faction's item, against a known enemy, the first match wins:

1. `matchupOverrides["own@enemy"].itemCosts[item]`
2. `itemCosts["own@enemy/item"]`
3. `matchupOverrides["own@enemy"].categoryDefaults[category]`
4. `factionDefaults[own].itemCosts[item]`
5. `itemCosts["own/item"]`
6. `factionDefaults[own].categoryDefaults[category]`
7. `itemCosts[item]`
8. `categoryDefaults[category]`

Unlock-mode prices follow the same order over `unlockCosts` and `unlockCategoryDefaults`.

An override entry can set `startingUnits`, `winReward`, `lossReward`, `defendReward`, `shipCost`, `categoryDefaults`, `itemCosts`, `unlockCategoryDefaults`, `unlockCosts` and `tiers`. The matchup layer beats the faction layer, and both beat the global value.

## Example

```json
{
  "turnSeconds": 90,
  "maxShips": 4,
  "startingUnits": 2,
  "winReward": 1.2,
  "itemCosts": { "yoda": 1.5, "rebel-alliance/luke": 1.0 },
  "modes": { "hero": "unlock" },
  "factionDefaults": {
    "galactic-empire": { "shipCost": 1.2 }
  },
  "matchupOverrides": {
    "rebel-alliance@galactic-empire": { "startingUnits": 1.5 }
  }
}
```

