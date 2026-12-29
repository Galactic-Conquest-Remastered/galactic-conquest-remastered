// DEV-only `?movetest=1` board: enemy ships beside the viewer's first ship, with commander orders that stick.
import { Task } from "true-myth/task";
import { CommandSink } from "../../net/CampaignCommands.js";
import type { ConquestSessionStore } from "../../net/ConquestSessionStore.js";
import type { CommandTask } from "../../net/PendingCommands.js";
import type { Command } from "../../net/wire/commands.js";
import type { CampaignView } from "../../net/wire/view.js";

/** Worlds that each get one enemy ship, both one lane from the Rebel ship at Naboo. */
const ENEMY_WORLDS = ["graveyard", "sullust"];
/** Turn time of the move test, so the clock never runs out mid-check. */
const HOUR_MS = 3_600_000;

/** The starting board of the move test: enemy ships added, no orders yet, and an hour on the turn timer. */
export function moveTestBoard(view: CampaignView): CampaignView {
  const side = view.you?.side ?? "a";
  const enemy = side === "a" ? "b" : "a";
  const own = view.fleets[side];
  const other = view.fleets[enemy];
  const added = ENEMY_WORLDS.map((planet, index) => ({ ...other.ships[0]!, id: String(other.ships.length + index + 1), planet, order: null }));
  return {
    ...view,
    clock: view.clock ? { ...view.clock, deadline: view.serverTime + HOUR_MS, pausedRemainingMs: null, secondsLeft: HOUR_MS / 1000 } : null,
    fleets: {
      ...view.fleets,
      [side]: { ...own, ships: own.ships.map((ship) => ({ ...ship, order: null })) },
      [enemy]: { ...other, ships: [...other.ships, ...added] },
    },
  };
}

/** Applies ship orders to the mock view and acks every command; turns do not resolve. */
export class MoveTestSink extends CommandSink {
  constructor(private readonly store: ConquestSessionStore) {
    super();
  }

  /** Sets or clears a ship's order as the server would, without checking rules. */
  send(command: Command): CommandTask {
    if (command.type === "setOrder") this.order(command.ship, command.to);
    if (command.type === "clearOrder") this.order(command.ship, null);
    return Task.resolve<void, never>(undefined) as CommandTask;
  }

  /** Publishes the view with one of the viewer's ships re-ordered. */
  private order(ship: string, to: string | null): void {
    const { view, version } = this.store.getSnapshot();
    const side = view?.you?.side;
    if (!view || !side) return;
    const fleet = view.fleets[side];
    const ships = fleet.ships.map((row) => (row.id === ship ? { ...row, order: to } : row));
    this.store.update({ view: { ...view, fleets: { ...view.fleets, [side]: { ...fleet, ships } } }, version: version + 1 });
  }
}
