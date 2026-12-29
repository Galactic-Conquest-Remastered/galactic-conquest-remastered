// Every living ship of both sides. Hulls that share a planet are fanned apart.
import { useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { InstancedBufferAttribute, Matrix4, Quaternion, Vector3, type InstancedMesh } from "three";
import { planetById, type GalaxyState, type Planet, type Side } from "./galaxyData";
import { HyperspaceJump, JUMP_PHASES, type HullPose } from "./scene/HyperspaceJump.js";
import { MotionGate, WAITING_ALPHA, type QueuedMove } from "./scene/MotionGate.js";
import { ShipTurn } from "./scene/ShipTurn.js";
import { ShipLayout, type PlacedShip, type RimArc } from "./scene/ShipLayout.js";
import { ShipShadows } from "./scene/ShipShadows.js";
import type { TurnFocusTarget } from "./CameraRig";
import { ShipInstances } from "./ShipModels";
import { placeComebackAnchor } from "./ShipComebackFx";

/** Camera zoom distance when focusing on turn-resolution moves and fleet purchases, for a hull beside a standard
 * world; `ShipLayout.focusDistance` scales it so the hull looks the same size in any galaxy. */
const TURN_FOCUS_DIST = 28;
/** Duration (s) of a newly bought fleet fade-in during planning. */
const BUY_FADE_SEC = 0.65;
/** Orbit speed-up over the original 1.6 rad/s tuning (user, 2026-12-09: 15% faster); every orbit takes 1/ORBIT_PACE of its old time. */
const ORBIT_PACE = 1.15;
/** Orbit speed of a departing hull circling from its flank to its lane anchor, in radians per second. */
const ORBIT_RAD_PER_SEC = 1.6 * ORBIT_PACE;
/** Shortest orbit, so a small arc still reads as a deliberate move. */
const ORBIT_MIN_SEC = 0.5 / ORBIT_PACE;
/** Peak smoothstep acceleration of an orbit, in slot radii per second squared, scaled by pace squared. It stretches
 * short arcs (often the arrival from the lane's drop-out point) so they ease in as gently as a long departure orbit. */
const ORBIT_ACCEL_RAD_PER_SEC2 = 4.8 * ORBIT_PACE * ORBIT_PACE;
/** Share of the orbit spent swinging the nose from its rest heading onto the orbit tangent. */
const NOSE_IN = 0.3;
const SIDES: Side[] = ["a", "b"];
/** Scale used for a hull that is in hyperspace; `PosedHull` hides anything this small. */
const HIDDEN_SCALE = 1e-4;
const Y_AXIS = new Vector3(0, 1, 0);
const X_AXIS = new Vector3(1, 0, 0);
const _matrix = new Matrix4();
const _pos = new Vector3();
const _quat = new Quaternion();
const _roll = new Quaternion();
const _scale = new Vector3();

/** World matrix for a hull pose; stretch runs along the bow (local +X), and roll banks about it. */
function poseMatrix(pose: HullPose, out: Matrix4): Matrix4 {
  _pos.set(pose.x, pose.y, pose.z);
  _quat.setFromAxisAngle(Y_AXIS, pose.yaw);
  if (pose.roll) _quat.multiply(_roll.setFromAxisAngle(X_AXIS, pose.roll));
  const k = pose.visible ? pose.length : HIDDEN_SCALE;
  _scale.set(k * pose.stretch, k * pose.thin, k * pose.thin);
  return out.compose(_pos, _quat, _scale);
}

/** Hover point on a planet's flank for this side. */
function centerHover(planet: Planet, side: Side) {
  return ShipLayout.instance.spot(planet, side);
}

/** Rest heading on a flank: along the rim toward the camera, which is the way a departing hull first orbits. */
const REST_YAW = HyperspaceJump.instance.yawToward(0, 1);

/** Orbit time for an arc flown at the parking slot's orbit speed and acceleration, so departures and arrivals move
 * equally fast. A smoothstep over T peaks at 6 * travel / T^2 acceleration, which sets the floor for short arcs. */
function orbitSeconds(arc: RimArc, slotRadius: number): number {
  if (arc.travel < 1e-4) return 0;
  const r = Math.max(slotRadius, 1e-6);
  const cruise = arc.travel / (ORBIT_RAD_PER_SEC * r);
  const easeIn = Math.sqrt((6 * arc.travel) / (ORBIT_ACCEL_RAD_PER_SEC2 * r));
  return Math.max(ORBIT_MIN_SEC, cruise, easeIn);
}

/** Ease in and out over 0..1, so the orbit starts and stops gently. */
function smoothstep(s: number): number {
  return s * s * (3 - 2 * s);
}

/** One hull's departure or arrival orbit: which move it belongs to, how far along it is, and its arc. */
type Orbit = {
  moveKey: string;
  progress: number;
  startYaw: number;
  seconds: number;
  arc: RimArc;
  /** Arrival only: true once the hull has turned in place onto the orbit's first heading. */
  turned?: boolean;
};

/** Initial hull pose when building instance buffers: mid-jump, parked at its origin while queued, or on its planet. */
function initialHullPose(state: GalaxyState, side: Side, row: PlacedShip, turns: ShipTurn): HullPose | null {
  const dest = planetById(state, row.planetId);
  if (!dest) return null;
  const home = ShipLayout.instance.hover(dest, ShipLayout.instance.sample(dest, row.slot, row.count, row.side));
  const heading = turns.current(`${side}:${row.id}`) ?? REST_YAW;
  const flying = MotionGate.instance.flight();
  if (flying && flying.move.side === side && flying.move.id === row.id) {
    const from = planetById(state, flying.move.fromPlanetId);
    const to = planetById(state, flying.move.toPlanetId);
    if (from && to) {
      const travelYaw = HyperspaceJump.instance.yawToward(to.x - from.x, to.z - from.z);
      const origin = ShipLayout.instance.laneAnchor(from, side, to);
      const arrive = ShipLayout.instance.arrivalAnchor(to, side, from);
      // Hold travel heading through exit; the arrival orbit to the parking spot picks up from here next frame.
      return HyperspaceJump.instance.pose(flying.t, origin, arrive, travelYaw, heading);
    }
  }
  const parkedId = MotionGate.instance.parkedPlanet(side, row.id);
  if (parkedId) {
    const origin = planetById(state, parkedId);
    if (origin) return HyperspaceJump.instance.parked(centerHover(origin, side), heading);
  }
  return HyperspaceJump.instance.parked(home, heading);
}

/** One side's living hulls, each clickable, played in resolution order. */
function FleetSide({
  side,
  state,
  onPickShip,
  turnFocusRef,
}: {
  side: Side;
  state: GalaxyState;
  onPickShip?: (side: Side, fleetId: string) => void;
  turnFocusRef?: RefObject<TurnFocusTarget>;
}) {
  const placed = useMemo(
    () => ShipLayout.instance.place(state).filter((row) => row.side === side),
    [state, side],
  );
  const placedRef = useRef(placed);
  placedRef.current = placed;
  // Rows `usePresentedGalaxy` added for lost hulls; read per frame so a spent ghost hides before React drops it.
  const ghostIds = useMemo(
    () => new Set(state.fleets.find((fleet) => fleet.side === side)?.ships.filter((ship) => ship.ghost).map((ship) => ship.id)),
    [state.fleets, side],
  );
  const ghostIdsRef = useRef(ghostIds);
  ghostIdsRef.current = ghostIds;
  const signature = placed.map((row) => `${row.id}@${row.planetId}:${row.slot}/${row.count}`).join("|");
  const matrices = useRef<InstancedBufferAttribute | null>(null);
  const meshRefs = useRef<InstancedMesh[]>([]);
  // Uniform per-hull turn tracker so ending a turn never accelerates an in-progress rotation.
  const turns = useMemo(() => new ShipTurn(), []);
  // Departure orbit per hull, reset whenever the hull starts a different move.
  const orbits = useRef(new Map<string, Orbit>());
  // Arrival orbit per hull, from the lane's arrival point to its parking spot; dropped once the hull is idle.
  const arrivals = useRef(new Map<string, Orbit>());
  const knownHulls = useRef(new Set<string>());
  const baselined = useRef(false);
  const fadeAlphas = useRef(new Map<string, number>());

  useFrame((_, delta) => {
    const dt = Math.min(Math.max(delta, 0), 0.1);
    MotionGate.instance.tick();
    const attr = matrices.current;
    if (!attr) return;
    const alphaBuf = alphas;
    const activeFlight = MotionGate.instance.flight();
    const activePurchase = MotionGate.instance.purchaseActive();
    const sequence = MotionGate.instance.sequence();
    // Focus is kept through result banners and gaps between actions; the camera only returns to its
    // default framing once the whole queue (every move, battle, capture, banner, regen) has finished.
    if (turnFocusRef && side === "a" && !MotionGate.instance.busy) {
      turnFocusRef.current.active = false;
    }
    if (!baselined.current) {
      baselined.current = true;
      for (const row of placedRef.current) {
        const key = `${side}:${row.id}`;
        knownHulls.current.add(key);
        fadeAlphas.current.set(key, 1);
      }
    }
    for (const row of placedRef.current) {
      const key = `${side}:${row.id}`;
      if (!knownHulls.current.has(key)) {
        knownHulls.current.add(key);
        const isOwnerLivePurchase = !row.waiting && state.phase === "planning" && state.viewerSide === side;
        fadeAlphas.current.set(key, isOwnerLivePurchase ? 0 : 1);
      }
      let alpha = fadeAlphas.current.get(key) ?? 1;
      if (alpha < 1) {
        alpha = Math.min(1, alpha + dt / BUY_FADE_SEC);
        fadeAlphas.current.set(key, alpha);
      }
      if (row.waiting) alpha = WAITING_ALPHA;
      const queuedAlpha = MotionGate.instance.queuedAlpha(side, row.id);
      if (MotionGate.instance.isHullGone(side, row.id, ghostIdsRef.current.has(row.id))) {
        alpha = 0;
      } else if (queuedAlpha != null) {
        alpha = queuedAlpha;
      } else if (
        activePurchase &&
        activePurchase.action.side === side &&
        activePurchase.action.id === row.id
      ) {
        alpha = activePurchase.fade;
      }
      if (alphaBuf && row.index < alphaBuf.length) alphaBuf[row.index] = alpha;

      const flying = activeFlight && activeFlight.move.side === side && activeFlight.move.id === row.id ? activeFlight : null;
      if (flying) {
        const from = planetById(state, flying.move.fromPlanetId);
        const to = planetById(state, flying.move.toPlanetId);
        if (from && to) {
          const travelYaw = HyperspaceJump.instance.yawToward(to.x - from.x, to.z - from.z);
          const initYaw = turns.current(key) ?? REST_YAW;
          // Every departure orbits to its lane and turns onto it, including a hull flying to a battle it will lose:
          // its destroy is queued behind this move (or the client missed its arrival), and it holds its heading only
          // at the blast itself (idle branch below).
          const start = centerHover(from, side);
          const anchor = ShipLayout.instance.laneAnchor(from, side, to);
          const moveKey = `${from.id}>${to.id}`;
          let orbit = orbits.current.get(key);
          if (!orbit || orbit.moveKey !== moveKey) {
            const arc = ShipLayout.instance.rimArc(from, start, anchor);
            // Fly the path at the flank's orbit speed, so spiralling out takes its share of time too.
            const seconds = orbitSeconds(arc, arc.r0);
            orbit = { moveKey, progress: seconds > 0 ? 0 : 1, startYaw: initYaw, seconds, arc };
            orbits.current.set(key, orbit);
          }
          if (orbit.progress < 1) orbit.progress = Math.min(1, orbit.progress + dt / orbit.seconds);
          // Orbit nose-first around the planet to the lane anchor, then turn onto the lane, then wind up and jump.
          const orbiting = orbit.progress < 1;
          let hold = anchor;
          let orbitYaw = initYaw;
          if (orbiting) {
            const rim = ShipLayout.instance.rimPose(orbit.arc, smoothstep(orbit.progress));
            hold = rim.at;
            if (rim.yaw != null) {
              const swing = smoothstep(Math.min(1, orbit.progress / NOSE_IN));
              orbitYaw = HyperspaceJump.instance.lerpYaw(orbit.startYaw, rim.yaw, swing);
            }
            turns.snap(key, orbitYaw);
          }
          // The turn onto the lane only runs before launch; after it, the jump and the arrival own the heading.
          const turn = orbiting
            ? { yaw: orbitYaw, turning: false }
            : flying.launched
              ? { yaw: turns.current(key) ?? travelYaw, turning: false }
              : turns.step(key, travelYaw, dt, initYaw);
          if (MotionGate.instance.syncActiveTurn(orbiting || turn.turning, JUMP_PHASES.turn)) {
            if (turnFocusRef) {
              const dist = ShipLayout.instance.focusDistance(TURN_FOCUS_DIST, hold.length);
              turnFocusRef.current = { active: true, x: hold.x, z: hold.z, dist, fast: false };
            }
            const pose = HyperspaceJump.instance.parked(hold, turn.yaw);
            pose.roll = turns.bank(key, pose.yaw, dt);
            poseMatrix(pose, _matrix).toArray(attr.array as Float32Array, row.index * 16);
            ShipShadows.instance.add(pose.x, pose.y, pose.z, pose.length * 0.48);
            continue;
          }
          const dest = planetById(state, row.planetId);
          const home = dest
            ? ShipLayout.instance.hover(dest, ShipLayout.instance.sample(dest, row.slot, row.count, row.side))
            : centerHover(to, side);
          const end = to.id === dest?.id ? home : centerHover(to, side);
          // The hull drops out of hyperspace on the lane, then orbits to its parking spot (or blast spot).
          const arrive = ShipLayout.instance.arrivalAnchor(to, side, from);
          const t = MotionGate.instance.flight()?.t ?? flying.t;
          let pose = HyperspaceJump.instance.pose(t, anchor, arrive, travelYaw, travelYaw);
          let cruising = false;
          // True while the arrival turn drives the heading through `turns`, which a snap would reset.
          let inertialTurn = false;
          if (t >= JUMP_PHASES.exit) {
            let arrival = arrivals.current.get(key);
            if (!arrival || arrival.moveKey !== moveKey) {
              const arc = ShipLayout.instance.rimArc(to, arrive, end, "short");
              // The slot is this arc's end (r1); the drop-out point sits farther out, so r0 would fly it faster.
              const seconds = orbitSeconds(arc, arc.r1);
              arrival = { moveKey, progress: seconds > 0 ? 0 : 1, startYaw: travelYaw, seconds, arc };
              arrivals.current.set(key, arrival);
            }
            // Mirror of the departure: turn in place at the normal turn rate onto the orbit's first heading, then
            // orbit nose-first at the departure orbit speed.
            if (arrival.seconds > 0 && !arrival.turned) {
              const firstYaw = ShipLayout.instance.rimPose(arrival.arc, 0).yaw ?? arrival.startYaw;
              const turn = turns.step(key, firstYaw, dt, arrival.startYaw);
              if (turn.turning) {
                inertialTurn = true;
                cruising = true;
                pose = HyperspaceJump.instance.parked(arrive, turn.yaw);
              } else {
                arrival.turned = true;
              }
            }
            if (arrival.turned && arrival.progress < 1) {
              arrival.progress = Math.min(1, arrival.progress + dt / arrival.seconds);
            }
            MotionGate.instance.holdArrival(arrival.progress < 1);
            if (arrival.turned) {
              cruising = true;
              const rim = ShipLayout.instance.rimPose(arrival.arc, smoothstep(arrival.progress));
              pose = HyperspaceJump.instance.parked(rim.at, rim.yaw ?? turns.current(key) ?? arrival.startYaw);
            }
          } else {
            arrivals.current.delete(key);
          }
          if (turnFocusRef) {
            const bolt = HyperspaceJump.instance.fx(t, anchor, arrive).bolt;
            const along = bolt ? bolt.head : t < JUMP_PHASES.entry ? 0 : 1;
            turnFocusRef.current = {
              active: true,
              x: cruising ? pose.x : anchor.x + (arrive.x - anchor.x) * along,
              z: cruising ? pose.z : anchor.z + (arrive.z - anchor.z) * along,
              dist: ShipLayout.instance.focusDistance(TURN_FOCUS_DIST, pose.length),
              fast: bolt != null,
            };
          }
          // Fade in and out of hyperspace through the per-hull alpha the hull materials already read.
          if (alphaBuf && row.index < alphaBuf.length && pose.alpha != null) alphaBuf[row.index] = alpha * pose.alpha;
          if (!inertialTurn) turns.snap(key, pose.yaw);
          pose.roll = turns.bank(key, pose.yaw, dt);
          poseMatrix(pose, _matrix).toArray(attr.array as Float32Array, row.index * 16);
          if (pose.visible && (pose.alpha ?? 1) > 0.5) ShipShadows.instance.add(pose.x, pose.y, pose.z, pose.length * 0.48);
          continue;
        }
      }

      arrivals.current.delete(key);
      const queuedMove = sequence.find((move): move is QueuedMove => move.kind === "move" && move.side === side && move.id === row.id);
      const planet = planetById(state, queuedMove?.fromPlanetId ?? row.planetId);
      if (!planet) continue;
      // Idle and queued hulls rest along their rim, turning only to face that rim heading.
      const stored = turns.current(key);
      const cur = stored ?? REST_YAW;
      const atBattle = Boolean(planet.inBattle || planet.contested);
      // A winner keeps its arrival heading until the capture animation and result banner have finished.
      let target = atBattle || MotionGate.instance.isBattleSettling() ? cur : REST_YAW;
      // A hull with its own blast queued or playing holds the heading it had.
      if (MotionGate.instance.isDestroyPending(side, row.id) && stored != null) target = stored;
      const turn = turns.step(key, target, dt, stored ?? target);
      const at = queuedMove
        ? centerHover(planet, side)
        : ShipLayout.instance.hover(planet, ShipLayout.instance.sample(planet, row.slot, row.count, row.side));
      if (turnFocusRef && activePurchase && activePurchase.action.side === side && activePurchase.action.id === row.id) {
        const dist = ShipLayout.instance.focusDistance(TURN_FOCUS_DIST, at.length);
        turnFocusRef.current = { active: true, x: at.x, z: at.z, dist, fast: false };
      }
      const pose = HyperspaceJump.instance.parked(at, turn.yaw);
      pose.roll = turns.bank(key, pose.yaw, dt);
      if (activePurchase?.action.comeback && activePurchase.action.side === side && activePurchase.action.id === row.id) {
        placeComebackAnchor(side, row.id, at);
      }
      poseMatrix(pose, _matrix).toArray(attr.array as Float32Array, row.index * 16);
      if (alpha > 0.005) ShipShadows.instance.add(pose.x, pose.y, pose.z, pose.length * 0.48);
    }
    attr.needsUpdate = true;
    for (const mesh of meshRefs.current) {
      if (!mesh) continue;
      mesh.instanceMatrix = attr;
      mesh.count = attr.count;
    }
  });

  const alphas = useMemo(() => {
    const buf = new Float32Array(placed.length);
    for (const row of placed) {
      const key = `${side}:${row.id}`;
      const fresh = baselined.current && state.phase === "planning" && state.viewerSide === side ? 0 : 1;
      if (MotionGate.instance.isHullGone(side, row.id, ghostIds.has(row.id))) buf[row.index] = 0;
      else buf[row.index] = MotionGate.instance.queuedAlpha(side, row.id) ?? (row.waiting ? WAITING_ALPHA : (fadeAlphas.current.get(key) ?? fresh));
    }
    return buf;
  }, [placed, side, state.phase, state.viewerSide, ghostIds]);
  const initial = useMemo(() => {
    if (placed.length === 0) return null;
    const array = new Float32Array(placed.length * 16);
    for (const row of placed) {
      const pose = initialHullPose(state, side, row, turns);
      if (!pose) continue;
      poseMatrix(pose, _matrix).toArray(array, row.index * 16);
    }
    return new InstancedBufferAttribute(array, 16);
  }, [signature, state, placed, turns]);
  matrices.current = initial;

  if (!initial) return null;
  const done = state.fleets.find((fleet) => fleet.side === side)?.done ?? false;

  return (
    <ShipInstances
      key={signature}
      side={side}
      factionId={state.factions[side]?.id}
      matrices={initial}
      alphas={alphas}
      done={done}
      inert={new Set(placed.filter((row) => row.waiting).map((row) => row.index))}
      bindMeshes={(meshes) => {
        meshRefs.current = meshes;
      }}
      onPick={(index) => {
        const row = placedRef.current.find((ship) => ship.index === index);
        if (row) onPickShip?.(side, row.id);
      }}
    />
  );
}

/** Clears hull occluders before the two fleet sides write this frame. */
function ShipShadowPass() {
  useFrame(() => {
    ShipShadows.instance.clear();
  }, -1);
  return null;
}

/** Renders both sides' living ships from mapped view state. */
export function Fleets({
  state,
  onPickShip,
  turnFocusRef,
}: {
  state: GalaxyState;
  onPickShip?: (side: Side, fleetId: string) => void;
  turnFocusRef?: RefObject<TurnFocusTarget>;
}) {
  return (
    <>
      <ShipShadowPass />
      {SIDES.map((side) => (
        <FleetSide key={side} side={side} state={state} onPickShip={onPickShip} turnFocusRef={turnFocusRef} />
      ))}
    </>
  );
}
