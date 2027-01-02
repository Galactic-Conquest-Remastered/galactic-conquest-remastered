[![Galactic Conquest Remastered trailer](https://img.youtube.com/vi/-ZZvyAto9n8/maxresdefault.jpg)](https://www.youtube.com/watch?v=-ZZvyAto9n8)

# Battlefront II Galactic Conquest Remastered

A new take on galactic conquest! 

This mod aims to give galactic conquest the more modern vibe of battlefront 2017, rather than copying the style of bf2 2005. 


# Overview

- **Full Singleplayer and Multiplayer Support** Fight an AI opponent in singleplayer, or host public lobbies to play with and against your friends. Several manual tests with testers have checked that multiplayer works, although it is untested beyond 1v1.
- **Cross era battles** Fight with your factions on ANY map belonging to any era (Instant online improvements only)
- **No server setup** The app keeps a Kyber server running for your campaign and puts you and your friends in the match automatically using Kyber's CLI. No having to hop back and forth between two apps.
- **Strategic features** Win credits from battles and use them to buy reinforcements and upgrades for your troops
- **Map editor** Make your own custom galactic maps and share them with others


## Installation tutorial

[![Install tutorial video](https://img.youtube.com/vi/PHpj4ezQvNI/maxresdefault.jpg)](https://www.youtube.com/watch?v=PHpj4ezQvNI)

1. Install the official [Kyber launcher](https://kyber.gg) and play one Battlefront II match with it. Galactic Conquest needs a few dependencies that Kyber sets up on its first run, so it won't work until you've done this.
2. Download the setup `.exe` from the [latest release](https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered/releases/latest) and run it. The installer isn't code-signed, so Windows will show a warning. See [Antivirus warnings](#antivirus-warnings).
3. Set up IOI: on the app's Mods page, install [IOI (Instant Online Improvements)](https://www.nexusmods.com/starwarsbattlefront22017/mods/3658) and its compatibility patch. Make a new collection with IOI first and the compatibility patch second, then select that collection in campaign settings.

## Forking

This project is free to fork and modify, and we encourage it. The [forking guide](FORKING.md) covers setup, assets and running the app.

## Antivirus warnings

Windows Defender will flag the app because it's unsigned. You can upload the installer yourself into virus total yourself to check for safety if you'd like. These are the results I get when doing so: https://www.virustotal.com/gui/file/7d718042277cd283246918f161077090f7e23d4559b643dfdb613d06cddba313


# Credits

Menu sounds, shop pictures, star cards and planet art come from STAR WARS Battlefront II (2017). [SOURCES.md](SOURCES.md) lists everything, including the ship models and their authors.

Built on [KYBER](https://github.com/ArmchairDevelopers/Kyber) by Armchair Developers ([our fork](https://github.com/Galactic-Conquest-Remastered/Kyber)). This mod would not even be close to possible without KYBER! Use of KYBER's online services is subject to the [KYBER Terms of Service](https://kyber.gg/about/tos). Please do not contact Armchair Developers for support. They are not affiliated with this project.

Eralock mods made with the Frosty toolsuite. 

Fonts: Roboto, Roboto Condensed and `silvinor/font-aurebesh` (OFL-1.1). Everything else is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Galactic Conquest is an unofficial, non-commercial fan project. It isn't affiliated with or endorsed by Lucasfilm, Disney, Electronic Arts, DICE, Epic Games, Armchair Developers, KYBER or Nexus Mods. STAR WARS and related names belong to their owners.

Galactic Conquest is not a redistribution of Battlefront2. Instead, it is a launcher for Battlefront2, thus requiring users to already own the game. While this launcher itself is 'gamified' and allows for customizations to battlefront2 matches, it is ultimately just that - a launcher

## License

Our code is [MIT](LICENSE). Third-party code, game assets and models are not, and keep their own terms.

## Privacy

- The host's PC keeps the campaign, chat, player names, and EA and Kyber IDs. Kyber IDs are stored to put each player on their side's team in battle, credit their battle stats, and keep track of players you ban from GC matches.
- In Direct mode, the app opens a port on the host's router, and everyone with the join code sees the host's IP (the join code IS the host's IP).
- Epic, EA and Kyber see your IP when the app uses them.
- Battles run Battlefront II in the background using our modified Kyber DLL, bundled Kyber/Maxima tools, and local plugin.

Details are in the [privacy notice](PRIVACY.md), [EULA](client/src-tauri/licenses/EULA.txt), and [third-party notices](THIRD-PARTY-NOTICES.md).

## Bug reporting

[Report them here](https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered/issues) and say what you did.

## AI disclosure

Claude helped write, refactor, and review the desktop client, campaign server, KYBER fork and Lua plugin edits, cross era combat, and docs under human direction. The app has no runtime AI features.

For integration with existing mods, cross-era combat uses AI-assisted Frosty mods (`EraLock_*.fbmod`) built as a patch onto [Instant Online Improvements (IOI)](https://www.nexusmods.com/starwarsbattlefront22017/mods/3658) with the creator's permission. Reinforcement limiting is handled by our [KYBER fork](https://github.com/Galactic-Conquest-Remastered/Kyber) DLL modification rather than by patching other mods. Battlefront+ did not grant permission to integrate their mod with Galactic Conquest, so we will not do EraLock or shop integration with it. A campaign that loads Battlefront+ runs with the shop turned off, and no Battlefront+ content or patches are included.

For integration with KYBER, our [fork](https://github.com/Galactic-Conquest-Remastered/Kyber) changes `Kyber.dll` to add the in-game side of a campaign, such as reinforcement limits, bot kits and star cards, along with joining and crash fixes. The Kyber CLI is used for joining, and we added an option to its `start_game` command that allows hosting too. Like the launcher, it hands the server settings to `Kyber.dll`, which does the hosting.
