// One typed sender per command a seat may send; each returns a Task settled by the server's ack or rejection.
import type { Command, CommandType, Report } from "./wire/commands.js";
import type { PlanetId, PlayerId, ShipId, Side, Slug } from "./wire/primitives.js";
import type { ModEntry } from "./wire/settings.js";
import type { ModSync } from "./wire/view.js";
import type { CommandTask } from "./PendingCommands.js";

/** Commands only the server issues; no seat sends these (joining is `POST /join`). */
export const SERVER_ONLY_COMMANDS = ["join", "tick", "presence", "health", "bindHost", "setServerMods", "endByHost", "reload"] as const;

/** Commands a seat may send. */
export type SeatCommandType = Exclude<CommandType, (typeof SERVER_ONLY_COMMANDS)[number]>;

/** Where commands go: the live socket, or the mock session. */
export abstract class CommandSink {
  /** Delivers one command. */
  abstract send(command: Command): CommandTask;
}

/** Typed senders; the server decides who may issue each (host-only ones are refused for others). */
export class CampaignCommands {
  constructor(private readonly sink: CommandSink) {}

  /** Picks a side in the lobby. */
  switchSide(side: Side): CommandTask {
    return this.sink.send({ type: "switchSide", side });
  }

  /** Host: moves a co-op team to `side`; the AI takes the other. */
  setCoopSide(side: Side): CommandTask {
    return this.sink.send({ type: "setCoopSide", side });
  }

  /** Leaves the campaign for good. */
  leave(): CommandTask {
    return this.sink.send({ type: "leave" });
  }

  /** Stores this seat's Battlefront identity. */
  setKyberIdentity(userId: string, persona: string): CommandTask {
    return this.sink.send({ type: "setKyberIdentity", userId, persona });
  }

  /** Reports this seat's mod download progress. */
  reportModSync(sync: ModSync): CommandTask {
    return this.sink.send({ type: "reportModSync", ...sync });
  }

  /** Host: changes settings (galaxy, factions, and balance only in the lobby). */
  editSettings(patch: Record<string, unknown>): CommandTask {
    return this.sink.send({ type: "editSettings", patch });
  }

  /** Host: removes a seat (it may rejoin). */
  kick(player: PlayerId): CommandTask {
    return this.sink.send({ type: "kick", player });
  }

  /** Host: removes a seat and bars its Kyber account from this campaign. */
  ban(player: PlayerId): CommandTask {
    return this.sink.send({ type: "ban", player });
  }

  /** Host: moves a seat to a side, or off both (`null`). */
  assignSide(player: PlayerId, side: Side | null): CommandTask {
    return this.sink.send({ type: "assignSide", player, side });
  }

  /** Host: replaces the mod list (local hosting, lobby only). */
  setMods(mods: ModEntry[]): CommandTask {
    return this.sink.send({ type: "setMods", mods });
  }

  /** Host: starts the campaign, optionally naming commanders for crowded sides. */
  start(commanders: { a: PlayerId | null; b: PlayerId | null } = { a: null, b: null }): CommandTask {
    return this.sink.send({ type: "start", commanders });
  }

  /** Host: pauses the planning clock. */
  pauseClock(): CommandTask {
    return this.sink.send({ type: "pauseClock" });
  }

  /** Host: resumes the planning clock. */
  resumeClock(): CommandTask {
    return this.sink.send({ type: "resumeClock" });
  }

  /** Commander: plans one ship's hyperlane jump. */
  setOrder(ship: ShipId, to: PlanetId): CommandTask {
    return this.sink.send({ type: "setOrder", ship, to });
  }

  /** Commander: cancels a ship's jump. */
  clearOrder(ship: ShipId): CommandTask {
    return this.sink.send({ type: "clearOrder", ship });
  }

  /** Commander: builds a ship on an owned, empty planet. */
  buyShip(planet: PlanetId): CommandTask {
    return this.sink.send({ type: "buyShip", planet });
  }

  /** Commander: buys a shop row or the next upgrade rung. */
  buyItem(item: Slug): CommandTask {
    return this.sink.send({ type: "buyItem", item });
  }

  /** Commander: ends the side's turn with the planned orders. */
  confirmTurn(): CommandTask {
    return this.sink.send({ type: "confirmTurn" });
  }

  /** Commander: ends the side's turn without moving. */
  skipTurn(): CommandTask {
    return this.sink.send({ type: "skipTurn" });
  }

  /** Commander: takes back End turn while the other side still plans. */
  reopenTurn(): CommandTask {
    return this.sink.send({ type: "reopenTurn" });
  }

  /** Teammate: votes for a shop row. */
  shopVote(item: Slug): CommandTask {
    return this.sink.send({ type: "shopVote", item });
  }

  /** Teammate: takes back their shop vote. */
  clearShopVote(): CommandTask {
    return this.sink.send({ type: "clearShopVote" });
  }

  /** Teammate: votes for one ship's jump. */
  fleetVote(ship: ShipId, to: PlanetId): CommandTask {
    return this.sink.send({ type: "fleetVote", ship, to });
  }

  /** Teammate: votes to hold, clears it (`false`), or toggles (`null`). */
  holdVote(hold: boolean | null = null): CommandTask {
    return this.sink.send({ type: "holdVote", hold });
  }

  /** Calls a petition against the commander. */
  callElection(): CommandTask {
    return this.sink.send({ type: "callElection" });
  }

  /** Stands in the open petition. */
  stand(): CommandTask {
    return this.sink.send({ type: "stand" });
  }


  /** Commander: passes the office to a connected teammate. */
  handOver(successor: PlayerId): CommandTask {
    return this.sink.send({ type: "handOver", successor });
  }

  /** Casts a secret ballot. */
  castBallot(candidate: PlayerId): CommandTask {
    return this.sink.send({ type: "castBallot", candidate });
  }

  /** Gives the current battle to the AI opponent (singleplayer, or a co-op commander alone in the match). */
  surrender(): CommandTask {
    return this.sink.send({ type: "surrender" });
  }

  /** Debug: wins the current battle for the viewer's side (battle cheats). */
  winBattle(): CommandTask {
    return this.sink.send({ type: "winBattle" });
  }

  /** Host: reports the current battle's winner and stats. */
  reportBattle(winner: Side, report: Report): CommandTask {
    return this.sink.send({ type: "reportBattle", winner, ...report });
  }

  /** Host: asks the server to try again to start a battle server that failed. */
  retryBattleServer(): CommandTask {
    return this.sink.send({ type: "setBattleHost", state: "starting" });
  }
}
