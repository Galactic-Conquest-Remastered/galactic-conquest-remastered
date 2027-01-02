# Assets

Art, sound and video that aren't covered by this project's license. They are not in the repository.

## Placeholders

```
npm run assets:placeholders
```

Fills in anything missing. Nothing gets overwritten.

- `npm run assets:check`: list what's missing or still a placeholder.
- `npm run assets:clean`: delete placeholders. Your own files stay.

## From an installed app

```
npm run assets:import
```

Copies the art, sound and music from an installed Galactic Conquest (`%LOCALAPPDATA%\Galactic Conquest Remastered\game-assets`) into `client/game-assets`. It fills gaps and replaces placeholders but never your own files. Pass another install folder after `--`. Installers built before 2026-12-03 keep the art inside `client.exe`, so this needs a newer one.

## Your own files

Drop a file at a path below, same name and format.

Music goes in `client/game-assets/music/<menu|ambient|battle>/<factions or any>/` as `.ogg`.

The installer build needs every file below to be real. The EraLock mods in `mods/frosty/` have no placeholders.

## Menu and boot screen

| File | Used for |
|---|---|
| `client/game-assets/menu/hub-host.jpg` | Hub: Host card |
| `client/game-assets/menu/hub-join.jpg` | Hub: Join card |
| `client/game-assets/menu/hub-resume.jpg` | Hub: Resume card |
| `client/game-assets/menu/mode-singleplayer.jpg` | Singleplayer card |
| `client/game-assets/menu/mode-multiplayer.jpg` | Multiplayer card |
| `client/game-assets/menu/mode-coop.jpg` | Multiplayer: Co-op card |
| `client/game-assets/menu/mode-pvp.jpg` | Multiplayer: PvP card |
| `client/game-assets/menu/singleplayer-new.jpg` | Singleplayer: New card |
| `client/game-assets/menu/singleplayer-resume.jpg` | Singleplayer: Resume card |
| `client/game-assets/menu/multiplayer-new.jpg` | Multiplayer: Host new card, and mods with no picture |
| `client/game-assets/menu/multiplayer-existing.jpg` | Multiplayer: Host existing card |
| `client/game-assets/menu/boot-background.webm` | Boot screen background video |
| `client/game-assets/menu/boot-background.jpg` | Boot screen still, shown before the video plays |

## Backgrounds and icons

| File | Used for |
|---|---|
| `client/game-assets/gc-sky.jpg` | Sky behind the galaxy screens |
| `client/game-assets/favicon.png` | Window tab icon |

## Planet cards

| File | Used for |
|---|---|
| `client/game-assets/planet-cards/city.webp` | Planet detail card: city worlds |
| `client/game-assets/planet-cards/desert.webp` | Planet detail card: desert worlds |
| `client/game-assets/planet-cards/forest.webp` | Planet detail card: forest worlds |
| `client/game-assets/planet-cards/gas.webp` | Planet detail card: gas worlds |
| `client/game-assets/planet-cards/ice.webp` | Planet detail card: ice worlds |
| `client/game-assets/planet-cards/jungle.webp` | Planet detail card: jungle worlds |
| `client/game-assets/planet-cards/lava.webp` | Planet detail card: lava worlds |
| `client/game-assets/planet-cards/ocean.webp` | Planet detail card: ocean worlds |
| `client/game-assets/planet-cards/rock.webp` | Planet detail card: rock worlds |

## Sound effects

| File | Used for |
|---|---|
| `client/game-assets/sfx/hover.wav` | Pointer over a menu item |
| `client/game-assets/sfx/click-soft.wav` | Light click (tabs) |
| `client/game-assets/sfx/click-hard.wav` | Confirm click |
| `client/game-assets/sfx/victory.wav` | Campaign victory |
| `client/game-assets/sfx/defeat.wav` | Campaign defeat |
| `client/game-assets/sfx/hyperspace-enter.wav` | Entering hyperspace |
| `client/game-assets/sfx/hyperspace-inside.wav` | Travelling in hyperspace |
| `client/game-assets/sfx/hyperspace-exit.wav` | Leaving hyperspace |
| `client/game-assets/sfx/planet-conquer.wav` | Planet captured |
| `client/game-assets/sfx/ship-explosion.wav` | Fleet destroyed |

## Shop unit pictures

| File | Used for |
|---|---|
| `client/game-assets/shop/fullbody/ahsoka.png` | Shop card: ahsoka |
| `client/game-assets/shop/fullbody/anakin.png` | Shop card: anakin |
| `client/game-assets/shop/fullbody/at-rt.png` | Shop card: republic-at-rt, rebel-at-rt |
| `client/game-assets/shop/fullbody/at-st.png` | Shop card: empire-at-st, first-order-at-st, resistance-at-st |
| `client/game-assets/shop/fullbody/bb8.png` | Shop card: bb8 |
| `client/game-assets/shop/fullbody/bb9e.png` | Shop card: bb9e |
| `client/game-assets/shop/fullbody/boba.png` | Shop card: boba |
| `client/game-assets/shop/fullbody/bossk.png` | Shop card: bossk |
| `client/game-assets/shop/fullbody/cal-kestis.png` | Shop card: cal-kestis |
| `client/game-assets/shop/fullbody/cardinal.png` | Shop card: cardinal |
| `client/game-assets/shop/fullbody/chewbacca.png` | Shop card: chewbacca |
| `client/game-assets/shop/fullbody/cis-aat.png` | Shop card: cis-aat |
| `client/game-assets/shop/fullbody/cis-aqua-droid.png` | Shop card: cis-aqua-droid |
| `client/game-assets/shop/fullbody/cis-combat-magnaguard.png` | Shop card: cis-combat-magnaguard |
| `client/game-assets/shop/fullbody/cis-commando-droid.png` | Shop card: cis-commando-droid |
| `client/game-assets/shop/fullbody/cis-droideka.png` | Shop card: cis-droideka |
| `client/game-assets/shop/fullbody/cis-magnaguard-protector.png` | Shop card: cis-magnaguard-protector |
| `client/game-assets/shop/fullbody/cis-rocket-trooper.png` | Shop card: cis-rocket-trooper |
| `client/game-assets/shop/fullbody/cis-super-battle-droid.png` | Shop card: cis-super-battle-droid |
| `client/game-assets/shop/fullbody/cis-tactical-droid.png` | Shop card: cis-tactical-droid |
| `client/game-assets/shop/fullbody/cody.png` | Shop card: cody |
| `client/game-assets/shop/fullbody/dagan-gera.png` | Shop card: dagan-gera |
| `client/game-assets/shop/fullbody/dengar.png` | Shop card: dengar |
| `client/game-assets/shop/fullbody/din-djarin.png` | Shop card: din-djarin |
| `client/game-assets/shop/fullbody/dooku.png` | Shop card: dooku |
| `client/game-assets/shop/fullbody/emperor.png` | Shop card: emperor |
| `client/game-assets/shop/fullbody/empire-death-trooper.png` | Shop card: empire-death-trooper |
| `client/game-assets/shop/fullbody/empire-isb-agent.png` | Shop card: empire-isb-agent |
| `client/game-assets/shop/fullbody/empire-purge-trooper.png` | Shop card: empire-purge-trooper |
| `client/game-assets/shop/fullbody/empire-rocket-trooper.png` | Shop card: empire-rocket-trooper |
| `client/game-assets/shop/fullbody/empire-royal-guard.png` | Shop card: empire-royal-guard |
| `client/game-assets/shop/fullbody/empire-shock-trooper.png` | Shop card: empire-shock-trooper |
| `client/game-assets/shop/fullbody/empire-viper-probe-droid.png` | Shop card: empire-viper-probe-droid |
| `client/game-assets/shop/fullbody/finn.png` | Shop card: finn |
| `client/game-assets/shop/fullbody/first-order-flametrooper.png` | Shop card: first-order-flametrooper |
| `client/game-assets/shop/fullbody/first-order-guavian.png` | Shop card: first-order-guavian |
| `client/game-assets/shop/fullbody/first-order-jet-trooper.png` | Shop card: first-order-jet-trooper |
| `client/game-assets/shop/fullbody/first-order-riot-control-trooper.png` | Shop card: first-order-riot-control-trooper |
| `client/game-assets/shop/fullbody/first-order-sith-trooper.png` | Shop card: first-order-sith-trooper |
| `client/game-assets/shop/fullbody/first-order-stormtrooper-commander.png` | Shop card: first-order-stormtrooper-commander |
| `client/game-assets/shop/fullbody/greedo.png` | Shop card: greedo |
| `client/game-assets/shop/fullbody/grievous.png` | Shop card: grievous |
| `client/game-assets/shop/fullbody/han.png` | Shop card: han |
| `client/game-assets/shop/fullbody/hunter.png` | Shop card: hunter |
| `client/game-assets/shop/fullbody/iden.png` | Shop card: iden |
| `client/game-assets/shop/fullbody/ig-88.png` | Shop card: ig-88 |
| `client/game-assets/shop/fullbody/jango.png` | Shop card: jango |
| `client/game-assets/shop/fullbody/kylo.png` | Shop card: kylo |
| `client/game-assets/shop/fullbody/lando.png` | Shop card: lando |
| `client/game-assets/shop/fullbody/leia.png` | Shop card: leia |
| `client/game-assets/shop/fullbody/luke.png` | Shop card: luke |
| `client/game-assets/shop/fullbody/maul.png` | Shop card: maul |
| `client/game-assets/shop/fullbody/maz-kanata.png` | Shop card: maz-kanata |
| `client/game-assets/shop/fullbody/merrin.png` | Shop card: merrin |
| `client/game-assets/shop/fullbody/nien-nunb.png` | Shop card: nien-nunb |
| `client/game-assets/shop/fullbody/obi-wan.png` | Shop card: obi-wan |
| `client/game-assets/shop/fullbody/padme.png` | Shop card: padme |
| `client/game-assets/shop/fullbody/phasma.png` | Shop card: phasma |
| `client/game-assets/shop/fullbody/pyre.png` | Shop card: pyre |
| `client/game-assets/shop/fullbody/rebel-commando.png` | Shop card: rebel-commando |
| `client/game-assets/shop/fullbody/rebel-ewok-hunter.png` | Shop card: rebel-ewok-hunter |
| `client/game-assets/shop/fullbody/rebel-honor-guard.png` | Shop card: rebel-honor-guard |
| `client/game-assets/shop/fullbody/rebel-pilot.png` | Shop card: rebel-pilot |
| `client/game-assets/shop/fullbody/rebel-rocket-trooper.png` | Shop card: rebel-rocket-trooper |
| `client/game-assets/shop/fullbody/rebel-saboteur.png` | Shop card: rebel-saboteur |
| `client/game-assets/shop/fullbody/republic-arc-trooper.png` | Shop card: republic-arc-trooper |
| `client/game-assets/shop/fullbody/republic-clone-commando.png` | Shop card: republic-clone-commando |
| `client/game-assets/shop/fullbody/republic-clone-engineer.png` | Shop card: republic-clone-engineer |
| `client/game-assets/shop/fullbody/republic-clone-flametrooper.png` | Shop card: republic-clone-flametrooper |
| `client/game-assets/shop/fullbody/republic-clone-gunner.png` | Shop card: republic-clone-gunner |
| `client/game-assets/shop/fullbody/republic-clone-sharpshooter.png` | Shop card: republic-clone-sharpshooter |
| `client/game-assets/shop/fullbody/republic-gungan-warrior.png` | Shop card: republic-gungan-warrior |
| `client/game-assets/shop/fullbody/republic-jump-trooper.png` | Shop card: republic-jump-trooper |
| `client/game-assets/shop/fullbody/republic-tx-130.png` | Shop card: republic-tx-130 |
| `client/game-assets/shop/fullbody/resistance-combat-medic.png` | Shop card: resistance-combat-medic |
| `client/game-assets/shop/fullbody/resistance-gunner.png` | Shop card: resistance-gunner |
| `client/game-assets/shop/fullbody/resistance-jump-trooper.png` | Shop card: resistance-jump-trooper |
| `client/game-assets/shop/fullbody/resistance-smuggler.png` | Shop card: resistance-smuggler |
| `client/game-assets/shop/fullbody/resistance-spy.png` | Shop card: resistance-spy |
| `client/game-assets/shop/fullbody/rex.png` | Shop card: rex |
| `client/game-assets/shop/fullbody/rey.png` | Shop card: rey |
| `client/game-assets/shop/fullbody/second-sister.png` | Shop card: second-sister |
| `client/game-assets/shop/fullbody/shriv.png` | Shop card: shriv |
| `client/game-assets/shop/fullbody/thrawn.png` | Shop card: thrawn |
| `client/game-assets/shop/fullbody/vader.png` | Shop card: vader |
| `client/game-assets/shop/fullbody/ventress.png` | Shop card: ventress |
| `client/game-assets/shop/fullbody/wookiee-warrior.png` | Shop card: rebel-wookiee-warrior, republic-wookiee-warrior |
| `client/game-assets/shop/fullbody/yoda.png` | Shop card: yoda |

## Shop upgrade pictures

| File | Used for |
|---|---|
| `client/game-assets/shop/upgrades/gun-tier.png` | Gun upgrade |
| `client/game-assets/shop/upgrades/gun-attachments.png` | Gun attachments upgrade |
| `client/game-assets/shop/upgrades/star-level.png` | Star card level upgrade |
| `client/game-assets/shop/upgrades/star-unlocks.png` | Star card unlocks |

## Star cards

| File | Used for |
|---|---|
| `client/game-assets/shop/starcards/01.png` | Troopers boost card "Assault Training", gate rank 2 |
| `client/game-assets/shop/starcards/02.png` | Troopers boost card "Bodyguard", gate rank 2 |
| `client/game-assets/shop/starcards/03.png` | Troopers boost card "Bounty Hunter", gate rank 20 |
| `client/game-assets/shop/starcards/04.png` | Troopers boost card "Brawler", gate rank 30 |
| `client/game-assets/shop/starcards/05.png` | Troopers boost card "Combat Heal", gate rank 20 |
| `client/game-assets/shop/starcards/06.png` | Troopers boost card "Cooldown Bonus", gate rank 25 |
| `client/game-assets/shop/starcards/07.png` | Troopers boost card "Cooling Expert", gate rank 5 |
| `client/game-assets/shop/starcards/08.png` | Troopers boost card "Marksman", gate rank 10 |
| `client/game-assets/shop/starcards/09.png` | Troopers boost card "Survivalist", gate rank 15 |
| `client/game-assets/shop/starcards/10.png` | Troopers ability card "Acid Launcher", gate rank 25 |
| `client/game-assets/shop/starcards/11.png` | Troopers ability card "Smart Ion Grenade", gate rank 5 |
| `client/game-assets/shop/starcards/12.png` | Troopers ability card "Thermal Detonator", gate rank 2 |
| `client/game-assets/shop/starcards/13.png` | Troopers ability card "Scan Dart", gate rank 2 |
| `client/game-assets/shop/starcards/14.png` | Troopers ability card "Flash Pistol", gate rank 15 |
| `client/game-assets/shop/starcards/15.png` | Troopers ability card "Vanguard Chain", gate rank 30 |
| `client/game-assets/shop/starcards/16.png` | Troopers ability card "Vanguard Refresh", gate rank 10 |
| `client/game-assets/shop/starcards/17.png` | Troopers ability card "Vanguard Slug", gate rank 30 |
| `client/game-assets/shop/starcards/aerial/01.png` | Reinforcements boost card 1, gate rank 5 |
| `client/game-assets/shop/starcards/aerial/02.png` | Reinforcements boost card 2, gate rank 5 |
| `client/game-assets/shop/starcards/aerial/03.png` | Reinforcements boost card 3, gate rank 2 |
| `client/game-assets/shop/starcards/aerial/04.png` | Reinforcements boost card 4, gate rank 2 |
| `client/game-assets/shop/starcards/aerial/05.png` | Reinforcements boost card 5, gate rank 10 |
| `client/game-assets/shop/starcards/enforcer/01.png` | Reinforcements boost card 1, gate rank 10 |
| `client/game-assets/shop/starcards/enforcer/02.png` | Reinforcements boost card 2, gate rank 2 |
| `client/game-assets/shop/starcards/enforcer/03.png` | Reinforcements boost card 3, gate rank 2 |
| `client/game-assets/shop/starcards/enforcer/04.png` | Reinforcements boost card 4, gate rank 5 |
| `client/game-assets/shop/starcards/enforcer/05.png` | Reinforcements boost card 5, gate rank 5 |
| `client/game-assets/shop/starcards/fighters/01.png` | Starfighters ability card 1, gate rank 2 |
| `client/game-assets/shop/starcards/fighters/02.png` | Starfighters ability card 2, gate rank 2 |
| `client/game-assets/shop/starcards/fighters/03.png` | Starfighters ability card 3, gate rank 5 |
| `client/game-assets/shop/starcards/fighters/04.png` | Starfighters boost card 4, gate rank 10 |
| `client/game-assets/shop/starcards/fighters/05.png` | Starfighters boost card 5, gate rank 5 |
| `client/game-assets/shop/starcards/fighters/06.png` | Starfighters boost card 6, gate rank 20 |
| `client/game-assets/shop/starcards/fighters/07.png` | Starfighters boost card 7, gate rank 20 |
| `client/game-assets/shop/starcards/fighters/08.png` | Starfighters boost card 8, gate rank 15 |
| `client/game-assets/shop/starcards/fighters/09.png` | Starfighters boost card 9, gate rank 15 |
| `client/game-assets/shop/starcards/heroes/01.png` | Heroes boost card 1, gate rank 10 |
| `client/game-assets/shop/starcards/heroes/02.png` | Heroes boost card 2, gate rank 15 |
| `client/game-assets/shop/starcards/heroes/03.png` | Heroes boost card 3, gate rank 20 |
| `client/game-assets/shop/starcards/heroes/04.png` | Heroes boost card 4, gate rank 15 |
| `client/game-assets/shop/starcards/heroes/05.png` | Heroes boost card 5, gate rank 2 |
| `client/game-assets/shop/starcards/heroes/06.png` | Heroes boost card 6, gate rank 5 |
| `client/game-assets/shop/starcards/heroes/07.png` | Heroes boost card 7, gate rank 5 |
| `client/game-assets/shop/starcards/heroes/08.png` | Heroes boost card 8, gate rank 20 |
| `client/game-assets/shop/starcards/heroes/09.png` | Heroes boost card 9, gate rank 2 |
| `client/game-assets/shop/starcards/vehicles/01.png` | Vehicles boost card 1, gate rank 10 |
| `client/game-assets/shop/starcards/vehicles/02.png` | Vehicles boost card 2, gate rank 2 |
| `client/game-assets/shop/starcards/vehicles/03.png` | Vehicles boost card 3, gate rank 10 |
| `client/game-assets/shop/starcards/vehicles/04.png` | Vehicles ability card 4, gate rank 2 |
| `client/game-assets/shop/starcards/vehicles/05.png` | Vehicles ability card 5, gate rank 5 |
| `client/game-assets/shop/starcards/vehicles/06.png` | Vehicles ability card 6, gate rank 5 |

## Star card frames

| File | Used for |
|---|---|
| `client/game-assets/shop/starcards/frames/rarity1-boost.png` | Frame over a boost card at rarity 1 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity1-ability.png` | Frame over a ability card at rarity 1 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity2-boost.png` | Frame over a boost card at rarity 2 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity2-ability.png` | Frame over a ability card at rarity 2 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity3-boost.png` | Frame over a boost card at rarity 3 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity3-ability.png` | Frame over a ability card at rarity 3 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity4-boost.png` | Frame over a boost card at rarity 4 (transparent centre) |
| `client/game-assets/shop/starcards/frames/rarity4-ability.png` | Frame over a ability card at rarity 4 (transparent centre) |
