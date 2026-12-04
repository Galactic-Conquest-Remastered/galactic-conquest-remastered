![Galactic Conquest Remastered](docs/images/logo.webp)

# Battlefront II Galactic Conquest Remastered

A new take on galactic conquest! 

Throughout the development of this, I aimed to match the aesthetics of Battlefront 2017 rather than go for the old nostalgic feeling of Battlefront 2005. With that design goal has also come along some updated mechanics. Purchasable reinforcements, vehicles, heroes, and upgrades to your weapons, attachments, and star cards. More than 5 different planet capture bonuses for strategic gameplay, along with a fully 3D galaxy map and a map editor to boot. 

This mod was also built to be fully configurable. I'm not a game designer, so there's definitely some balance issues here and there. Don't like how the shop is configured? Change it! And if you don't like the built in maps? You can change those too.


## Ease of Use

- **Full Singleplayer and Multiplayer Support** Fight the AI, or host a campaign. By default you host through Epic Online Services, so there's no port to open. Find public lobbies through the lobby screen. Or use Direct mode: the app opens the port on routers with UPnP, otherwise you forward it yourself.
- **No server setup.** After a one-time Kyber install, the app starts the servers and puts you and your friends in the match automatically. No having to hop back and forth between two apps.
- **Mods from Nexus or Kyber.** Download mods from Nexus Mods in your browser or with Kyber, then import them. The lobby shows which mods you still need.

## The Shop

![The shop's Reinforcements tab](docs/images/shop.jpg)

- **Buy Reinforcements** Buy reinforcements, heroes and vehicles.
  - **Shared Stock Mode** Buy a set number of reinforcements for you and your bots to use in a battle. Dying with these uses them up
  - **Unlock Forever Mode** Buy a reinforcement once, and get infinite access to them in battle thereafter. Just like Battlefront 2005
- **Upgrades.** Buy guns, attachments and star cards.

## Configuration

- **Economy Config.** Configure the price of literally everything
- **Starting kit.** Choose what each side begins with.
- **Planet bonuses.** They work while you hold the planet:
  - **Battle income:** bigger battle payouts.
  - **Shipyard:** cheaper ships, and a place to respawn your last one.
  - **Trade hub:** credits every turn.
  - **Recruitment center:** extra spawns per pack for one unit (shared stock mode only)
  - **Shop discount:** one item or upgrade costs less.
  - **Unlock:** you need the planet to buy the item.
  - **Grant:** free copies of an item, on planets you capture.

## Even Deeper Configuration

- **Map editor.** Place planets, link them and pick their battles. Or [write a galaxy by hand](docs/galaxy-config.md).
- **Gameplay config.** [Prices, rewards and packs](docs/gameplay-config.md). Share JSON files with your friends to inherit their gameplay configs.
- **Factions.** [Build your own shop](docs/faction-config.md). Useful if you want to, say, make a battlefront+ fork :)
- **Bots.** Three difficulties: Padawan, Knight and Master. + Cruel AI

## EraLocks (experimental)

Mods that keep a match inside its era. They ship for Rebels vs Empire, Republic vs CIS, Resistance vs First Order, and Empire vs CIS. Some matchups may not work yet.

This allows clone wars battles on Tatooine, rebels vs empire on naboo, etc.

## Installation

1. Install the official [Kyber launcher](https://kyber.gg) and play one Battlefront II match with it. Galactic Conquest copies a few files that Kyber sets up on its first run, so it won't work until you've done this.
2. Download the setup `.exe` from the [latest release](https://github.com/harpcollins1999/galactic-conquest-remastered/releases/latest) and run it. Our own Kyber module comes with it. The installer isn't code-signed, so Windows may warn first. See [Antivirus warnings](#antivirus-warnings).

To run your own dedicated server, see [Run an external server](docs/external-server.md). This is untested, so it might not work.

### Forking and building from source

This project is free to fork and modify, and we encourage it. The [forking guide](FORKING.md) covers setup, assets and running the app.

- The game art, sound and music aren't in the repo. Run `npm run assets:placeholders`, or `npm run assets:import` to copy them from an installed app. See [FORKING.md](FORKING.md), and [ASSETS.md](ASSETS.md) to add your own.
- The installer build needs every asset and some `.ogg` music to be real files.
- Epic hosting needs the Epic Online Services SDK and your own `EOS_*` values in `.env`. Without them, Direct mode still works.

### Antivirus warnings

Windows Defender and VirusTotal flag the app. This is likely because of the modified Kyber DLL that we install alongside the app. To check that code, look at our [fork](](https://github.com/harpcollins1999/Kyber))


## Trailer

[![Galactic Conquest Remastered trailer](https://img.youtube.com/vi/AWPjb5NkJRk/hqdefault.jpg)](https://youtu.be/AWPjb5NkJRk)

## Before you play

- **IOI is required.** The game may crash without it. Expanded maps need IOI 7.02.
- **Battlefront+ works, but not with the shop or era locks.** Make sure the shop and 'expanded maps' are disabled
- **The official Kyber launcher is required.** Play one match with it before you start Galactic Conquest (see [Installation](#installation)). Galactic Conquest keeps its own Kyber module in `%ProgramData%\GalacticConquest\KyberModule`, so the two don't overwrite each other.
- **Expect bugs.** [Report them](https://github.com/harpcollins1999/galactic-conquest-remastered/issues) and say what you did.

## Privacy

- No analytics. We run no servers and collect nothing.
- The host's PC keeps the campaign, chat, player names, and EA and Kyber IDs. Kyber IDs are stored to put each player on their side's team in battle, credit their battle stats, and keep track of players you ban from GC matches.
- In Direct mode, the app opens a port on the host's router, and everyone with the join code sees the host's IP (the join code IS the host's IP).
- Epic, EA, Kyber, Google Fonts and jsDelivr see your IP when the app uses them.

Details are in the [privacy notice](PRIVACY.md).

## AI disclosure

Built with Claude. 

## Credits

Menu sounds, shop pictures, star cards and planet art come from STAR WARS Battlefront II (2017). [SOURCES.md](SOURCES.md) lists everything, including the ship models and their authors.

Built on [Kyber](https://github.com/harpcollins1999/Kyber) (our fork). This mod would not even be close to possible without Kyber!

Eralock mods made with the Frosty toolsuite. 

Fonts: Roboto, Roboto Condensed and `silvinor/font-aurebesh`. Everything else is in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Galactic Conquest is an unofficial, non-commercial fan project. It isn't affiliated with or endorsed by Lucasfilm, Disney, Electronic Arts, DICE, Epic Games, KYBER or Nexus Mods. STAR WARS and related names belong to their owners.

## License

Our code is [MIT](LICENSE). Third-party code, game assets and models are not, and keep their own terms.
