// Galaxy view mapping over Rust-generated views: layout joins, fleets, commanders, battle chip, clock, and effect feeds.
import { describe, expect, it } from "vitest";
import { EventLog } from "../../net/EventLog.js";
import { GalaxyViewMapper } from "./GalaxyViewMapper.js";
import { MAP_SPREAD } from "./presentation.js";
import { fixtureGalaxy, fixtureView } from "./testing/fixtureViews.js";

describe("GalaxyViewMapper", () => {
  it("joins galaxy layout with the server's live planet marks and payouts", async () => {
    const view = await fixtureView();
    const galaxy = GalaxyViewMapper.instance.map({ view, events: EventLog.empty() });
    const corellia = galaxy.planets.find((planet) => planet.id === "corellia")!;
    const layout = view.galaxy.planets.find((planet) => planet.id === "corellia")!.layout;
    expect(corellia.x).toBe(layout.x * MAP_SPREAD);
    expect(corellia.attackWinReward).toBe(980);
    expect(corellia.bonuses).toContainEqual({ type: "shop-discount", itemId: "empire-death-trooper", itemName: "Death Trooper", percent: 10 });
    expect(galaxy.planets.find((planet) => planet.id === "anoat")?.capturable).toBe(false);
    expect(galaxy.planets).toHaveLength(view.galaxy.planets.length);
  });

  it("maps the viewer's fleet with orders and votes, and the enemy fleet as the server filtered it", async () => {
    const own = await fixtureGalaxy("view-planning-seat0");
    const ownA = own.fleets.find((fleet) => fleet.side === "a")!;
    expect(ownA.ships.map((ship) => [ship.id, ship.planetId, ship.order])).toEqual([
      ["1", "naboo", { kind: "move", to: "fondor" }],
      ["2", "moncala", null],
    ]);
    expect(ownA.name).toBe("Rebel Alliance Fleet");
    const enemy = await fixtureGalaxy("view-planning-seat1");
    const seenA = enemy.fleets.find((fleet) => fleet.side === "a")!;
    expect(seenA.ships.map((ship) => [ship.id, ship.order])).toEqual([["1", null]]);
  });

  it("reads the viewer's own seat flags and vote from the view", async () => {
    const commander = await fixtureGalaxy("view-planning-seat0");
    expect(commander.isCommander).toBe(true);
    expect(commander.voters).toBe(3);
    const teammate = await fixtureGalaxy("view-planning-seat3");
    expect(teammate.isCommander).toBe(false);
    expect(teammate.myVote).toEqual({ fleetId: "2", target: "kashyyyk" });
  });

  it("flags a commander's bad link and grace countdown from the server row", async () => {
    const galaxy = await fixtureGalaxy("view-cmdr-losing");
    const enemy = galaxy.commanders.find((row) => row.side === "b")!;
    expect(enemy).toMatchObject({ connectionStatus: "losing", rttMs: 490, graceSecondsLeft: 4, badConnection: true });
  });

  it("shows the viewer's succession notice", async () => {
    const galaxy = await fixtureGalaxy("view-succession");
    expect(galaxy.commanderSuccession).toMatchObject({
      side: "a",
      previousName: "Dev_Rebel",
      successorName: "Wedge_A",
      isLocalSuccessor: true,
      reason: "disconnected",
    });
  });

  it("labels the live battle and the last result for the viewer", async () => {
    const live = await fixtureGalaxy("view-battle");
    expect(live.battle).toMatchObject({ kind: "ready", planetId: "naboo", label: "Ground battle · Naboo", lastResult: null });
    const after = await fixtureGalaxy("view-battle-lost");
    expect(after.battle.outcome).toBe("defeat");
    expect(after.battle.lastResult).toMatchObject({ outcome: "defeat", winnerName: "Galactic Empire", eliminations: 18, deaths: 3 });
  });

  it("counts the turn clock down against the server clock", async () => {
    const view = await fixtureView();
    const deadline = view.clock!.deadline!;
    const galaxy = GalaxyViewMapper.instance.map({ view, events: EventLog.empty(), nowMs: deadline - 12_500 });
    expect(galaxy.secondsLeft).toBe(13);
    expect(galaxy.turnClock.lengthSeconds).toBe(view.settings.gameplay.turnSeconds);
  });

  it("gives a planning clock with no deadline or paused remainder no length, as singleplayer has no turn timer", async () => {
    const view = await fixtureView();
    const untimed = { ...view, clock: { ...view.clock!, deadline: null, pausedRemainingMs: null, secondsLeft: 0 } };
    const galaxy = GalaxyViewMapper.instance.map({ view: untimed, events: EventLog.empty() });
    expect(galaxy.turnClock.lengthSeconds).toBe(0);
  });

  it("turns destroy and capture events into numbered feeds with the battle's attacker", async () => {
    const view = await fixtureView();
    const log = EventLog.empty().append(
      9,
      [
        { type: "shipDestroyed", side: "b", ship: "1", planet: "kuat" },
        { type: "planetCaptured", planet: "kuat", from: "b", to: "a" },
        {
          type: "battleEnded",
          fight: { planet: "kuat", attacker: "a", attackerShip: "1", defender: "b", stage: "orbit", map: "m", mode: "Mode1" },
          winner: "a",
        },
      ],
      3000,
      view.serverTime,
    );
    const galaxy = GalaxyViewMapper.instance.map({ view, events: log });
    expect(galaxy.destructions).toEqual([
      { seq: 1, turn: view.turn, side: "b", fleetId: "1", planetId: "kuat", fromPlanetId: null, actorSide: "a" },
    ]);
    expect(galaxy.captures).toEqual([{ seq: 2, turn: view.turn, planetId: "kuat", fromSide: "b", toSide: "a", actorSide: "a" }]);
    expect(galaxy.motionUntil).toBe(view.serverTime + 3000);
  });
});
