// Diff detection, resolution order, and the idle timeout for ship motion.
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterMotion, MotionGate, type MotionAction, type ShipSpot } from "./MotionGate.js";

/** Test-only kind:side key; none of these tests queue a capture, which has no side. */
function kindSide(action: MotionAction): string {
  if (!("side" in action)) throw new Error("unexpected capture action");
  return `${action.kind}:${action.side}`;
}

/** Test-only kind:side:id key; none of these tests queue a capture, which has no side/id. */
function kindSideId(action: MotionAction): string {
  if (!("side" in action)) throw new Error("unexpected capture action");
  return `${action.kind}:${action.side}:${action.id}`;
}

const A1: ShipSpot = { id: "1", side: "a", planetId: "sullust" };
const A2: ShipSpot = { id: "2", side: "a", planetId: "hoth" };
const B1: ShipSpot = { id: "1", side: "b", planetId: "kuat" };

function gateAt(now: () => number): MotionGate {
  return new MotionGate({ now, durationMs: 1200, safetyMs: 8000 });
}

describe("MotionGate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("settles a planet once nothing left to play concerns it, and never while held", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1], "a", 0);
    gate.ingest([{ ...A1, planetId: "kuat" }], "a", 0);
    expect([gate.settled("kuat"), gate.settled("hoth"), gate.settled()]).toEqual([false, true, false]);
    gate.reset();
    expect(gate.settled("kuat")).toBe(true);
    gate.hold(true);
    expect(gate.settled("kuat")).toBe(false);
  });

  it("baselines the first snapshot without animating", () => {
    const gate = gateAt(() => 0);
    expect(gate.ingest([A1, A2], "a")).toBe(false);
    expect(gate.busy).toBe(false);
    expect(gate.sequence()).toEqual([]);
  });

  it("plays a new destruction at the origin world, then fades in the regenerated ship at turn start", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [] });
    gate.ingest([B1], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
    });
    // The lost hull is kept as a ghost, jumps to the battle world first, then explodes there.
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy"]);
    expect(gate.sequence()[0]).toMatchObject({ fromPlanetId: "sullust", toPlanetId: "kuat" });
    expect(gate.sequence()[1]).toMatchObject({ planetId: "kuat", seq: 1 });
    expect(gate.ghostShips()).toEqual([{ id: "1", side: "a", planetId: "kuat" }]);
    gate.reset();

    const next = gateAt(() => 0);
    next.ingest([B1], "a", 0, { turn: 3, phase: "resolving", destructions: [] });
    next.ingest([B1, { ...A1, id: "9", planetId: "yavin", regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      viewerSide: "a",
      destructions: [],
    });
    expect(next.queuedAlpha("a", "9") === 0 || next.purchaseActive()?.action.regen).toBeTruthy();
    next.reset();
  });

  it("plays a battle result before the other side's later move", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [] });
    // A lost a battle it started, then B moved in the same snapshot.
    gate.ingest([{ ...B1, planetId: "naboo" }], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust", actorSide: "a" }],
    });
    expect(gate.sequence().map(kindSide)).toEqual(["move:a", "destroy:a", "move:b"]);
    gate.reset();
  });

  it("plays a planet capture after its battle's destroy, keeping the old owner pending until it finishes", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    // A wins an orbit fight on "corellia": B's hull dies there and the (enemy-owned) planet flips to A.
    gate.ingest([A1], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "b", fleetId: "1", planetId: "corellia", actorSide: "a" }],
      captures: [{ seq: 1, planetId: "corellia", fromSide: "b", toSide: "a", actorSide: "a" }],
    });
    // B's hull (a ghost: the server already removed it) flies from its last-seen world to the battle, then dies.
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "capture"]);
    expect(gate.pendingPlanetOwner("corellia")).toBe("b");
    gate.reset();
    expect(gate.pendingPlanetOwner("corellia")).toBeUndefined();
  });

  it("hasPendingTurnAnimation clears once a battle's own destroy/capture finish, even with a trailing regen still queued", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    // A's battle destroys B and captures corellia.
    gate.ingest([A1], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "b", fleetId: "1", planetId: "corellia", actorSide: "a" }],
      captures: [{ seq: 1, planetId: "corellia", fromSide: "b", toSide: "a", actorSide: "a" }],
    });
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "capture"]);
    expect(gate.hasPendingTurnAnimation()).toBe(true);

    // Turn 4 begins: B's wiped-out fleet regenerates a fresh hull, queued behind the still-unplayed
    // destroy/capture from this same battle (the destructions/captures list is unchanged, so those
    // are not re-queued — only the new regen gets added).
    gate.ingest([A1, { id: "9", side: "b", planetId: "kuat", regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      viewerSide: "a",
      destructions: [{ seq: 1, side: "b", fleetId: "1", planetId: "corellia", actorSide: "a" }],
      captures: [{ seq: 1, planetId: "corellia", fromSide: "b", toSide: "a", actorSide: "a" }],
    });
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "capture", "purchase"]);
    expect(gate.hasPendingTurnAnimation()).toBe(true);

    // Drain the ghost-move, destroy, and capture (3 actions) — not the trailing regen behind them.
    gate.tick(1201);
    gate.tick(2602);
    gate.tick(3903);
    expect(gate.sequence().map((a) => a.kind)).toEqual(["purchase"]);
    // The battle's own animation is fully played: this is exactly what lets the battle banner and
    // the campaign winner reveal right here, instead of waiting for the regen too.
    expect(gate.hasPendingTurnAnimation()).toBe(false);
    gate.reset();
  });

  it("gates a battle's own result before a later-chained battle's move ever starts playing", () => {
    const gate = gateAt(() => 0);
    const defeat = {
      outcome: "defeat" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "kuat",
      label: "Orbit battle · Kuat",
      eliminations: null,
      deaths: null,
    };
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    // A surrenders at "kuat": A's hull dies there. This is battle 1's own resolution.
    gate.ingest([B1], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      captures: [],
      historyCount: 5,
      lastResult: defeat,
    });
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "result"]);
    // Drain the ghost-move and the destroy; the gate becomes active right behind them.
    gate.tick(1201);
    gate.tick(2602);
    expect(gate.sequence().map((a) => a.kind)).toEqual(["result"]);
    expect(gate.hasPendingTurnAnimation()).toBe(false);

    // B's fleet now arrives at the player's planet for a second, chained battle — queued behind the
    // still-unreleased gate. Ticking (any amount) must not let it start while the gate holds.
    gate.ingest([{ ...B1, planetId: "sullust" }], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      captures: [],
      historyCount: 5,
      lastResult: defeat,
    });
    expect(gate.sequence().map((a) => a.kind)).toEqual(["result", "move"]);
    gate.tick(2700);
    gate.tick(3400);
    expect(gate.sequence().map((a) => a.kind)).toEqual(["result", "move"]);
    expect(gate.hasPendingTurnAnimation()).toBe(false);

    // Only once the HUD has shown and dismissed battle 1's result does battle 2's move play.
    gate.releaseResultGate();
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move"]);
    expect(gate.hasPendingTurnAnimation()).toBe(true);
    gate.reset();
  });

  it("keeps a comeback queued behind a result card however long the card is read", () => {
    vi.useFakeTimers();
    let now = 0;
    const gate = gateAt(() => now);
    const defeat = {
      outcome: "defeat" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "kuat",
      label: "Orbit battle · Kuat",
      durationSeconds: null,
      kills: null,
      eliminations: null,
      deaths: null,
    };
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [] });
    gate.ingest([B1, { ...A2, regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      historyCount: 5,
      lastResult: defeat,
      comebacks: { a: { battle: 5, shipId: "2", onRespawn: true }, b: null },
    });
    for (let step = 0; step < 300; step++) {
      now += 1000;
      vi.advanceTimersByTime(1000);
      gate.tick(now);
    }
    expect(gate.sequence().map((a) => a.kind)).toEqual(["result", "purchase"]);
    gate.releaseResultGate();
    expect(gate.activeAction()).toMatchObject({ kind: "purchase", id: "2", comeback: true });
    // The cap is back once the card is gone.
    vi.advanceTimersByTime(60_000);
    expect(gate.busy).toBe(false);
    gate.reset();
  });

  it("queues a battle's result gate before the turn-start regen that arrives in the same snapshot", () => {
    const gate = gateAt(() => 0);
    const defeat = {
      outcome: "defeat" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "kuat",
      label: "Orbit battle · Kuat",
      eliminations: null,
      deaths: null,
    };
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    gate.ingest([B1, { id: "9", side: "a", planetId: "yavin", regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      viewerSide: "a",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      captures: [],
      historyCount: 5,
      lastResult: defeat,
    });
    // The regen fade-in must play only after the player has seen and dismissed the defeat.
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "result", "purchase"]);
    expect(gate.isBattleSettling()).toBe(true);
    gate.tick(1201);
    gate.tick(2602);
    // The result gate is active: hulls must still hold their heading until it is released.
    expect(gate.isBattleSettling()).toBe(true);
    gate.releaseResultGate();
    expect(gate.isBattleSettling()).toBe(false);
    gate.reset();
  });

  it("plays a won battle's blast, then its capture, then the banner, then the rest of the turn", () => {
    const gate = gateAt(() => 0);
    const victory = {
      outcome: "victory" as const,
      winner: "a" as const,
      winnerName: "Rebels",
      planetId: "kuat",
      label: "Orbit battle · Kuat",
      eliminations: null,
      deaths: null,
    };
    const B2: ShipSpot = { id: "2", side: "b", planetId: "naboo" };
    gate.ingest([{ ...A1, planetId: "kuat" }, B1, B2], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    // One server change: A wins at Kuat (B1 dies, Kuat flips), resolution resumes and B2 jumps.
    gate.ingest([{ ...A1, planetId: "kuat" }, { ...B2, planetId: "hoth" }], "a", 0, {
      turn: 3,
      phase: "resolving",
      viewerSide: "a",
      destructions: [{ seq: 1, side: "b", fleetId: "1", planetId: "kuat", actorSide: "a" }],
      captures: [{ seq: 2, planetId: "kuat", fromSide: "b", toSide: "a", actorSide: "a" }],
      historyCount: 1,
      lastResult: victory,
    });
    expect(gate.sequence().map((a) => a.kind)).toEqual(["destroy", "capture", "result", "move"]);
    gate.tick(1400);
    expect(gate.captureActive()).not.toBeNull();
    gate.tick(2700);
    expect(gate.pendingResultGate()?.result).toBe(victory);
    gate.tick(6000);
    expect(gate.flight()).toBeNull();
    gate.releaseResultGate();
    expect(gate.flight()?.move).toMatchObject({ side: "b", id: "2", toPlanetId: "hoth" });
    gate.reset();
  });

  it("plays purchased fleets first, then the auto-won defence and the defender's own move", () => {
    const gate = gateAt(() => 0);
    const victory = {
      outcome: "victory" as const,
      winner: "a" as const,
      winnerName: "Rebels",
      planetId: "hoth",
      label: "Orbit battle · Hoth",
      eliminations: null,
      deaths: null,
    };
    gate.ingest([A1, A2, B1], "b", 0, { turn: 3, phase: "planning", viewerSide: "a", destructions: [], captures: [] });
    // One server change (debug skip): B1 jumps into A2's Hoth and dies, B buys a ship, A1 takes neutral Naboo, turn 4 opens.
    gate.ingest([{ ...A1, planetId: "naboo" }, A2, { id: "5", side: "b", planetId: "kuat", purchasedTurn: 3 }], "b", 0, {
      turn: 4,
      phase: "planning",
      viewerSide: "a",
      destructions: [{ seq: 2, side: "b", fleetId: "1", planetId: "hoth", fromPlanetId: "kuat", actorSide: "b" }],
      captures: [{ seq: 5, planetId: "naboo", fromSide: null, toSide: "a", actorSide: "a" }],
      historyCount: 1,
      lastResult: victory,
    });
    const order = gate.sequence().map((action) => ("side" in action ? `${action.kind}:${action.side}` : action.kind));
    expect(order).toEqual(["purchase:b", "move:b", "destroy:b", "result", "move:a", "capture"]);
    gate.reset();
  });

  it("plays a newly purchased fleet first even when a move on the same turn starts a live battle", () => {
    const gate = gateAt(() => 0);
    const defeat = {
      outcome: "defeat" as const,
      winner: "a" as const,
      winnerName: "Rebels",
      planetId: "hoth",
      label: "Orbit battle · Hoth",
      eliminations: null,
      deaths: null,
    };
    const bought: ShipSpot = { id: "5", side: "b", planetId: "kuat", purchasedTurn: 3 };
    gate.ingest([A1, A2, B1], "b", 0, { turn: 3, phase: "planning", viewerSide: "a", destructions: [], captures: [] });
    // B1 invades Hoth; the battle starts and reveals B's new ship, which plays before the move.
    gate.ingest([A1, A2, { ...B1, planetId: "hoth" }, bought], "b", 0, { turn: 3, phase: "battle", viewerSide: "a", destructions: [], captures: [] });
    expect(gate.sequence().map((action) => action.kind)).toEqual(["purchase", "move"]);
    expect(gate.sequence()[0]).toMatchObject({ side: "b", id: "5", fadeIn: true });
    gate.tick(60_000);
    // Minutes later the battle reports: B1 dies, and the already-played purchase is not replayed.
    gate.ingest([A1, A2, bought], "b", 0, {
      turn: 3,
      phase: "resolving",
      viewerSide: "a",
      destructions: [{ seq: 3, side: "b", fleetId: "1", planetId: "hoth", actorSide: "b" }],
      captures: [],
      historyCount: 1,
      lastResult: defeat,
    });
    expect(gate.sequence().map((action) => action.kind)).toEqual(["destroy", "result"]);
    gate.reset();
  });

  it("covers the server's playback floor only for snapshots whose playback it queued", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "planning", motionUntil: 0 });
    gate.ingest([{ ...A1, planetId: "hoth" }, B1], "a", 0, { turn: 3, phase: "resolving", motionUntil: 20_000 });
    expect(gate.covers(20_000)).toBe(true);
    // A later floor with nothing new to diff (a missed snapshot) is not covered.
    expect(gate.covers(35_000)).toBe(false);
    gate.reset();
    expect(gate.covers(20_000)).toBe(false);
  });

  it("plays a new campaign's first destruction and result once reset, despite a higher seq left by the last one", () => {
    const gate = gateAt(() => 0);
    const defeat = {
      outcome: "defeat" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "kuat",
      label: "Ground battle · Kuat",
      eliminations: null,
      deaths: null,
    };
    // Campaign 1 (e.g. the duel) ends having played destruction seq 3.
    gate.ingest([A1, B1], "a", 0, { turn: 1, phase: "resolving", destructions: [], captures: [] });
    gate.ingest([B1], "a", 0, {
      turn: 1,
      phase: "resolving",
      destructions: [{ seq: 3, side: "a", fleetId: "1", planetId: "kuat" }],
      captures: [],
      historyCount: 3,
      lastResult: defeat,
    });
    // Campaign 2 starts: the overlay resets the shared gate, then baselines and loses its first battle (seq 1).
    gate.reset();
    gate.ingest([A1, B1], "a", 0, { turn: 1, phase: "resolving", destructions: [], captures: [] });
    gate.ingest([B1], "a", 0, {
      turn: 1,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat" }],
      captures: [],
      historyCount: 1,
      lastResult: defeat,
    });
    // Ghost flight to the battle world, its blast, then the result barrier (without the reset, seq 1 <= 3 was dropped).
    expect(gate.sequence().map((a) => a.kind)).toEqual(["move", "destroy", "result"]);
    gate.reset();
  });

  it("keeps a paused gate's own result/winner payload immutable even once a later battle is ingested behind it", () => {
    const gate = gateAt(() => 0);
    const defeat = {
      outcome: "defeat" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "kuat",
      label: "Orbit battle · Kuat",
      eliminations: null,
      deaths: null,
    };
    const victory = {
      outcome: "victory" as const,
      winner: "b" as const,
      winnerName: "CIS",
      planetId: "sullust",
      label: "Ground battle · Sullust",
      eliminations: null,
      deaths: null,
    };
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], captures: [] });
    gate.ingest([B1], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      captures: [],
      historyCount: 5,
      lastResult: defeat,
      winner: null,
    });
    gate.tick(1201);
    gate.tick(2602);
    const gate1 = gate.pendingResultGate();
    expect(gate1).toMatchObject({ historyCount: 5, result: defeat, winner: null });

    // A second, faster-resolving battle — one that happens to end the campaign — gets ingested and
    // queued behind gate 1, which is still unreleased. Gate 1's own payload must not shift to reflect it.
    gate.ingest([{ ...B1, planetId: "sullust" }], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }],
      captures: [],
      historyCount: 5,
      lastResult: defeat,
      winner: null,
    });
    gate.ingest([], "a", 0, {
      turn: 3,
      phase: "resolving",
      destructions: [
        { seq: 1, side: "a", fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" },
        { seq: 2, side: "a", fleetId: "2", planetId: "sullust", fromPlanetId: "sullust" },
      ],
      captures: [],
      historyCount: 6,
      lastResult: victory,
      winner: "b",
    });
    expect(gate.pendingResultGate()).toBe(gate1);
    expect(gate.pendingResultGate()).toMatchObject({ historyCount: 5, result: defeat, winner: null });
    gate.reset();
  });

  it("plays a regenerated ship last, after the other side's moves", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [] });
    // Turn 4 starts: B moves, and A's lost ship regenerates at its capital.
    gate.ingest([A1, { ...B1, planetId: "naboo" }, { ...A1, id: "9", planetId: "yavin", regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      viewerSide: "a",
      destructions: [],
    });
    const kinds = gate.sequence().map(kindSide);
    expect(kinds[kinds.length - 1]).toBe("purchase:a");
    expect(kinds.indexOf("move:b")).toBeLessThan(kinds.length - 1);
    gate.reset();
  });

  it("announces a comeback on a ship still on the map once, after the battle and before the regens", () => {
    const gate = gateAt(() => 0);
    const none = { a: null, b: null };
    gate.ingest([A1, A2, B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], comebacks: none });
    // A loses A1 at kuat; A2 still stands at hoth, so the bonus is shown there.
    const comebacks = { a: { battle: 2, shipId: "2", onRespawn: false }, b: null };
    const lost = [{ seq: 1, side: "a" as const, fleetId: "1", planetId: "kuat", fromPlanetId: "sullust" }];
    gate.ingest([A2, B1], "a", 0, { turn: 3, phase: "resolving", destructions: lost, comebacks });
    const beat = gate.sequence().find((action) => action.kind === "purchase");
    expect(beat).toMatchObject({ side: "a", id: "2", fadeIn: false, comeback: true });
    expect(gate.sequence().map(kindSide).slice(-1)).toEqual(["purchase:a"]);
    // A later snapshot with the same bonus does not replay it.
    gate.ingest([A2, { ...B1, planetId: "naboo" }], "a", 0, { turn: 3, phase: "resolving", destructions: lost, comebacks });
    expect(gate.sequence().filter((action) => action.kind === "purchase")).toHaveLength(1);
    gate.reset();
  });

  it("rides a comeback on the side's respawn instead of a beat of its own", () => {
    const gate = gateAt(() => 0);
    gate.ingest([B1], "a", 0, { turn: 3, phase: "resolving", destructions: [], comebacks: { a: { battle: 2, shipId: null, onRespawn: false }, b: null } });
    expect(gate.sequence()).toEqual([]);
    gate.ingest([B1, { ...A1, id: "9", planetId: "yavin", regeneratedTurn: 4 }], "a", 0, {
      turn: 4,
      phase: "planning",
      destructions: [],
      comebacks: { a: { battle: 2, shipId: "9", onRespawn: true }, b: null },
    });
    const beats = gate.sequence().filter((action) => action.kind === "purchase");
    expect(beats).toHaveLength(1);
    expect(beats[0]).toMatchObject({ id: "9", regen: true, comeback: true, fadeIn: true });
    gate.reset();
  });

  it("does not replay a comeback the first snapshot already held", () => {
    const gate = gateAt(() => 0);
    const comebacks = { a: { battle: 2, shipId: "1", onRespawn: false }, b: null };
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "planning", comebacks });
    gate.ingest([A1, { ...B1, planetId: "naboo" }], "a", 0, { turn: 3, phase: "resolving", comebacks });
    expect(gate.sequence().some((action) => action.kind === "purchase")).toBe(false);
    gate.reset();
  });

  it("shows a waiting ship once each turn, fading it in the first time, and never as a jump", () => {
    let now = 0;
    const gate = gateAt(() => now);
    const wait = (turns: number) => [{ id: "9", side: "a" as const, planetId: "yavin", turns }];
    gate.ingest([A1, B1], "a", 0, { turn: 3, phase: "planning" });
    gate.ingest([B1], "a", 0, { turn: 4, phase: "planning", waiting: wait(2) });
    expect(gate.sequence()).toMatchObject([{ kind: "purchase", id: "9", waiting: 2, fadeIn: true, fadeTo: 0.2 }]);
    expect(gate.purchaseActive(1650)?.fade).toBe(0.2);
    now = 2000;
    gate.tick();
    expect(gate.busy).toBe(false);
    // The same turn again (a buy) replays nothing.
    gate.ingest([B1, A2], "a", now, { turn: 4, phase: "planning", waiting: wait(2) });
    expect(gate.busy).toBe(false);
    gate.ingest([B1, A2], "a", now, { turn: 5, phase: "planning", waiting: wait(1) });
    expect(gate.sequence()).toMatchObject([{ kind: "purchase", id: "9", waiting: 1, fadeIn: false }]);
    expect(gate.purchaseActive(now)?.fade).toBe(0.2);
    gate.reset();
  });

  it("does not replay a wait the first snapshot already held", () => {
    const gate = gateAt(() => 0);
    const waiting = [{ id: "9", side: "a" as const, planetId: "yavin", turns: 1 }];
    gate.ingest([B1], "a", 0, { turn: 4, phase: "planning", waiting });
    gate.ingest([B1], "a", 0, { turn: 4, phase: "resolving", waiting });
    expect(gate.busy).toBe(false);
    gate.reset();
  });

  it.each([
    ["where it waited", "yavin", 0.2],
    ["at another world", "hoth", 0],
  ])("returns a waited ship %s", (_, planetId, from) => {
    const gate = gateAt(() => 0);
    gate.ingest([B1], "a", 0, { turn: 4, phase: "planning", waiting: [{ id: "9", side: "a", planetId: "yavin", turns: 1 }] });
    gate.ingest([B1, { id: "9", side: "a", planetId, regeneratedTurn: 5 }], "a", 0, { turn: 5, phase: "planning", waiting: [] });
    expect(gate.sequence()).toMatchObject([{ kind: "purchase", id: "9", regen: true }]);
    expect(gate.purchaseActive(0)?.fade).toBe(from);
    expect(gate.purchaseActive(1650)?.fade).toBe(1);
    gate.reset();
  });

  it("queues planet changes in first-mover then id order", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1, A2, B1], "b");
    gate.ingest(
      [
        { ...A2, planetId: "bespin" },
        { ...A1, planetId: "endor" },
        { ...B1, planetId: "naboo" },
      ],
      "b",
    );
    expect(gate.sequence().map((a) => kindSideId(a).replace(/^move:/, ""))).toEqual(["b:1", "a:1", "a:2"]);
    expect(gate.parkedPlanet("a", "2")).toBe("hoth");
    expect(gate.parkedPlanet("b", "1")).toBeNull();
    gate.reset();
  });

  it("ignores spawns and ships that stayed put", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1], "a");
    expect(gate.ingest([A1, A2], "a")).toBe(false);
    expect(gate.busy).toBe(false);
  });

  it("plays one move at a time and then resolves whenIdle", async () => {
    let now = 0;
    const gate = gateAt(() => now);
    gate.ingest([A1, B1], "a");
    gate.ingest(
      [
        { ...A1, planetId: "corellia" },
        { ...B1, planetId: "naboo" },
      ],
      "a",
    );
    let done = false;
    const pending = gate.whenIdle().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    expect(gate.flight(0)?.move.id).toBe("1");
    expect(gate.flight(0)?.move.side).toBe("a");
    expect(gate.flight(600)?.t).toBeGreaterThan(0.4);
    expect(gate.flight(600)?.t).toBeLessThan(0.7);

    now = 1200;
    gate.tick(1200);
    expect(gate.flight(1200)?.move.side).toBe("b");
    expect(gate.parkedPlanet("b", "1")).toBeNull();

    now = 2400;
    gate.tick(2400);
    expect(gate.busy).toBe(false);
    await pending;
    expect(done).toBe(true);
    await expect(gate.whenIdle()).resolves.toBeUndefined();
  });

  it("does not queue the same snapshot twice", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1], "a");
    const moved = [{ ...A1, planetId: "corellia" }];
    expect(gate.ingest(moved, "a")).toBe(true);
    expect(gate.ingest(moved, "a")).toBe(false);
    expect(gate.sequence()).toHaveLength(1);
    gate.reset();
  });

  it("drops a stuck sequence on the safety timeout", () => {
    vi.useFakeTimers();
    const gate = new MotionGate({ now: () => 0, durationMs: 1200, safetyMs: 8000 });
    gate.ingest([A1], "a");
    gate.ingest([{ ...A1, planetId: "corellia" }], "a");
    expect(gate.busy).toBe(true);
    vi.advanceTimersByTime(8000);
    expect(gate.busy).toBe(false);
    expect(gate.sequence()).toEqual([]);
  });

  it("holds a sequence while the map is off screen and plays it in order once released", () => {
    vi.useFakeTimers();
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1200, safetyMs: 8000 });
    gate.hold(true);
    gate.ingest([A1], "a");
    gate.ingest([{ ...A1, planetId: "corellia" }], "a", now);
    expect(gate.busy).toBe(true);
    expect(gate.activeAction()).toBeNull();
    now = 60_000;
    vi.advanceTimersByTime(60_000);
    gate.tick(now);
    expect(gate.activeAction()).toBeNull();
    expect(gate.sequence()).toHaveLength(1);
    gate.hold(false);
    expect(gate.activeAction()).toMatchObject({ kind: "move", toPlanetId: "corellia" });
    gate.tick(now + 1200);
    expect(gate.busy).toBe(false);
  });

  it("lets the playing action finish when held, then waits before the next", () => {
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1200, safetyMs: 8000 });
    gate.ingest([A1, B1], "a");
    gate.ingest([{ ...A1, planetId: "corellia" }, { ...B1, planetId: "hoth" }], "a", now);
    const first = gate.activeAction();
    gate.hold(true);
    now = 1200;
    gate.tick(now);
    expect(gate.activeAction()).toBeNull();
    expect(gate.sequence()).toHaveLength(1);
    expect(gate.sequence()[0]).not.toBe(first);
    gate.hold(false);
    expect(gate.activeAction()).not.toBeNull();
    gate.reset();
  });

  it("releases from tick when the clock passes the safety window", () => {
    const gate = gateAt(() => 0);
    gate.ingest([A1], "a");
    gate.ingest([{ ...A1, planetId: "corellia" }], "a", 0);
    gate.tick(8000);
    expect(gate.busy).toBe(false);
  });

  it("afterMotion runs once the shared gate is idle", async () => {
    MotionGate.instance.reset();
    let ran = false;
    const cancelIdle = afterMotion(() => {
      ran = true;
    });
    await Promise.resolve();
    expect(ran).toBe(true);
    cancelIdle();

    let now = 0;
    const playing = new MotionGate({ now: () => now, durationMs: 1200, safetyMs: 8000 });
    playing.ingest([A1], "a");
    playing.ingest([{ ...A1, planetId: "corellia" }], "a");
    let later = false;
    const pending = playing.whenIdle().then(() => {
      later = true;
    });
    await Promise.resolve();
    expect(later).toBe(false);
    now = 1200;
    playing.tick(1200);
    await pending;
    expect(later).toBe(true);
    MotionGate.instance.reset();
  });

  it("holds an already-aligned hull for the minimum wind-up before the jump starts", () => {
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1200, windupMs: 1000, safetyMs: 8000 });
    gate.ingest([A1], "a", 0);
    gate.ingest([{ ...A1, planetId: "corellia" }], "a", 0);
    // Still turning: no wind-up yet.
    now = 300;
    expect(gate.syncActiveTurn(true, 0.28, now)).toBe(true);
    expect(gate.windupProgress(now)).toBe(0);
    // Turn finished at 400: the wind-up starts counting from here, not from the action start.
    now = 400;
    expect(gate.syncActiveTurn(false, 0.28, now)).toBe(true);
    now = 800;
    expect(gate.syncActiveTurn(false, 0.28, now)).toBe(true);
    expect(gate.windupProgress(now)).toBeCloseTo(0.4, 4);
    expect(gate.flight(now)?.t).toBe(0);
    now = 1400;
    expect(gate.syncActiveTurn(false, 0.28, now)).toBe(false);
    expect(gate.windupProgress(now)).toBe(0);
    expect(gate.flight(now)?.t).toBeCloseTo(0.28, 4);
    gate.reset();
  });

  it("holds jump playback at t=0 while turning, then starts immediately at jumpStartT", () => {
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1200, windupMs: 0, safetyMs: 8000 });
    gate.ingest([A1], "a", 0);
    gate.ingest([{ ...A1, planetId: "corellia" }], "a", 0);

    // Turning takes 600ms: gate holds activeAt at current time so jump does not compress or prematurely launch.
    now = 300;
    expect(gate.syncActiveTurn(true, 0.28, now)).toBe(true);
    expect(gate.flight(now)?.t).toBe(0);

    now = 600;
    expect(gate.syncActiveTurn(true, 0.28, now)).toBe(true);
    expect(gate.flight(now)?.t).toBe(0);

    // Alignment complete at 650ms: jump starts right at t = 0.28 and finishes on schedule.
    now = 650;
    expect(gate.syncActiveTurn(false, 0.28, now)).toBe(false);
    expect(gate.flight(now)?.t).toBeCloseTo(0.28, 4);

    // Subsequent frames stay on the active jump without re-resetting activeAt.
    now = 950;
    expect(gate.syncActiveTurn(true, 0.28, now)).toBe(false);
    expect(gate.flight(now)?.t).toBeCloseTo(0.28 + 300 / 1200, 4);
    gate.reset();
  });

  it("keeps a finished move active while its hull holds the arrival orbit, and lapses a stale hold", () => {
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1000, windupMs: 0, safetyMs: 8000 });
    gate.ingest([A1], "a", 0);
    gate.ingest([{ ...A1, planetId: "corellia" }], "a", 0);
    expect(gate.syncActiveTurn(false, 0, now)).toBe(false);

    // Past the move's own duration, a renewed hold keeps it active.
    now = 1100;
    gate.holdArrival(true, now);
    gate.tick(now);
    expect(gate.flight(now)?.t).toBe(1);

    // Released: the move ends on the next tick.
    now = 1150;
    gate.holdArrival(false, now);
    gate.tick(now);
    expect(gate.flight(now)).toBeNull();
    gate.reset();

    // A hold nobody renews lapses on its own.
    now = 0;
    const stale = new MotionGate({ now: () => now, durationMs: 1000, windupMs: 0, safetyMs: 8000 });
    stale.ingest([A1], "a", 0);
    stale.ingest([{ ...A1, planetId: "corellia" }], "a", 0);
    stale.syncActiveTurn(false, 0, now);
    now = 1100;
    stale.holdArrival(true, now);
    now = 1400;
    stale.tick(now);
    expect(stale.flight(now)).toBeNull();
    stale.reset();
  });

  it("queues purchases before all moves of both sides, keeps enemy buys hidden until their turn, and skips fade-in for owner", () => {
    let now = 0;
    const gate = new MotionGate({ now: () => now, durationMs: 1200, purchaseMs: 1600, safetyMs: 10000 });
    gate.ingest([A1, B1], "a", 0, { turn: 1, phase: "planning", viewerSide: "a" });

    // Owner buys fleet a:2 during live planning -> NOT queued by MotionGate yet.
    const A2Buy: ShipSpot = { id: "2", side: "a", planetId: "yavin4", purchasedTurn: 1 };
    expect(gate.ingest([A1, A2Buy, B1], "a", 100, { turn: 1, phase: "planning", viewerSide: "a" })).toBe(false);
    expect(gate.busy).toBe(false);

    // Turn 1 resolves -> Turn 2: a:1 moves, a:2 owner purchase (no fadeIn), b:2 enemy purchase (hidden & fadeIn).
    // Both purchases play first, before a:1's move.
    const B2Buy: ShipSpot = { id: "2", side: "b", planetId: "kuat", purchasedTurn: 1 };
    const queued = gate.ingest(
      [{ ...A1, planetId: "corellia" }, A2Buy, B1, B2Buy],
      "a",
      200,
      { turn: 2, phase: "planning", viewerSide: "a" },
    );
    expect(queued).toBe(true);
    expect(gate.sequence().map(kindSideId)).toEqual([
      "purchase:a:2",
      "purchase:b:2",
      "move:a:1",
    ]);
    // purchase:a:2 is active immediately with fadeIn=false (fade immediately 1); enemy buy stays hidden in queue.
    expect(gate.purchaseActive(200)?.action.id).toBe("2");
    expect(gate.purchaseActive(200)?.action.side).toBe("a");
    expect(gate.purchaseActive(200)?.fade).toBe(1);
    expect(gate.queuedAlpha("b", "2")).toBe(0);
    expect(gate.queuedAlpha("a", "2")).toBeNull();

    // Advance past purchase:a:2 -> purchase:b:2 becomes active, no longer hidden, fades 0 -> 1.
    now = 1800;
    gate.tick(1800);
    expect(gate.queuedAlpha("b", "2")).toBeNull();
    expect(gate.purchaseActive(1800)?.action.side).toBe("b");
    expect(gate.purchaseActive(1800)?.fade).toBe(0);
    expect(gate.purchaseActive(2760)?.fade).toBe(1);

    // Advance past purchase:b:2 -> move:a:1 starts.
    now = 3400;
    gate.tick(3400);
    expect(gate.flight(3400)?.move).toMatchObject({ side: "a", id: "1", toPlanetId: "corellia" });

    now = 4600;
    gate.tick(4600);
    expect(gate.busy).toBe(false);
  });
});
