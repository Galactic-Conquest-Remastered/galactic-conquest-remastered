# Third-party notices

Galactic Conquest's own code is under the MIT license (see `LICENSE`). Everything below keeps its owner's terms. The installer includes this file.

Galactic Conquest is a free fan project, not affiliated with or endorsed by Electronic Arts, DICE, Lucasfilm, Disney, Epic Games, the Kyber project or Nexus Mods. Star Wars and Star Wars Battlefront are trademarks of their owners.

## GPLv3 programs in the installer

These are separate programs. Galactic Conquest runs them and talks to them over local connections. It does not link to them, and they do not link to the Epic Online Services SDK.

| File | What it is |
|---|---|
| `Kyber.dll` | Our fork of the Kyber game module. The app copies it to `%ProgramData%\GalacticConquest\KyberModule\` when it starts, and Battlefront II loads it from there. The voice library, bundle index and certificate beside it are copied from the official Kyber launcher's folder, not shipped. |
| `kyber-cli\kyber_cli.exe`, `kyber-cli\rust_lib.dll` | The Kyber command-line tool. Signs in with EA and starts the game. |
| `kyber-cli\maxima-service.exe`, `kyber-cli\maxima-bootstrap.exe` | Maxima, an EA app launcher library the Kyber tool uses. |

License: GNU General Public License v3.0, in `licenses\GPL-3.0.txt`.

Source code:

- Kyber (our fork): https://github.com/harpcollins1999/Kyber. Original: https://github.com/ArmchairDevelopers/Kyber.
- Maxima: https://github.com/ArmchairDevelopers/Maxima, at the commit the fork's `CLI/ThirdParty/Maxima` submodule points to.
- How to build the command-line tool: `scripts/build/build-kyber-cli.ps1` in https://github.com/harpcollins1999/galactic-conquest-remastered.

## Epic Online Services SDK

Online lobbies and peer-to-peer play use the Epic Online Services SDK (`EOSSDK-Win64-Shipping.dll`), (c) Epic Games, Inc. It is proprietary, used under the Epic Online Services Developer Agreement, included only as part of this app and not offered under any other license. Epic provides it as is, with no warranty to players. See the agreement the installer shows (`licenses\EULA.txt`).

## UnRAR

`UnRAR.dll` unpacks .rar mods, under the UnRAR license (`licenses\UnRAR.txt`). It may not be used to recreate the RAR compression algorithm.

## Software libraries

`licenses\dependencies.txt` lists the Rust and npm packages in the app and campaign server, with their licenses.

## Fonts

The app loads its fonts from the web at startup; they are not in the installer.

- Roboto and Roboto Condensed: Google Fonts, Apache License 2.0.
- Aurebesh: `silvinor/font-aurebesh` through jsDelivr, used only as decoration.

## Models, sounds and images

`SOURCES.md` lists where each one came from, with its author and license. The MIT license does not cover any of them.

Content from STAR WARS Battlefront II, including the game mods, is not ours. You need your own copy of the game to use it.

## Nexus Mods

Mods you download from Nexus Mods and import into the app belong to their authors and have their own terms.
