// Holds the turn counter, clock, and planning actions until ship motion finishes.
import { useEffect, useRef, useState } from "react";
import type { BattleStatusView, CommanderRowView, GalaxyViewState, Side } from "../model/types.js";
import { ServerClock } from "../../net/ServerClock.js";
import { MotionGate, type ShipSpot, type WaitingSpot } from "./MotionGate.js";

type HeldTurn = {
  turn: number;
  secondsLeft: number;
  commanders: CommanderRowView[];
};

/** Living hulls the gate diffs between snapshots. */
function shipSpots(state: GalaxyViewState): ShipSpot[] {
  const spots: ShipSpot[] = [];
  for (const fleet of state.fleets) {
    for (const ship of fleet.ships) {
      if (!ship.planetId || ship.destroyed) continue;
      spots.push({
        id: ship.id,
        side: fleet.side,
        planetId: ship.planetId,
        purchasedTurn: ship.purchasedTurn ?? null,
        regeneratedTurn: ship.regeneratedTurn ?? null,
      });
    }
  }
  return spots;
}

/** Ships waiting to respawn that have a world to show them on. */
function waitingSpots(state: GalaxyViewState): WaitingSpot[] {
  return state.fleets.flatMap((fleet) => {
    const waiting = fleet.respawning;
    return waiting?.planetId ? [{ id: waiting.shipId, side: fleet.side, planetId: waiting.planetId, turns: waiting.turns }] : [];
  });
}

/**
 * True while the server's own animation-timing floor for this view is still in the future and the gate did not queue
 * that playback itself (a missed or coalesced snapshot). The server's floor is a padded estimate, so playback the gate
 * already ran must not keep the turn held after it finished.
 */
export function serverHolding(live: GalaxyViewState | undefined): boolean {
  if (!live || live.motionUntil <= 0 || MotionGate.instance.covers(live.motionUntil)) return false;
  return live.motionUntil > ServerClock.instance.nowMs();
}

/**
 * Live galaxy with the new turn hidden while ships are still traveling.
 *
 * Two different holds, released at two different moments:
 * - `turn`/`secondsLeft`/`commanders` wait for the *entire* queued sequence (`MotionGate.busy`, plus
 *   the server's `motionUntil` floor as a backstop for a missed/coalesced snapshot) — the whole turn's
 *   moves, battles, purchases and regens, so the turn counter never jumps ahead of ships still visibly
 *   mid-flight.
 * - `battle` and `winner` are released as soon as `MotionGate.hasPendingTurnAnimation()` clears — the
 *   arrival move and the destroy/capture of the battle (or campaign-ending capture) they describe —
 *   WITHOUT waiting for anything queued after that (the other side's later move, a trailing fleet
 *   regeneration, or a second battle MotionGate has already chained in behind a `"result"` gate).
 *   Each reveal LATCHES (`revealedBattle`/`revealedWinner`), keyed to the specific result gate (if any)
 *   that is currently paused, and ONLY re-samples `live` when that gate's identity changes (released,
 *   or a new one becomes active) — never on every render while still paused on the SAME one. A second,
 *   faster-resolving chained battle can otherwise race ahead of the first: a new `live` snapshot already
 *   describing battle 2 can arrive (and get diffed/queued behind battle 1's still-unreleased gate)
 *   before the HUD ever painted battle 1's result, and continuously re-sampling `live` would silently
 *   swap in battle 2's result under the still-playing sound/mount for battle 1 instead of freezing it.
 */
export function usePresentedGalaxy(live: GalaxyViewState | undefined): GalaxyViewState | undefined {
  const [, bump] = useState(0);
  // The gate is an app-wide singleton: a new campaign (this hook mounts once per galaxy view) must not inherit the
  // previous one's ship spots or destroy/capture seqs, or its first destruction (seq 1) is skipped as already played.
  // Reset synchronously on first render, before the first ingest below.
  const gateReset = useRef(false);
  if (!gateReset.current) {
    MotionGate.instance.reset();
    gateReset.current = true;
  }
  const seen = useRef<GalaxyViewState | undefined>(undefined);
  const hold = useRef<HeldTurn | null>(null);
  const revealedBattle = useRef<BattleStatusView | null>(null);
  /** `undefined` means never latched yet; `null` is a legitimate frozen value (no campaign winner from
   * this battle) that must NOT fall back to `live.winner`, which may already describe a later battle. */
  const revealedWinner = useRef<Side | null | undefined>(undefined);
  /** historyCount of the result gate `revealedBattle`/`revealedWinner` are currently latched to; null when not latched to any gate. */
  const latchedGateHistoryCount = useRef<number | null>(null);
  const presented = useRef<GalaxyViewState | undefined>(undefined);
  const presentedMeta = useRef<{ turn: number; combatPending: boolean } | null>(null);

  useEffect(() => MotionGate.instance.subscribe(() => bump((n) => n + 1)), []);

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const stillHolding = MotionGate.instance.busy || serverHolding(live);
      if (!stillHolding) return;
      MotionGate.instance.tick();
      bump((n) => n + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [live]);

  if (live && live !== seen.current) {
    const firstMover = seen.current?.resolutionFirstMover ?? live.resolutionFirstMover;
    const queued = MotionGate.instance.ingest(shipSpots(live), firstMover, undefined, {
      turn: live.turn,
      phase: live.phase,
      viewerSide: live.viewerSide,
      destructions: live.destructions,
      captures: live.captures,
      historyCount: live.battle.historyCount,
      lastResult: live.battle.lastResult,
      winner: live.winner,
      motionUntil: live.motionUntil,
      comebacks: live.comebacks,
      waiting: waitingSpots(live),
    });
    const holdingForServer = serverHolding(live);
    if ((queued || holdingForServer) && seen.current && !hold.current) {
      hold.current = {
        turn: seen.current.turn,
        secondsLeft: seen.current.secondsLeft,
        commanders: seen.current.commanders,
      };
    }
    if (!(MotionGate.instance.busy || holdingForServer)) hold.current = null;
    seen.current = live;
    presented.current = undefined;
    presentedMeta.current = null;
  }

  // Read AFTER ingest: a snapshot that just queued actions must already count as busy/pending this render,
  // otherwise the new snapshot's battle/winner would be latched as "revealed" before its animation plays.
  const turnHeld = MotionGate.instance.busy || serverHolding(live);
  const combatPending = MotionGate.instance.hasPendingTurnAnimation();

  if (live) {
    const activeGate = MotionGate.instance.pendingResultGate();
    if (activeGate) {
      if (latchedGateHistoryCount.current !== activeGate.historyCount) {
        // First time seeing THIS gate active: take winner/historyCount/lastResult from the gate's own
        // immutable payload (captured at ingest time), not from `live`, which may already have raced
        // past it to describe a later, faster-resolving chained battle queued behind this gate.
        revealedWinner.current = activeGate.winner;
        // `kind` is forced to "ended": `live.battle.kind` may already describe the chained battle 2 as
        // "starting", and its live banner must not show before battle 2's own arrival has played.
        revealedBattle.current = {
          ...live.battle,
          kind: "ended",
          historyCount: activeGate.historyCount,
          lastResult: activeGate.result,
        };
        latchedGateHistoryCount.current = activeGate.historyCount;
      }
      // Already latched to this gate: keep the frozen snapshot, ignore any newer `live` in the meantime.
    } else if (!combatPending) {
      revealedBattle.current = live.battle;
      revealedWinner.current = live.winner;
      latchedGateHistoryCount.current = null;
    }
  }

  if (!live) return undefined;
  if (!turnHeld || !hold.current) return withMotionOverrides(live, overrideCache);
  const frozen = hold.current;
  const current = presented.current;
  const meta = presentedMeta.current;
  if (
    current &&
    current.fleets === live.fleets &&
    meta &&
    meta.turn === frozen.turn &&
    meta.combatPending === combatPending
  ) {
    return withMotionOverrides(current, overrideCache);
  }
  presented.current = {
    ...live,
    turn: frozen.turn,
    phase: "resolving",
    secondsLeft: frozen.secondsLeft,
    commanders: frozen.commanders.map((c) => (c.done ? c : { ...c, done: true })),
    battle: revealedBattle.current ?? live.battle,
    winner: revealedWinner.current === undefined ? live.winner : revealedWinner.current,
  };
  presentedMeta.current = { turn: frozen.turn, combatPending };
  return withMotionOverrides(presented.current, overrideCache);
}

/** Last override result, so an unchanged snapshot keeps its identity. */
export type OverrideCache = { src: GalaxyViewState | null; sig: string; out: GalaxyViewState | null };

/**
 * Adds destroyed hulls the gate is still animating so they fly to the battle world before exploding, and
 * keeps a captured planet showing its old owner (label, emblem, ring) until that capture's color
 * transition actually starts playing.
 */
export function withMotionOverrides(galaxy: GalaxyViewState, cache: OverrideCache): GalaxyViewState {
  const ghosts = MotionGate.instance.ghostShips();
  const pendingPlanets = galaxy.planets.filter(
    (p) => MotionGate.instance.pendingPlanetOwner(p.id) !== undefined,
  );
  if (ghosts.length === 0 && pendingPlanets.length === 0) return galaxy;
  const sig =
    ghosts.map((g) => `${g.side}:${g.id}@${g.planetId}`).join("|") +
    "#" +
    pendingPlanets.map((p) => `${p.id}=${MotionGate.instance.pendingPlanetOwner(p.id)}`).join("|");
  if (cache.src === galaxy && cache.sig === sig && cache.out) return cache.out;
  const out: GalaxyViewState = {
    ...galaxy,
    fleets: galaxy.fleets.map((fleet) => {
      const extra = ghosts
        .filter((g) => g.side === fleet.side && !fleet.ships.some((ship) => ship.id === g.id))
        .map((g) => ({
          id: g.id,
          planetId: g.planetId,
          order: null,
          destroyed: false,
          purchasedTurn: null,
          regeneratedTurn: null,
          votes: { count: 0, myVote: null, voters: [] },
          // Marks the row so Fleets hides it the frame the gate drops this ghost, before React removes it.
          ghost: true,
        }));
      return extra.length === 0 ? fleet : { ...fleet, ships: [...fleet.ships, ...extra] };
    }),
    planets:
      pendingPlanets.length === 0
        ? galaxy.planets
        : galaxy.planets.map((p) => {
            const pendingOwner = MotionGate.instance.pendingPlanetOwner(p.id);
            // `ownerAfterCapture` lets PlanetMesh draw the end state the frame the capture finishes, before React catches up.
            return pendingOwner === undefined ? p : { ...p, owner: pendingOwner, ownerAfterCapture: p.owner };
          }),
  };
  cache.src = galaxy;
  cache.sig = sig;
  cache.out = out;
  return out;
}

/** Module-level memo so override-augmented snapshots keep a stable identity between renders. */
const overrideCache: OverrideCache = { src: null, sig: "", out: null };
