// Queues resolved ship moves and blocks the next turn until they finish.
import {
  MOTION_MS_ARRIVAL,
  MOTION_MS_PER_CAPTURE,
  MOTION_MS_PER_DESTROY,
  MOTION_MS_PER_MOVE,
  MOTION_MS_PER_PURCHASE,
  MOTION_MS_PRE_JUMP,
  MOTION_MS_WINDUP,
} from "../../net/wire/playback.js";
import type { BattleLastResultView, ComebackView, Side, TurnPhase } from "../model/types.js";
export type ShipSpot = {
  id: string;
  side: Side;
  planetId: string;
  purchasedTurn?: number | null;
  regeneratedTurn?: number | null;
};

export type QueuedMove = {
  kind: "move";
  id: string;
  side: Side;
  fromPlanetId: string;
  toPlanetId: string;
  /** Resolving side when it differs from the hull's side (a lost hull jumping to its battle). */
  actor?: Side;
};

export type QueuedPurchase = {
  kind: "purchase";
  id: string;
  side: Side;
  planetId: string;
  fadeIn: boolean;
  /** True for a lost ship regenerating at turn start (plays like a purchase fade-in). */
  regen?: boolean;
  /** True when this beat announces the side's new comeback bonus (alone, or on its respawn). */
  comeback?: boolean;
  /** Turns left, when this beat shows a ship still waiting to respawn. */
  waiting?: number;
  /** Hull opacity the fade starts from (0 when unset). */
  fadeFrom?: number;
  /** Hull opacity the fade ends at (1 when unset). */
  fadeTo?: number;
};

/** Opacity of a hull waiting to respawn. */
export const WAITING_ALPHA = 0.2;

/** A ship waiting to respawn, as one snapshot holds it. */
export type WaitingSpot = { id: string; side: Side; planetId: string; turns: number };

/** One ship destruction replayed as an explosion at the hull's world. */
export type QueuedDestroy = {
  kind: "destroy";
  id: string;
  side: Side;
  /** World where the hull sat when it was lost. */
  planetId: string;
  seq: number;
  /** Side whose resolution step caused this (orders it against the other side's moves). */
  actor?: Side;
};

/** One planet-capture color transition, played at the planet once its battle's destroy/arrival has settled. */
export type QueuedCapture = {
  kind: "capture";
  planetId: string;
  fromSide: Side | null;
  toSide: Side;
  seq: number;
  /** Side whose resolution step caused this (orders it against the other side's moves). */
  actor?: Side;
};

/**
 * Barrier inserted right after the destroy/capture actions of a battle that just resolved: the gate
 * halts the queue (nothing after it plays — not the other side's next move, not a regen) until
 * `releaseResultGate()` is called once the HUD has shown and dismissed this battle's own result.
 */
export type QueuedResultGate = {
  kind: "result";
  historyCount: number;
  result: BattleLastResultView;
  /** Campaign winner as of exactly this battle's own resolution, captured at ingest time — not whatever
   * `live.winner` says once this gate actually becomes active, which may already reflect a LATER,
   * faster-resolving chained battle queued behind it. */
  winner: Side | null;
};

export type MotionAction = QueuedMove | QueuedPurchase | QueuedDestroy | QueuedCapture | QueuedResultGate;

/** Fraction of a destroy window spent on camera pan before the blast. */
export const DESTROY_LEAD_IN = 0.18;

/** Hull kept on screen after the server already removed it. */
export type GhostShip = { id: string; side: Side; planetId: string };

export type MotionDestroyView = {
  action: QueuedDestroy;
  t: number;
};

export type DestroySpot = {
  seq: number;
  side: Side;
  fleetId: string;
  planetId: string;
  fromPlanetId?: string | null;
  actorSide?: Side;
};

export type MotionCaptureView = {
  action: QueuedCapture;
  t: number;
};

export type CaptureSpot = {
  seq: number;
  planetId: string;
  fromSide: Side | null;
  toSide: Side;
  actorSide?: Side;
};

export type MotionFlight = {
  move: QueuedMove;
  t: number;
  /** True once the hull has launched into the jump (the turn and wind-up are over). */
  launched: boolean;
};

export type MotionPurchaseView = {
  action: QueuedPurchase;
  t: number;
  fade: number;
};

export type IngestMeta = {
  turn?: number;
  phase?: TurnPhase;
  viewerSide?: Side | null;
  destructions?: DestroySpot[];
  captures?: CaptureSpot[];
  historyCount?: number;
  lastResult?: BattleLastResultView | null;
  winner?: Side | null;
  /** Server time this snapshot's own playback ends (`GalaxyViewState.motionUntil`). */
  motionUntil?: number;
  /** Each side's comeback bonus and the ship it is announced on. */
  comebacks?: Record<Side, ComebackView | null>;
  /** Ships waiting to respawn; they are not among the diffed hulls, so moving their wait never plays as a jump. */
  waiting?: WaitingSpot[];
};

type MotionGateOptions = {
  now?: () => number;
  durationMs?: number;
  purchaseMs?: number;
  windupMs?: number;
  safetyMs?: number;
};

/** Client-only cap so a stuck queue cannot hold the turn. */
const SAFETY_MS = 8000;
/** Slack over the planned playback before the cap trips. */
const SAFETY_PAD_MS = 2000;
/** Allowance per move for the pre-jump orbit, the inertial turn onto the lane, the wind-up, the arrival orbit, and a second of slack. */
const PRE_JUMP_MS = MOTION_MS_PRE_JUMP + MOTION_MS_WINDUP + MOTION_MS_ARRIVAL + 1000;
/** A held arrival lapses if the hull stops renewing it (unmounted scene), so the queue cannot stall on it. */
const ARRIVAL_HOLD_LAPSE_MS = 250;

/** Sequential move playback between authoritative snapshots. */
export class MotionGate {
  private static _instance: MotionGate | undefined;

  private spots: Map<string, string> | null = null;
  private fingerprint = "";
  private lastTurn: number | null = null;
  private lastPhase: TurnPhase | null = null;
  private playedPurchases = new Set<string>();
  /** Planet of each ship that waited to respawn in the last snapshot. */
  private waitingAt = new Map<string, string>();
  /** Highest destruction seq already played or baselined; null until the first snapshot. */
  private lastDestroySeq: number | null = null;
  /** Highest capture seq already played or baselined; null until the first snapshot. */
  private lastCaptureSeq: number | null = null;
  /** historyCount a result gate has already been queued for; null until the first one. */
  private lastGatedHistoryCount: number | null = null;
  /** Destroyed hulls still being shown while their flight and explosion play. */
  private readonly ghosts = new Map<string, GhostShip>();
  /** Planets whose old owner is still shown (label/emblem) while a capture transition is pending or playing. */
  private readonly pendingOwners = new Map<string, Side | null>();
  /** Latest server `motionUntil` whose playback this gate queued itself; the server's floor adds nothing up to it. */
  private coveredUntil = 0;
  private queue: MotionAction[] = [];
  private active: MotionAction | null = null;
  private activeAt = 0;
  /** When the active move finished turning and its engine wind-up began; null while turning. */
  private windupStart: number | null = null;
  private activeJumpStarted = false;
  /** Last time the active move's hull asked to finish its arrival orbit; null when it is parked. */
  private arrivalHeldAt: number | null = null;
  private busySince: number | null = null;
  /** Moves queued since the gate last went idle. */
  private planned = 0;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;
  /** True while the map is off screen: no new action starts and the safety clock is paused. */
  private held = false;
  private readonly listeners = new Set<() => void>();
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly opts: MotionGateOptions = {}) {}

  /** Shared gate for the galaxy view. */
  static get instance(): MotionGate {
    MotionGate._instance ??= new MotionGate();
    return MotionGate._instance;
  }

  /** True while a move is in flight or still queued. */
  get busy(): boolean {
    return this.active != null || this.queue.length > 0;
  }

  /**
   * True while a move, destroy, or capture is active or queued, stopping at the first result gate —
   * the hull-arriving and fight-resolving beats a battle's own status (and the campaign winner) must
   * wait for, but never a LATER battle's already-queued moves/destroys sitting behind that gate. False
   * once only trailing purchases/regens remain (or a result gate is reached), so a battle's result (and
   * a campaign win) reveal as soon as its own animation settles, instead of waiting out the rest of the
   * turn's unrelated activity or a chained second battle.
   */
  hasPendingTurnAnimation(): boolean {
    const pending = (action: MotionAction | null) =>
      action != null && (action.kind === "move" || action.kind === "destroy" || action.kind === "capture");
    if (this.active?.kind === "result") return false;
    if (pending(this.active)) return true;
    for (const action of this.queue) {
      if (action.kind === "result") return false;
      if (pending(action)) return true;
    }
    return false;
  }

  /**
   * True once nothing left to play concerns `planetId` (a move there, its explosions, capture or result card), or
   * nothing is left at all when no planet is given. Never while the map is off screen.
   */
  settled(planetId?: string): boolean {
    if (this.held) return false;
    if (planetId === undefined) return !this.busy;
    return !this.sequence().some((action) => {
      if (action.kind === "move") return action.toPlanetId === planetId;
      if (action.kind === "result") return action.result.planetId === planetId;
      return action.planetId === planetId;
    });
  }

  /** True when this gate queued the playback that ends at `motionUntil`, so the client need not wait out the server's estimate. */
  covers(motionUntil: number): boolean {
    return motionUntil <= this.coveredUntil;
  }

  /** The currently active result gate, if the queue is paused on one right now. */
  pendingResultGate(): QueuedResultGate | null {
    return this.active?.kind === "result" ? this.active : null;
  }

  /**
   * Holds (true) or resumes (false) the sequence, e.g. while Battlefront covers the map after a battle: the
   * playing action finishes, nothing new starts, and the safety timeout is paused so the wait cannot drop
   * the queue. Resuming restarts the safety clock and plays on in order.
   */
  hold(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    if (held) {
      this.clearSafety();
      return;
    }
    if (!this.busy) return;
    const now = this.now();
    this.busySince = now;
    this.armSafety(now);
    if (!this.active) this.startNext(now);
  }

  /** Lets the queue proceed past the battle result the HUD just showed and dismissed, on a fresh safety clock. */
  releaseResultGate(): void {
    if (this.active?.kind !== "result") return;
    this.active = null;
    const now = this.now();
    this.busySince = now;
    this.armSafety(now);
    this.startNext(now);
  }

  /** True while the queue sits on a result card, which stays up until the player dismisses it. */
  private get waitingOnPlayer(): boolean {
    return this.active?.kind === "result";
  }

  /** Active action, then the ones still waiting. */
  sequence(): MotionAction[] {
    return this.active ? [this.active, ...this.queue] : [...this.queue];
  }

  /** Currently playing action (move or purchase), if any. */
  activeAction(): MotionAction | null {
    return this.active;
  }

  /** Planet a waiting fleet should keep until its turn to travel. */
  parkedPlanet(side: Side, id: string): string | null {
    const waiting = this.queue.find(
      (action): action is QueuedMove => action.kind === "move" && action.side === side && action.id === id,
    );
    return waiting?.fromPlanetId ?? null;
  }

  /**
   * Opacity a hull keeps while its own fade waits its turn: 0 for a newly bought enemy fleet or a new arrival, the
   * waiting opacity for a ship about to return where it waited; null when no fade is queued.
   */
  queuedAlpha(side: Side, id: string): number | null {
    const queued = this.queue.find(
      (action): action is QueuedPurchase => action.kind === "purchase" && action.side === side && action.id === id && action.fadeIn,
    );
    return queued ? (queued.fadeFrom ?? 0) : null;
  }

  /** Active destruction explosion with progress, or null. */
  destroyActive(now = this.now()): MotionDestroyView | null {
    if (this.active?.kind !== "destroy") return null;
    const dur = MOTION_MS_PER_DESTROY;
    const t = dur > 0 ? Math.min(1, Math.max(0, (now - this.activeAt) / dur)) : 1;
    return { action: this.active, t };
  }

  /** Active planet-capture color transition with progress, or null. */
  captureActive(now = this.now()): MotionCaptureView | null {
    if (this.active?.kind !== "capture") return null;
    const dur = MOTION_MS_PER_CAPTURE;
    const t = dur > 0 ? Math.min(1, Math.max(0, (now - this.activeAt) / dur)) : 1;
    return { action: this.active, t };
  }

  /** Owner to show for a planet while its capture is pending/playing (the old owner); undefined otherwise. */
  pendingPlanetOwner(planetId: string): Side | null | undefined {
    return this.pendingOwners.get(planetId);
  }

  /** Holds jump launch until the hull finishes its turn, then starts playback at `jumpStartT`. */
  syncActiveTurn(needTurn: boolean, jumpStartT = 0, now = this.now()): boolean {
    if (this.active?.kind !== "move") return false;
    if (this.activeJumpStarted) return false;
    if (needTurn) {
      this.windupStart = null;
      this.activeAt = now;
      return true;
    }
    // The wind-up only starts once the hull has finished turning, and must play out before the jump.
    this.windupStart ??= now;
    if (now - this.windupStart < this.windupMs) {
      this.activeAt = now;
      return true;
    }
    this.activeJumpStarted = true;
    this.activeAt = now - jumpStartT * this.durationMs;
    return false;
  }

  /** Keeps the active move from ending while its hull still orbits from the lane's arrival point to its parking spot. */
  holdArrival(holding: boolean, now = this.now()): void {
    if (this.active?.kind !== "move") return;
    this.arrivalHeldAt = holding ? now : null;
  }

  /** Engine charge 0..1 while an aligned hull waits to jump; 0 while turning or once the jump starts. */
  windupProgress(now = this.now()): number {
    if (this.active?.kind !== "move" || this.activeJumpStarted || this.windupMs <= 0 || this.windupStart == null) return 0;
    return Math.min(1, Math.max(0, (now - this.windupStart) / this.windupMs));
  }

  /** In-flight move with linear progress, or null when no move is playing. */
  flight(now = this.now()): MotionFlight | null {
    if (this.active?.kind !== "move") return null;
    const t = this.durationMs > 0 ? Math.min(1, Math.max(0, (now - this.activeAt) / this.durationMs)) : 1;
    return { move: this.active, t, launched: this.activeJumpStarted };
  }

  /** Active purchase focus and fade progress (0..1 after a brief pan lead-in), or null. */
  purchaseActive(now = this.now()): MotionPurchaseView | null {
    if (this.active?.kind !== "purchase") return null;
    const dur = this.purchaseDurationMs;
    const elapsed = Math.max(0, now - this.activeAt);
    const t = dur > 0 ? Math.min(1, elapsed / dur) : 1;
    const { fadeFrom = 0, fadeTo = 1 } = this.active;
    const rise = this.active.fadeIn ? Math.min(1, Math.max(0, (elapsed - 240) / 720)) : 1;
    const fade = fadeFrom + (fadeTo - fadeFrom) * rise;
    return { action: this.active, t, fade };
  }

  /** Records planet changes and resolved purchases, queuing them per side (moves before buys). */
  ingest(ships: ShipSpot[], firstMover: Side, now = this.now(), meta?: IngestMeta): boolean {
    const fingerprint = this.fingerprintOf(ships, meta);
    if (fingerprint === this.fingerprint) return false;
    const previous = this.spots;
    const prevTurn = this.lastTurn;
    const prevPhase = this.lastPhase;
    this.spots = this.toSpots(ships);
    this.fingerprint = fingerprint;
    const waited = this.waitingAt;
    this.waitingAt = new Map((meta?.waiting ?? []).map((spot) => [this.spotKey(spot.side, spot.id), spot.planetId]));
    this.lastTurn = meta?.turn ?? this.lastTurn;
    this.lastPhase = meta?.phase ?? this.lastPhase;
    if (!previous) {
      for (const ship of ships) {
        if (ship.purchasedTurn != null) {
          this.playedPurchases.add(`${ship.purchasedTurn}:${ship.side}:${ship.id}`);
        }
        if (ship.regeneratedTurn != null) {
          this.playedPurchases.add(`r${ship.regeneratedTurn}:${ship.side}:${ship.id}`);
        }
      }
      for (const spot of meta?.waiting ?? []) this.playedPurchases.add(this.waitingKey(meta?.turn, spot));
      for (const side of ["a", "b"] as const) {
        const comeback = meta?.comebacks?.[side];
        if (comeback?.shipId != null) this.playedPurchases.add(this.comebackKey(side, comeback));
      }
      this.lastDestroySeq = this.maxDestroySeq(meta?.destructions);
      this.lastCaptureSeq = this.maxCaptureSeq(meta?.captures);
      // Battles finished before the first snapshot never show a result card, so they must never gate the queue.
      this.lastGatedHistoryCount = meta?.historyCount ?? null;
      return false;
    }

    const moves = this.diff(previous, ships);
    // Purchased new fleets always play first, before either side's moves, destroys, or captures.
    const purchases = this.orderPurchases(this.resolvedPurchases(ships, meta, prevTurn, prevPhase), firstMover);
    // Regenerations are the final beat of a turn: they wait until every move, battle and buy from both sides has finished.
    const regens = [...this.resolvedRegens(ships, meta, waited), ...this.resolvedWaits(meta, waited)];
    // A comeback shown on a ship of its own plays after the battle that gave it, ahead of the turn-start regens.
    const comebacks = this.resolvedComebacks(ships, meta);
    const lost = this.newDestroys(meta?.destructions, previous);
    const captures = this.newCaptures(meta?.captures);
    const core = this.inResolutionOrder([...moves, ...lost.moves], firstMover, lost.destroys, captures);
    // The battle's result barrier sits right after that battle's own last destroy/capture (the ones at its world),
    // ahead of the other side's unrelated moves/captures elsewhere and the turn-start regens.
    const resultGate = this.resultGateFor(lost.destroys, captures, meta);
    if (resultGate) {
      let own = -1;
      let any = -1;
      core.forEach((action, i) => {
        if (action.kind !== "destroy" && action.kind !== "capture") return;
        any = i;
        if (action.planetId === resultGate.result.planetId) own = i;
      });
      core.splice((own >= 0 ? own : any) + 1, 0, resultGate);
    }
    const ordered: MotionAction[] = [...purchases, ...core, ...comebacks, ...regens];
    if (ordered.length === 0) return false;
    this.coveredUntil = Math.max(this.coveredUntil, meta?.motionUntil ?? 0);
    const wasBusy = this.busy;
    this.queue.push(...ordered);
    this.planned += ordered.length;
    if (!wasBusy) {
      this.busySince = now;
      this.armSafety();
      this.startNext(now);
    } else {
      this.clearSafety();
      this.armSafety(now);
    }
    return true;
  }

  /** Advances finished moves and enforces the safety timeout. */
  tick(now = this.now()): void {
    if (!this.busy) return;
    if (!this.held && !this.waitingOnPlayer && this.busySince != null && now - this.busySince >= this.safetyMs) {
      this.forceIdle();
      return;
    }
    if (!this.active) {
      if (!this.held) this.startNext(now);
      return;
    }
    if (this.active.kind === "result") return;
    const activeDur =
      this.active.kind === "purchase"
        ? this.purchaseDurationMs
        : this.active.kind === "destroy"
          ? MOTION_MS_PER_DESTROY
          : this.active.kind === "capture"
            ? MOTION_MS_PER_CAPTURE
            : this.durationMs;
    if (now - this.activeAt < activeDur) return;
    if (this.active.kind === "move" && this.arrivalHeldAt != null && now - this.arrivalHeldAt < ARRIVAL_HOLD_LAPSE_MS) return;
    if (this.active.kind === "destroy") this.ghosts.delete(this.spotKey(this.active.side, this.active.id));
    if (this.active.kind === "capture") this.pendingOwners.delete(this.active.planetId);
    this.active = null;
    this.startNext(now);
  }

  /** Resolves when the queue is empty. */
  whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /** Notifies listeners when the gate becomes idle. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Drops playback so the next snapshot can baseline again. */
  reset(): void {
    this.forceIdle();
    this.spots = null;
    this.fingerprint = "";
    this.lastTurn = null;
    this.lastPhase = null;
    this.lastDestroySeq = null;
    this.lastCaptureSeq = null;
    this.lastGatedHistoryCount = null;
    this.pendingOwners.clear();
    this.playedPurchases.clear();
    this.waitingAt.clear();
    this.coveredUntil = 0;
  }

  /** Wall clock used for durations. */
  private now(): number {
    return this.opts.now ? this.opts.now() : performance.now();
  }

  /** Length of one fleet translation. */
  private get durationMs(): number {
    return this.opts.durationMs ?? MOTION_MS_PER_MOVE;
  }

  /** Minimum wind-up before a jump starts. */
  private get windupMs(): number {
    return this.opts.windupMs ?? MOTION_MS_WINDUP;
  }

  /** Length of one newly purchased fleet focus step. */
  private get purchaseDurationMs(): number {
    return this.opts.purchaseMs ?? MOTION_MS_PER_PURCHASE;
  }

  /** Cap so a stuck queue cannot hold the turn; grows with the moves planned in this sequence (including pre-jump turns). */
  private get safetyMs(): number {
    if (this.opts.safetyMs != null) return Math.max(this.opts.safetyMs, this.planned * (this.durationMs + this.windupMs) + SAFETY_PAD_MS);
    return Math.max(SAFETY_MS, this.planned * (this.durationMs + PRE_JUMP_MS) + SAFETY_PAD_MS);
  }

  /** Stable identity for one hull on one side. */
  private spotKey(side: Side, id: string): string {
    return `${side}:${id}`;
  }

  /** Fingerprint of authoritative planet ids and turn purchases. */
  private fingerprintOf(ships: ShipSpot[], meta?: IngestMeta): string {
    const list = ships
      .map((ship) => `${ship.side}:${ship.id}@${ship.planetId}:${ship.purchasedTurn ?? ""}`)
      .sort()
      .join("|");
    const comebacks = `${meta?.comebacks?.a?.battle ?? ""}/${meta?.comebacks?.b?.battle ?? ""}`;
    const waiting = (meta?.waiting ?? []).map((spot) => `${spot.side}:${spot.id}@${spot.planetId}:${spot.turns}`).join("|");
    return `${meta?.turn ?? ""}:${meta?.phase ?? ""}:d${this.maxDestroySeq(meta?.destructions)}:c${this.maxCaptureSeq(meta?.captures)}:k${comebacks}:w${waiting}|${list}`;
  }

  /** Latest planet id for each living hull. */
  private toSpots(ships: ShipSpot[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const ship of ships) map.set(this.spotKey(ship.side, ship.id), ship.planetId);
    return map;
  }

  /** Hulls whose planet id changed since the previous snapshot. */
  private diff(previous: Map<string, string>, ships: ShipSpot[]): QueuedMove[] {
    const moves: QueuedMove[] = [];
    for (const ship of ships) {
      const fromPlanetId = previous.get(this.spotKey(ship.side, ship.id));
      if (!fromPlanetId || fromPlanetId === ship.planetId) continue;
      moves.push({
        kind: "move",
        id: ship.id,
        side: ship.side,
        fromPlanetId,
        toPlanetId: ship.planetId,
      });
    }
    return moves;
  }

  /** Collects newly purchased fleets revealed at turn resolution (never during live planning buys). */
  private resolvedPurchases(
    ships: ShipSpot[],
    meta: IngestMeta | undefined,
    prevTurn: number | null,
    prevPhase: TurnPhase | null,
  ): QueuedPurchase[] {
    const turnEnded =
      meta?.turn == null ||
      meta.phase !== "planning" ||
      (prevTurn != null && meta.turn !== prevTurn) ||
      (prevPhase != null && prevPhase !== "planning");
    if (!turnEnded) return [];
    const targetTurn =
      meta?.turn != null && prevTurn != null && meta.turn > prevTurn ? prevTurn : meta?.turn;
    const out: QueuedPurchase[] = [];
    for (const ship of ships) {
      if (ship.purchasedTurn == null) continue;
      if (targetTurn != null && ship.purchasedTurn !== targetTurn) continue;
      const pKey = `${ship.purchasedTurn}:${ship.side}:${ship.id}`;
      if (this.playedPurchases.has(pKey)) continue;
      this.playedPurchases.add(pKey);
      out.push({
        kind: "purchase",
        id: ship.id,
        side: ship.side,
        planetId: ship.planetId,
        fadeIn: ship.side !== meta?.viewerSide,
      });
    }
    return out;
  }

  /** Orders purchased fleets with the first mover's side first, then by hull id. */
  private orderPurchases(purchases: QueuedPurchase[], firstMover: Side): QueuedPurchase[] {
    return [...purchases].sort((a, b) => {
      const bySide = (a.side === firstMover ? 0 : 1) - (b.side === firstMover ? 0 : 1);
      if (bySide !== 0) return bySide;
      return a.id.localeCompare(b.id);
    });
  }

  /** Highest destruction seq in a list (0 when empty). */
  private maxDestroySeq(list?: DestroySpot[]): number {
    let max = 0;
    for (const row of list ?? []) if (row.seq > max) max = row.seq;
    return max;
  }

  /**
   * Destructions newer than the last played one. Each lost hull is kept as a ghost, flies from where the
   * client last saw it to the battle world, and only then explodes there.
   */
  private newDestroys(
    list: DestroySpot[] | undefined,
    previous: Map<string, string>,
  ): { destroys: QueuedDestroy[]; moves: QueuedMove[] } {
    const last = this.lastDestroySeq ?? 0;
    const destroys: QueuedDestroy[] = [];
    const moves: QueuedMove[] = [];
    for (const row of [...(list ?? [])].sort((a, b) => a.seq - b.seq)) {
      if (row.seq <= last) continue;
      const origin = previous.get(this.spotKey(row.side, row.fleetId)) ?? row.fromPlanetId ?? null;
      this.ghosts.set(this.spotKey(row.side, row.fleetId), {
        id: row.fleetId,
        side: row.side,
        planetId: row.planetId,
      });
      const actor = row.actorSide ?? row.side;
      if (origin && origin !== row.planetId) {
        moves.push({
          kind: "move",
          id: row.fleetId,
          side: row.side,
          fromPlanetId: origin,
          toPlanetId: row.planetId,
          actor,
        });
      }
      destroys.push({ kind: "destroy", id: row.fleetId, side: row.side, planetId: row.planetId, seq: row.seq, actor });
    }
    this.lastDestroySeq = Math.max(last, this.maxDestroySeq(list));
    return { destroys, moves };
  }

  /** A barrier for the battle this destroy/capture batch just resolved, once per historyCount. */
  private resultGateFor(
    destroys: QueuedDestroy[],
    captures: QueuedCapture[],
    meta: IngestMeta | undefined,
  ): QueuedResultGate | null {
    if (destroys.length === 0 && captures.length === 0) return null;
    if (meta?.historyCount == null || !meta.lastResult) return null;
    if (meta.historyCount === this.lastGatedHistoryCount) return null;
    this.lastGatedHistoryCount = meta.historyCount;
    return { kind: "result", historyCount: meta.historyCount, result: meta.lastResult, winner: meta.winner ?? null };
  }

  /** Highest capture seq in a list (0 when empty). */
  private maxCaptureSeq(list?: CaptureSpot[]): number {
    let max = 0;
    for (const row of list ?? []) if (row.seq > max) max = row.seq;
    return max;
  }

  /** Captures newer than the last played one, kept pending (old owner shown) until each one finishes playing. */
  private newCaptures(list: CaptureSpot[] | undefined): QueuedCapture[] {
    const last = this.lastCaptureSeq ?? 0;
    const out: QueuedCapture[] = [];
    for (const row of [...(list ?? [])].sort((a, b) => a.seq - b.seq)) {
      if (row.seq <= last) continue;
      this.pendingOwners.set(row.planetId, row.fromSide);
      out.push({
        kind: "capture",
        planetId: row.planetId,
        fromSide: row.fromSide,
        toSide: row.toSide,
        seq: row.seq,
        ...(row.actorSide ? { actor: row.actorSide } : {}),
      });
    }
    this.lastCaptureSeq = Math.max(last, this.maxCaptureSeq(list));
    return out;
  }

  /** Lost hulls that must still be drawn: they fly to the battle world and burn until the blast peaks. */
  ghostShips(): GhostShip[] {
    return [...this.ghosts.values()];
  }

  /** True once the explosion has swallowed this ghost hull (it should no longer be drawn). */
  isDestroyHidden(side: Side, id: string): boolean {
    const view = this.destroyActive();
    return view != null && view.action.side === side && view.action.id === id && view.t >= DESTROY_LEAD_IN + 0.04;
  }

  /** True while this lost hull is still kept on screen as a ghost (its flight or blast has not finished). */
  hasGhost(side: Side, id: string): boolean {
    return this.ghosts.has(this.spotKey(side, id));
  }

  /**
   * True when a drawn hull must not be visible this frame. `tick()` runs in the render loop and drops a ghost
   * the moment its blast ends, but the React snapshot that still lists it (`ghostRow`) only goes away on the
   * next commit; a ghost row the gate no longer holds is already gone, so it never pops back for those frames.
   */
  isHullGone(side: Side, id: string, ghostRow: boolean): boolean {
    return this.isDestroyHidden(side, id) || (ghostRow && !this.hasGhost(side, id));
  }

  /**
   * True once a capture shown with its old owner (`heldInView`, from a snapshot that still has the override)
   * has finished playing: the frame-time gate is past it while the React snapshot has not caught up yet, so
   * the planet must draw the end state (new owner), not snap back to the old one.
   */
  isCaptureSettled(planetId: string, heldInView: boolean): boolean {
    return heldInView && !this.pendingOwners.has(planetId);
  }

  /** True while this hull's destruction is queued or playing; its heading must not change until it is gone. */
  isDestroyPending(side: Side, id: string): boolean {
    return this.sequence().some((action) => action.kind === "destroy" && action.side === side && action.id === id);
  }

  /** True while any destroy, capture, or result gate is active or queued; arrived hulls keep their heading until it clears. */
  isBattleSettling(): boolean {
    return this.sequence().some((a) => a.kind === "destroy" || a.kind === "capture" || a.kind === "result");
  }

  /** Ships regenerated at this turn's start fade in with a camera focus, for both sides. */
  private resolvedRegens(ships: ShipSpot[], meta: IngestMeta | undefined, waited: Map<string, string>): QueuedPurchase[] {
    const out: QueuedPurchase[] = [];
    if (meta?.turn == null) return out;
    for (const ship of ships) {
      if (ship.regeneratedTurn == null || ship.regeneratedTurn !== meta.turn) continue;
      const key = `r${ship.regeneratedTurn}:${ship.side}:${ship.id}`;
      if (this.playedPurchases.has(key)) continue;
      this.playedPurchases.add(key);
      const comeback = meta.comebacks?.[ship.side];
      const announces = comeback?.onRespawn === true && comeback.shipId === ship.id;
      if (announces) this.playedPurchases.add(this.comebackKey(ship.side, comeback));
      // A ship that returns where it waited fades up from its waiting opacity; anywhere else it appears from nothing.
      const stayed = waited.get(this.spotKey(ship.side, ship.id)) === ship.planetId;
      out.push({ kind: "purchase", id: ship.id, side: ship.side, planetId: ship.planetId, fadeIn: true, regen: true, ...(stayed ? { fadeFrom: WAITING_ALPHA } : {}), ...(announces ? { comeback: true } : {}) });
    }
    return out;
  }

  /** Each turn a ship waits to respawn gets a camera focus; the first one fades it in. */
  private resolvedWaits(meta: IngestMeta | undefined, waited: Map<string, string>): QueuedPurchase[] {
    const out: QueuedPurchase[] = [];
    for (const spot of meta?.waiting ?? []) {
      const key = this.waitingKey(meta?.turn, spot);
      if (this.playedPurchases.has(key)) continue;
      this.playedPurchases.add(key);
      const fadeIn = !waited.has(this.spotKey(spot.side, spot.id));
      out.push({ kind: "purchase", id: spot.id, side: spot.side, planetId: spot.planetId, fadeIn, fadeTo: WAITING_ALPHA, waiting: spot.turns });
    }
    return out;
  }

  /** Played-set key of one turn's wait. */
  private waitingKey(turn: number | undefined, spot: WaitingSpot): string {
    return `w${turn ?? ""}:${spot.side}:${spot.id}`;
  }

  /** New comeback bonuses shown on a ship already on the map: a camera focus with no fade, for both sides. */
  private resolvedComebacks(ships: ShipSpot[], meta: IngestMeta | undefined): QueuedPurchase[] {
    const out: QueuedPurchase[] = [];
    for (const side of ["a", "b"] as const) {
      const comeback = meta?.comebacks?.[side];
      if (!comeback || comeback.onRespawn || comeback.shipId == null) continue;
      const key = this.comebackKey(side, comeback);
      if (this.playedPurchases.has(key)) continue;
      this.playedPurchases.add(key);
      const ship = ships.find((spot) => spot.side === side && spot.id === comeback.shipId);
      if (ship) out.push({ kind: "purchase", id: ship.id, side, planetId: ship.planetId, fadeIn: false, comeback: true });
    }
    return out;
  }

  /** Played-set key of a side's comeback, one per battle that gave it. */
  private comebackKey(side: Side, comeback: ComebackView): string {
    return `c${comeback.battle}:${side}`;
  }

  /**
   * Order: moves, then destructions, then planet captures (server seq within each);
   * first mover's side first within a kind. Purchases are prepended and regens are appended by the caller.
   */
  private inResolutionOrder(
    moves: QueuedMove[],
    firstMover: Side,
    destroys: QueuedDestroy[] = [],
    captures: QueuedCapture[] = [],
  ): MotionAction[] {
    type Orderable = QueuedMove | QueuedDestroy | QueuedCapture;
    // A battle's result belongs to the side whose move started it, so it plays before the other side's moves.
    const rank = (action: Orderable) => {
      const side = action.actor ?? ("side" in action ? action.side : firstMover);
      return side === firstMover ? 0 : 1;
    };
    const kindRank = (action: Orderable) =>
      action.kind === "move" ? 0 : action.kind === "destroy" ? 1 : 2;
    // Stable tiebreak id: server seq for destroy/capture (their real playback order), hull id otherwise.
    const sortKey = (action: Orderable): string =>
      action.kind === "destroy" || action.kind === "capture"
        ? String(action.seq).padStart(12, "0")
        : action.id;
    return [...moves, ...destroys, ...captures].sort((a, b) => {
      const byRank = rank(a) - rank(b);
      if (byRank !== 0) return byRank;
      const byKind = kindRank(a) - kindRank(b);
      if (byKind !== 0) return byKind;
      return sortKey(a).localeCompare(sortKey(b));
    });
  }

  /** Starts the next queued action and notifies UI overlays. */
  private startNext(now: number): void {
    if (this.held && this.queue.length > 0) {
      this.active = null;
      this.emit();
      return;
    }
    this.active = this.queue.shift() ?? null;
    this.activeAt = now;
    this.windupStart = null;
    this.activeJumpStarted = false;
    this.arrivalHeldAt = null;
    if (this.active) {
      // A result card waits for the player: the cap must not drop what is queued behind it.
      if (this.waitingOnPlayer) this.clearSafety();
      this.emit();
      return;
    }
    this.busySince = null;
    this.planned = 0;
    this.clearSafety();
    this.flushWaiters();
    this.emit();
  }

  /** Snaps the queue so the turn can proceed. */
  private forceIdle(): void {
    this.queue = [];
    this.active = null;
    this.ghosts.clear();
    this.pendingOwners.clear();
    this.activeJumpStarted = false;
    this.arrivalHeldAt = null;
    this.busySince = null;
    this.planned = 0;
    this.clearSafety();
    this.flushWaiters();
    this.emit();
  }

  /** Starts the one safety timer for this sequence, counting from when it went busy. */
  private armSafety(now = this.now()): void {
    if (this.safetyTimer != null || this.held || this.waitingOnPlayer) return;
    const spent = this.busySince != null ? Math.max(0, now - this.busySince) : 0;
    const timer = setTimeout(() => {
      this.safetyTimer = null;
      this.forceIdle();
    }, Math.max(0, this.safetyMs - spent));
    (timer as { unref?: () => void }).unref?.();
    this.safetyTimer = timer;
  }

  /** Cancels a pending safety timer. */
  private clearSafety(): void {
    if (this.safetyTimer == null) return;
    clearTimeout(this.safetyTimer);
    this.safetyTimer = null;
  }

  /** Resolves every whenIdle waiter. */
  private flushWaiters(): void {
    const pending = this.waiters.splice(0);
    for (const resolve of pending) resolve();
  }

  /** Tells subscribers the gate is idle. */
  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Runs `action` once ship motion has finished. */
export function afterMotion(action: () => void): () => void {
  let cancelled = false;
  void MotionGate.instance.whenIdle().then(() => {
    if (!cancelled) action();
  });
  return () => {
    cancelled = true;
  };
}
