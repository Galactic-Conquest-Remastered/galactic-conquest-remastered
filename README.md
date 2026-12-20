![Galactic Conquest Remastered](docs/images/logo.webp)

# Battlefront II Galactic Conquest Remastered

A new take on galactic conquest! 

This mod aims to give galactic conquest the more modern vibe of battlefront 2017, rather than copying the style of bf2 2005. 


## Overview

- **Full Singleplayer and Multiplayer Support** Fight an AI opponent in singleplayer, or host public lobbies to play with and against your friends
- **Cross era battles** Fight with your factions on ANY map belonging to any era
- **No server setup** The app starts the kyber servers and puts you and your friends in the match automatically. No having to hop back and forth between two apps.
- **Strategic features** Win credits from battles and use them to buy reinforcements and upgrades for your troops
- **Map editor** Make your own custom galactic maps and share them with others


## Installation

1. Install the official [Kyber launcher](https://kyber.gg) and play one Battlefront II match with it. Galactic Conquest needs a few dependencies that Kyber sets up on its first run, so it won't work until you've done this.
2. Download the setup `.exe` from the [latest release](https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered/releases/latest) and run it. The installer isn't code-signed, so Windows will show a warning. See [Antivirus warnings](#antivirus-warnings).

### Forking and building from source

This project is free to fork and modify, and we encourage it. The [forking guide](FORKING.md) covers setup, assets and running the app.

- The game art, sound and music aren't in the repo. Run `npm run assets:placeholders`, or `npm run assets:import` to copy them from an installed app. See [FORKING.md](FORKING.md), and [ASSETS.md](ASSETS.md) to add your own.
- The installer build needs every asset and some `.ogg` music to be real files.
- Epic hosting needs the Epic Online Services SDK. Without them, Direct mode multiplayer still works.

### Antivirus warnings

Windows Defender and VirusTotal flag the app. This is likely because of the modified Kyber DLL that we install alongside the app. To check that code, look at our [fork](https://github.com/Galactic-Conquest-Remastered/Kyber)


## Small Notes

- **IOI is required for cross era battles** 
- **Battlefront+ works, but not with IOI.** So battlefront+ doesnt work with cross era battles
- **Expect bugs.** [Report them](https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered/issues) and say what you did.


## AI disclosure

Claude helped write, refactor, and review the desktop client, campaign server, KYBER fork and Lua plugin edits, cross era combat, and docs under human direction. Game assets, ship models, fonts, and third-party tools are not AI-generated, and the app has no runtime AI features.

For integration with existing mods, cross-era combat uses AI-assisted Frosty mods (`EraLock_*.fbmod`) built as a patch onto [Instant Online Improvements (IOI)](https://www.nexusmods.com/starwarsbattlefront22017/mods/3658) with the creator's permission. Battlefront+ support includes no such mod patches; reinforcement limiting is handled by our [KYBER fork](https://github.com/Galactic-Conquest-Remastered/Kyber) DLL modification rather than modifying Battlefront+ itself.

## Credits

Menu sounds, shop pictures, star cards and planet art come from STAR WARS Battlefront II (2017). [SOURCES.md](SOURCES.md) lists everything, including the ship models and their authors.

Built on [KYBER](https://github.com/ArmchairDevelopers/Kyber) by Armchair Developers ([our fork](https://github.com/Galactic-Conquest-Remastered/Kyber)). This mod would not even be close to possible without KYBER! Use of KYBER's online services is subject to the [KYBER Terms of Service](https://kyber.gg/about/tos). Please do not contact Armchair Developers for support — this project is not theirs to maintain.

Eralock mods made with the Frosty toolsuite. 

Fonts: Roboto, Roboto Condensed and `silvinor/font-aurebesh` (OFL-1.1). Everything else is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Galactic Conquest is an unofficial, non-commercial fan project. It isn't affiliated with or endorsed by Lucasfilm, Disney, Electronic Arts, DICE, Epic Games, Armchair Developers, KYBER or Nexus Mods. STAR WARS and related names belong to their owners.

## License

Our code is [MIT](LICENSE). Third-party code, game assets and models are not, and keep their own terms.

## Privacy

- The host's PC keeps the campaign, chat, player names, and EA and Kyber IDs. Kyber IDs are stored to put each player on their side's team in battle, credit their battle stats, and keep track of players you ban from GC matches.
- In Direct mode, the app opens a port on the host's router, and everyone with the join code sees the host's IP (the join code IS the host's IP).
- Epic, EA and Kyber see your IP when the app uses them.

Details are in the [privacy notice](PRIVACY.md).
