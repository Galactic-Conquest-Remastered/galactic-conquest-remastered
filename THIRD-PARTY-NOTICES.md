# Third-party notices

Galactic Conquest's own code is under the MIT license (see `LICENSE`). Everything below keeps its owner's terms. The installer includes this file.

Galactic Conquest is a free fan project, not affiliated with or endorsed by Electronic Arts, DICE, Lucasfilm, Disney, Epic Games, Armchair Developers, KYBER or Nexus Mods. Star Wars and Star Wars Battlefront are trademarks of their owners.

## GPLv3 programs in the installer

These are separate programs. Galactic Conquest runs them and talks to them over local connections. It does not link to them, and they do not link to the Epic Online Services SDK.

| File | What it is |
|---|---|
| `Kyber.dll` | Our fork of the Kyber game module (disables crash uploads, throttles minimized rendering, clears reinforcement HUD across level changes, and disables the AFK kick while hosting a GC plugin campaign). The app copies it to `%ProgramData%\GalacticConquest\KyberModule\` when it starts, and Battlefront II loads it from there. The voice library, bundle index and certificate beside it are copied from the official Kyber launcher's folder, not shipped. |
| `kyber-cli\kyber_cli.exe`, `kyber-cli\rust_lib.dll` | The Kyber command-line tool. Signs in with EA and starts the game. |
| `kyber-cli\maxima-service.exe`, `kyber-cli\maxima-bootstrap.exe` | Maxima, an EA app launcher library the Kyber tool uses. |

License: GNU General Public License v3.0, in `licenses\GPL-3.0.txt`.

Source code:

- KYBER by Armchair Developers: https://github.com/ArmchairDevelopers/Kyber (our fork: https://github.com/Galactic-Conquest-Remastered/Kyber; Terms of Service: https://kyber.gg/about/tos).
- Maxima: https://github.com/ArmchairDevelopers/Maxima, at the commit the fork's `CLI/ThirdParty/Maxima` submodule points to.
- How to build the command-line tool: `scripts/build/build-kyber-cli.ps1` in https://github.com/Galactic-Conquest-Remastered/galactic-conquest-remastered.

## Epic Online Services SDK

Online lobbies and peer-to-peer play use the Epic Online Services SDK (`EOSSDK-Win64-Shipping.dll`), (c) Epic Games, Inc. It is proprietary, used under the Epic Online Services Developer Agreement, included only as part of this app and not offered under any other license. Epic provides it as is, with no warranty to players. See the agreement the installer shows (`licenses\EULA.txt`).

## UnRAR

`UnRAR.dll` unpacks .rar mods, under the UnRAR license (`licenses\UnRAR.txt`). It may not be used to recreate the RAR compression algorithm.

## Software libraries

`licenses\dependencies.txt` lists the Rust and npm packages in the app and campaign server, with their licenses.

## Shader code

The galaxy map's shaders include code from these projects, under the MIT license below:

- 3D simplex noise (`client/src/galaxy/shaders/noise.ts`), from webgl-noise (https://github.com/stegu/webgl-noise). Copyright (C) 2011 by Ashima Arts (Simplex noise). Copyright (C) 2011-2016 by Stefan Gustavson (Classic noise and others).
- 3D gradient noise with analytic derivatives (`noised` in `client/src/galaxy/planets/glsl/bakeNoise.ts`), after Inigo Quilez's "Gradient Noise 3D, Derivatives" (https://www.shadertoy.com/view/4dffRH, https://iquilezles.org/articles/gradientnoise). Copyright © 2017 Inigo Quilez.
- Card art weather by cloud type and spiral storm bands (`stormSpirals` and `weatherClouds` in `client/src/galaxy/planets/glsl/earthClouds.ts`), after the cloud painter and `stormCover` in Mundi (https://github.com/billdbrown/mundi). Copyright (c) 2026 Bill Brown.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Icons

- The Command tab's rank mark (`CommandIcon` in `client/src/ui/icons.tsx`) is `military-rank` from Tabler Icons (https://github.com/tabler/tabler-icons). Copyright (c) Paweł Kuna. MIT license, with the permission text above.

## Fonts

The app bundles its fonts locally under the SIL Open Font License, Version 1.1 (`licenses\OFL-1.1.txt`):

- Roboto and Roboto Condensed (`@fontsource/roboto`, `@fontsource/roboto-condensed`): Copyright 2011 The Roboto Project Authors.
- Aurebesh (`silvinor/font-aurebesh`, `AurebeshNL.ttf`): Copyright (c) 2022, SilvinoR, with Reserved Font Name `AUREBESH`, used only as decoration.

## Models, sounds and images

`SOURCES.md` lists where each one came from, with its author and license. The MIT license does not cover any of them.

Content from STAR WARS Battlefront II, including the game mods, is not ours. You need your own copy of the game to use it.

## Nexus Mods

Mods you download from Nexus Mods and import into the app belong to their authors and have their own terms.
