# Assets

Art, sound and video that aren't covered by this project's license. They are not in the repository.

## Placeholders

```
npm run assets:placeholders
```

Fills in anything missing. Nothing gets overwritten.

- `npm run assets:check`: list what's missing or still a placeholder.
- `npm run assets:clean`: delete placeholders. Your own files stay.

## Your own files

Drop a file at a path below, same name and format. Only use things you have the right to use.

Music goes in `client/src/assets/music/<menu|ambient|battle>/<factions or any>/` as `.ogg`.

The installer build needs every file below to be real. The EraLock mods in `mods/frosty/` have no placeholders.

## Menu and boot screen

| File | Used for |
|---|---|
| `client/src/assets/menu/hub-host.jpg` | Hub: Host card |
| `client/src/assets/menu/hub-join.jpg` | Hub: Join card |
| `client/src/assets/menu/hub-resume.jpg` | Hub: Resume card |
| `client/src/assets/menu/mode-singleplayer.jpg` | Singleplayer card |
| `client/src/assets/menu/mode-multiplayer.jpg` | Multiplayer card |
| `client/src/assets/menu/singleplayer-new.jpg` | Singleplayer: New card |
| `client/src/assets/menu/singleplayer-resume.jpg` | Singleplayer: Resume card |
| `client/src/assets/menu/multiplayer-new.jpg` | Multiplayer: Host new card, and mods with no picture |
| `client/src/assets/menu/multiplayer-existing.jpg` | Multiplayer: Host existing card |
| `client/src/assets/menu/boot-background.webm` | Boot screen background video |
| `client/src/assets/menu/boot-background.jpg` | Boot screen still, shown before the video plays |

## Backgrounds and icons

| File | Used for |
|---|---|
| `client/src/assets/gc-sky.jpg` | Sky behind the galaxy screens |
| `client/public/favicon.png` | Window tab icon |

## Planet cards

| File | Used for |
|---|---|
| `client/src/assets/planet-cards/city.webp` | Planet detail card: city worlds |
| `client/src/assets/planet-cards/desert.webp` | Planet detail card: desert worlds |
| `client/src/assets/planet-cards/forest.webp` | Planet detail card: forest worlds |
| `client/src/assets/planet-cards/gas.webp` | Planet detail card: gas worlds |
| `client/src/assets/planet-cards/ice.webp` | Planet detail card: ice worlds |
| `client/src/assets/planet-cards/jungle.webp` | Planet detail card: jungle worlds |
| `client/src/assets/planet-cards/lava.webp` | Planet detail card: lava worlds |
| `client/src/assets/planet-cards/ocean.webp` | Planet detail card: ocean worlds |
| `client/src/assets/planet-cards/rock.webp` | Planet detail card: rock worlds |

## Sound effects

| File | Used for |
|---|---|
| `client/src/assets/sfx/hover.wav` | Pointer over a menu item |
| `client/src/assets/sfx/click-soft.wav` | Light click (tabs) |
| `client/src/assets/sfx/click-hard.wav` | Confirm click |
| `client/src/assets/sfx/victory.wav` | Campaign victory |
| `client/src/assets/sfx/defeat.wav` | Campaign defeat |
| `client/src/assets/sfx/hyperspace-enter.wav` | Entering hyperspace |
| `client/src/assets/sfx/hyperspace-inside.wav` | Travelling in hyperspace |
| `client/src/assets/sfx/hyperspace-exit.wav` | Leaving hyperspace |
| `client/src/assets/sfx/planet-conquer.wav` | Planet captured |
| `client/src/assets/sfx/ship-explosion.wav` | Fleet destroyed |

## Shop unit pictures

| File | Used for |
|---|---|
| `client/public/shop/fullbody/anakin.png` | Shop card: anakin |
| `client/public/shop/fullbody/at-rt.png` | Shop card: republic-at-rt, rebel-at-rt |
| `client/public/shop/fullbody/at-st.png` | Shop card: empire-at-st, first-order-at-st, resistance-at-st |
| `client/public/shop/fullbody/bb8.png` | Shop card: bb8 |
| `client/public/shop/fullbody/bb9e.png` | Shop card: bb9e |
| `client/public/shop/fullbody/boba.png` | Shop card: boba |
| `client/public/shop/fullbody/bossk.png` | Shop card: bossk |
| `client/public/shop/fullbody/chewbacca.png` | Shop card: chewbacca |
| `client/public/shop/fullbody/cis-aat.png` | Shop card: cis-aat |
| `client/public/shop/fullbody/cis-commando-droid.png` | Shop card: cis-commando-droid |
| `client/public/shop/fullbody/cis-droideka.png` | Shop card: cis-droideka |
| `client/public/shop/fullbody/cis-rocket-trooper.png` | Shop card: cis-rocket-trooper |
| `client/public/shop/fullbody/cis-super-battle-droid.png` | Shop card: cis-super-battle-droid |
| `client/public/shop/fullbody/dooku.png` | Shop card: dooku |
| `client/public/shop/fullbody/emperor.png` | Shop card: emperor |
| `client/public/shop/fullbody/empire-death-trooper.png` | Shop card: empire-death-trooper |
| `client/public/shop/fullbody/empire-isb-agent.png` | Shop card: empire-isb-agent |
| `client/public/shop/fullbody/empire-rocket-trooper.png` | Shop card: empire-rocket-trooper |
| `client/public/shop/fullbody/finn.png` | Shop card: finn |
| `client/public/shop/fullbody/first-order-flametrooper.png` | Shop card: first-order-flametrooper |
| `client/public/shop/fullbody/first-order-jet-trooper.png` | Shop card: first-order-jet-trooper |
| `client/public/shop/fullbody/first-order-sith-trooper.png` | Shop card: first-order-sith-trooper |
| `client/public/shop/fullbody/grievous.png` | Shop card: grievous |
| `client/public/shop/fullbody/han.png` | Shop card: han |
| `client/public/shop/fullbody/iden.png` | Shop card: iden |
| `client/public/shop/fullbody/kylo.png` | Shop card: kylo |
| `client/public/shop/fullbody/lando.png` | Shop card: lando |
| `client/public/shop/fullbody/leia.png` | Shop card: leia |
| `client/public/shop/fullbody/luke.png` | Shop card: luke |
| `client/public/shop/fullbody/maul.png` | Shop card: maul |
| `client/public/shop/fullbody/obi-wan.png` | Shop card: obi-wan |
| `client/public/shop/fullbody/phasma.png` | Shop card: phasma |
| `client/public/shop/fullbody/rebel-ewok-hunter.png` | Shop card: rebel-ewok-hunter |
| `client/public/shop/fullbody/rebel-rocket-trooper.png` | Shop card: rebel-rocket-trooper |
| `client/public/shop/fullbody/republic-arc-trooper.png` | Shop card: republic-arc-trooper |
| `client/public/shop/fullbody/republic-clone-commando.png` | Shop card: republic-clone-commando |
| `client/public/shop/fullbody/republic-jump-trooper.png` | Shop card: republic-jump-trooper |
| `client/public/shop/fullbody/republic-tx-130.png` | Shop card: republic-tx-130 |
| `client/public/shop/fullbody/resistance-gunner.png` | Shop card: resistance-gunner |
| `client/public/shop/fullbody/resistance-jump-trooper.png` | Shop card: resistance-jump-trooper |
| `client/public/shop/fullbody/resistance-spy.png` | Shop card: resistance-spy |
| `client/public/shop/fullbody/rey.png` | Shop card: rey |
| `client/public/shop/fullbody/vader.png` | Shop card: vader |
| `client/public/shop/fullbody/wookiee-warrior.png` | Shop card: rebel-wookiee-warrior, republic-wookiee-warrior |
| `client/public/shop/fullbody/yoda.png` | Shop card: yoda |

## Shop upgrade pictures

| File | Used for |
|---|---|
| `client/public/shop/upgrades/gun-tier.png` | Gun upgrade |
| `client/public/shop/upgrades/gun-attachments.png` | Gun attachments upgrade |
| `client/public/shop/upgrades/star-level.png` | Star card level upgrade |
| `client/public/shop/upgrades/star-unlocks.png` | Star card unlocks |

## Star cards

| File | Used for |
|---|---|
| `client/public/shop/starcards/01.png` | Troopers boost card "Assault Training", gate rank 2 |
| `client/public/shop/starcards/02.png` | Troopers boost card "Bodyguard", gate rank 2 |
| `client/public/shop/starcards/03.png` | Troopers boost card "Bounty Hunter", gate rank 20 |
| `client/public/shop/starcards/04.png` | Troopers boost card "Brawler", gate rank 30 |
| `client/public/shop/starcards/05.png` | Troopers boost card "Combat Heal", gate rank 20 |
| `client/public/shop/starcards/06.png` | Troopers boost card "Cooldown Bonus", gate rank 25 |
| `client/public/shop/starcards/07.png` | Troopers boost card "Cooling Expert", gate rank 5 |
| `client/public/shop/starcards/08.png` | Troopers boost card "Marksman", gate rank 10 |
| `client/public/shop/starcards/09.png` | Troopers boost card "Survivalist", gate rank 15 |
| `client/public/shop/starcards/10.png` | Troopers ability card "Acid Launcher", gate rank 25 |
| `client/public/shop/starcards/11.png` | Troopers ability card "Smart Ion Grenade", gate rank 5 |
| `client/public/shop/starcards/12.png` | Troopers ability card "Thermal Detonator", gate rank 2 |
| `client/public/shop/starcards/13.png` | Troopers ability card "Scan Dart", gate rank 2 |
| `client/public/shop/starcards/14.png` | Troopers ability card "Flash Pistol", gate rank 15 |
| `client/public/shop/starcards/15.png` | Troopers ability card "Vanguard Chain", gate rank 30 |
| `client/public/shop/starcards/16.png` | Troopers ability card "Vanguard Refresh", gate rank 10 |
| `client/public/shop/starcards/17.png` | Troopers ability card "Vanguard Slug", gate rank 30 |
| `client/public/shop/starcards/aerial/01.png` | Reinforcements boost card 1, gate rank 5 |
| `client/public/shop/starcards/aerial/02.png` | Reinforcements boost card 2, gate rank 5 |
| `client/public/shop/starcards/aerial/03.png` | Reinforcements boost card 3, gate rank 2 |
| `client/public/shop/starcards/aerial/04.png` | Reinforcements boost card 4, gate rank 2 |
| `client/public/shop/starcards/aerial/05.png` | Reinforcements boost card 5, gate rank 10 |
| `client/public/shop/starcards/enforcer/01.png` | Reinforcements boost card 1, gate rank 10 |
| `client/public/shop/starcards/enforcer/02.png` | Reinforcements boost card 2, gate rank 2 |
| `client/public/shop/starcards/enforcer/03.png` | Reinforcements boost card 3, gate rank 2 |
| `client/public/shop/starcards/enforcer/04.png` | Reinforcements boost card 4, gate rank 5 |
| `client/public/shop/starcards/enforcer/05.png` | Reinforcements boost card 5, gate rank 5 |
| `client/public/shop/starcards/fighters/01.png` | Starfighters ability card 1, gate rank 2 |
| `client/public/shop/starcards/fighters/02.png` | Starfighters ability card 2, gate rank 2 |
| `client/public/shop/starcards/fighters/03.png` | Starfighters ability card 3, gate rank 5 |
| `client/public/shop/starcards/fighters/04.png` | Starfighters boost card 4, gate rank 10 |
| `client/public/shop/starcards/fighters/05.png` | Starfighters boost card 5, gate rank 5 |
| `client/public/shop/starcards/fighters/06.png` | Starfighters boost card 6, gate rank 20 |
| `client/public/shop/starcards/fighters/07.png` | Starfighters boost card 7, gate rank 20 |
| `client/public/shop/starcards/fighters/08.png` | Starfighters boost card 8, gate rank 15 |
| `client/public/shop/starcards/fighters/09.png` | Starfighters boost card 9, gate rank 15 |
| `client/public/shop/starcards/heroes/01.png` | Heroes boost card 1, gate rank 10 |
| `client/public/shop/starcards/heroes/02.png` | Heroes boost card 2, gate rank 15 |
| `client/public/shop/starcards/heroes/03.png` | Heroes boost card 3, gate rank 20 |
| `client/public/shop/starcards/heroes/04.png` | Heroes boost card 4, gate rank 15 |
| `client/public/shop/starcards/heroes/05.png` | Heroes boost card 5, gate rank 2 |
| `client/public/shop/starcards/heroes/06.png` | Heroes boost card 6, gate rank 5 |
| `client/public/shop/starcards/heroes/07.png` | Heroes boost card 7, gate rank 5 |
| `client/public/shop/starcards/heroes/08.png` | Heroes boost card 8, gate rank 20 |
| `client/public/shop/starcards/heroes/09.png` | Heroes boost card 9, gate rank 2 |
| `client/public/shop/starcards/vehicles/01.png` | Vehicles boost card 1, gate rank 10 |
| `client/public/shop/starcards/vehicles/02.png` | Vehicles boost card 2, gate rank 2 |
| `client/public/shop/starcards/vehicles/03.png` | Vehicles boost card 3, gate rank 10 |
| `client/public/shop/starcards/vehicles/04.png` | Vehicles ability card 4, gate rank 2 |
| `client/public/shop/starcards/vehicles/05.png` | Vehicles ability card 5, gate rank 5 |
| `client/public/shop/starcards/vehicles/06.png` | Vehicles ability card 6, gate rank 5 |

## Star card frames

| File | Used for |
|---|---|
| `client/public/shop/starcards/frames/rarity1-boost.png` | Frame over a boost card at rarity 1 (transparent centre) |
| `client/public/shop/starcards/frames/rarity1-ability.png` | Frame over a ability card at rarity 1 (transparent centre) |
| `client/public/shop/starcards/frames/rarity2-boost.png` | Frame over a boost card at rarity 2 (transparent centre) |
| `client/public/shop/starcards/frames/rarity2-ability.png` | Frame over a ability card at rarity 2 (transparent centre) |
| `client/public/shop/starcards/frames/rarity3-boost.png` | Frame over a boost card at rarity 3 (transparent centre) |
| `client/public/shop/starcards/frames/rarity3-ability.png` | Frame over a ability card at rarity 3 (transparent centre) |
| `client/public/shop/starcards/frames/rarity4-boost.png` | Frame over a boost card at rarity 4 (transparent centre) |
| `client/public/shop/starcards/frames/rarity4-ability.png` | Frame over a ability card at rarity 4 (transparent centre) |
