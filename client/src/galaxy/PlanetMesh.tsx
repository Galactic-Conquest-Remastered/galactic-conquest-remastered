// One map site: baked planet (or waypoint dot), plus ring, callout, capital indicator, and a hit sphere.
import { use, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { DoubleSide, MeshBasicMaterial, Vector2, Vector3, type Sprite } from "three";
import type { GalaxyState, Planet, RouteTier, Side } from "./galaxyData";
import { SPRITE_ASSETS, calloutSprite, emblemSprite, ringMaterial, voteBadgeSprite } from "./planetSprites";
import { BattleRing } from "./BattleRing";
import { WaypointBody } from "./SiteBodies";
import { MotionGate } from "./scene/MotionGate.js";
import { withMinRingWidth } from "./shaders/ringMinWidth";
import { playClickSound } from "../ui/sounds";
import { BakedPlanet } from "./planets/BakedPlanet";
import { CheapPlanet } from "./planets/CheapPlanet";
import { cheapMapPlanets } from "./planets/cheapMapPlanets";
import { recipeForLook } from "./planets/recipes";
import { SharpPlanetPicker, screenDiameter } from "./planets/SharpPlanetPicker";
import { getHighFidelityPlanets, subscribeHighFidelityPlanets } from "../app/highFidelityPlanets";
import {
  BANNER_COMPACT_DIST,
  OWNER_RING_GEOMETRY,
  RING_LIFT,
  RING_RENDER_ORDER,
  RING_SCALE,
  cameraZoom,
  labelFade,
  labelZoomScale,
  ringFade,
  SPHERE_GEOMETRY,
  THIN_RING_GEOMETRY,
  hashId,
  noRaycast,
  planetLabelScale,
  siteHeight,
  visualRadius,
  writeTitleMask,
} from "./sceneShared";

const HIT_MATERIAL = new MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  depthWrite: false,
});
// Map planets are small on screen, so their bakes use a fraction of the lab texture size.
const MAP_BAKE_SCALE = 0.5;
// Scratch center for the screen-size check.
const SHARP_CENTER = new Vector3();
const USE_CHEAP_PLANETS = cheapMapPlanets();
// Name scale matches the old callout's 56px line inside the 0.072 sprite.
const CALLOUT_HEIGHT = 0.03;
// Hex scale matches the old 92px faction hex.
const EMBLEM_HEIGHT = 0.04;
// Name sits to the right of the planet, vertically centered.
const CALLOUT_CENTER = new Vector2(0, 0.5);
// Vote tag hangs off the planet's left rim, vertically centered on it.
const VOTE_CENTER = new Vector2(1, 0.5);
const VOTE_HEIGHT = 0.034;
const TITLE_WORLD = new Vector3();
const TITLE_NDC = new Vector3();

type PlanetMeshProps = {
  planet: Planet;
  factions?: GalaxyState["factions"];
  /** Side whose territory this site counts as for lanes; tints a waypoint's name. */
  territory?: Side | null;
  onOver: (id: string) => void;
  onOut: (id: string) => void;
  onPick: (id: string) => void;
  voteCount?: number;
  voteTier?: RouteTier;
  selected?: boolean;
};

// Renders one planet and forwards its pointer events.
export function PlanetMesh({
  planet,
  factions,
  territory = null,
  onOver,
  onOut,
  onPick,
  voteCount = 0,
  voteTier = "open",
  selected = false,
}: PlanetMeshProps) {
  const assets = use(SPRITE_ASSETS);
  const r = visualRadius(planet);
  const lift = siteHeight(planet);
  // A world always has a look (the galaxy schema requires it); a waypoint has none and draws as a dot.
  const look = planet.capturable ? planet.look : undefined;
  const recipe = useMemo(() => (USE_CHEAP_PLANETS || !look ? null : recipeForLook(look)), [look]);
  const baseSeed = useMemo(() => hashId(planet.id), [planet.id]);
  const seed = planet.tuning?.seed ?? recipe?.defaultSeed ?? baseSeed;
  const roll = (seed - 0.5) * 0.6;
  const fullRef = useRef<Sprite>(null);
  // Second name sprite that fades in over the old owner's during a capture.
  const toRef = useRef<Sprite>(null);
  const emblemRef = useRef<Sprite>(null);
  const voteRef = useRef<Sprite>(null);
  const labelSide = planet.capturable ? planet.owner : territory;
  const ownerFactionId = labelSide ? factions?.[labelSide]?.id : undefined;
  const opponentFactionId = labelSide ? factions?.[labelSide === "a" ? "b" : "a"]?.id : undefined;
  const callout = useMemo(
    () => calloutSprite(planet, ownerFactionId, planet.capturable ? null : labelSide, opponentFactionId),
    [ownerFactionId, opponentFactionId, planet, labelSide],
  );
  const emblem = useMemo(
    () =>
      planet.capturable && planet.owner !== null
        ? emblemSprite(planet.owner, assets, ownerFactionId, opponentFactionId)
        : null,
    [planet.capturable, planet.owner, ownerFactionId, opponentFactionId, assets],
  );
  const voteBadge = useMemo(
    () => (voteCount > 0 ? voteBadgeSprite(voteCount, voteTier) : null),
    [voteCount, voteTier],
  );
  const ring = useMemo(
    () => ringMaterial(planet.capturable ? planet.owner : null, ownerFactionId, opponentFactionId),
    [ownerFactionId, opponentFactionId, planet.capturable, planet.owner],
  );
  // Name and hex follow the globe's size so a small world is not dwarfed by its labels; waypoints have no globe.
  const labelScale = planet.capturable ? planetLabelScale(planet) : { emblem: 1, name: 1 };
  const emblemHeight = EMBLEM_HEIGHT * labelScale.emblem;
  const calloutHeight = planet.capturable
    ? CALLOUT_HEIGHT * (callout.heightScale ?? 1) * labelScale.name
    : CALLOUT_HEIGHT * 0.62;
  // Mesh-safe twin of the sprite ring (SpriteMaterial cannot draw on a Mesh).
  const ringMesh = useMemo(
    () => withMinRingWidth(new MeshBasicMaterial({ color: ring.color, transparent: true, side: DoubleSide, depthWrite: false }), 1, 1.012),
    [ring],
  );
  useEffect(() => () => ringMesh.dispose(), [ringMesh]);
  const ownerRing = useMemo(
    () =>
      withMinRingWidth(
        new MeshBasicMaterial({
          color: "#9aa6ab",
          transparent: true,
          opacity: 0.55,
          side: DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        }),
      ),
    [],
  );
  useEffect(() => () => ownerRing.dispose(), [ownerRing]);
  const baked = recipe !== null;
  const highFidelity = useSyncExternalStore(subscribeHighFidelityPlanets, getHighFidelityPlanets);
  // Sharp bake scale for this planet, from SharpPlanetPicker; undefined while it is not the close-up planet.
  const [sharpScale, setSharpScale] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!baked) return;
    return () => {
      SharpPlanetPicker.instance.remove(planet.id);
      setSharpScale(undefined);
    };
  }, [baked, planet.id]);

  // Planets hold still; only the camera moves.
  useFrame(({ camera, size, viewport }) => {
    if (baked) {
      SHARP_CENTER.set(planet.x, lift, planet.z);
      // With High fidelity planets off, report 0 px so no planet is picked and a sharp one drops back.
      const px = getHighFidelityPlanets() ? screenDiameter(camera, SHARP_CENTER, r, size.height * viewport.dpr) : 0;
      const want = SharpPlanetPicker.instance.report(planet.id, px);
      if (want !== sharpScale) setSharpScale(want);
    }
    const k = labelZoomScale(cameraZoom.dist);
    const fade = labelFade(cameraZoom.dist);
    const full = fullRef.current;
    // Idle rings and names are faded; selecting a planet brings them to full strength (the bold ring replaces the idle one).
    callout.material.opacity = fade;
    // Idle and contested rings fade out at wide zoom; the selected reticle and battle ring stay.
    const rings = ringFade(cameraZoom.dist);
    ownerRing.opacity = 0.28 * rings;
    ringMesh.opacity = rings;
    // During this planet's capture, crossfade the name from the old owner's color to the new owner's.
    const capture = MotionGate.instance.captureActive();
    const playing = capture && capture.action.planetId === planet.id ? capture : null;
    // Capture already finished on the gate but this snapshot still shows the old owner: hold the end state until React catches up.
    const settled = !playing && MotionGate.instance.isCaptureSettled(planet.id, planet.ownerAfterCapture !== undefined);
    const toSide = playing ? playing.action.toSide : settled ? (planet.ownerAfterCapture ?? null) : undefined;
    const incoming =
      toSide !== undefined
        ? calloutSprite(
            { ...planet, owner: toSide },
            toSide ? factions?.[toSide]?.id : undefined,
            null,
            toSide ? factions?.[toSide === "a" ? "b" : "a"]?.id : undefined,
          )
        : null;
    const toSprite = toRef.current;
    if (toSprite) {
      if (incoming) {
        const e = playing ? playing.t * playing.t * (3 - 2 * playing.t) : 1;
        callout.material.opacity = fade * (1 - e);
        incoming.material.opacity = fade * e;
        toSprite.material = incoming.material;
        toSprite.visible = fade > 0.01;
        toSprite.scale.set(calloutHeight * incoming.aspect * k, calloutHeight * k, 1);
      } else {
        toSprite.visible = false;
      }
    }
    if (full) {
      full.visible = fade > 0.01;
      const sx = calloutHeight * callout.aspect * k;
      const sy = calloutHeight * k;
      full.scale.set(sx, sy, 1);
      if (fade > 0.01) {
        TITLE_WORLD.set(planet.x + r * 1.2, lift, planet.z + r * 0.2);
        TITLE_NDC.copy(TITLE_WORLD).project(camera);
        if (TITLE_NDC.z >= -1 && TITLE_NDC.z <= 1) {
          const pe = camera.projectionMatrix.elements;
          const ndcW = pe[0] * sx;
          const ndcH = pe[5] * sy;
          writeTitleMask(TITLE_NDC.x + ndcW * 0.5, TITLE_NDC.y, ndcW * 0.62, ndcH * 1.55);
        }
      }
    }
    const em = emblemRef.current;
    if (em && emblem) {
      emblem.material.opacity = fade * (selected ? 1 : 0.8);
      em.visible = fade > 0.01;
      em.scale.set(emblemHeight * emblem.aspect * k, emblemHeight * k, 1);
      // Screen-sized hex: sit its center just outside the lower-left rim so the icon grazes the planet.
      const camDist = Math.hypot(camera.position.x - planet.x, camera.position.y, camera.position.z - planet.z);
      const half = (emblemHeight * k * camDist) / 2;
      const along = r + half * 1.05;
      em.position.set(-0.62 * along, lift, 0.78 * along);
    }
    const vote = voteRef.current;
    if (vote && voteBadge) {
      vote.visible = cameraZoom.dist <= BANNER_COMPACT_DIST;
      vote.scale.set(VOTE_HEIGHT * voteBadge.aspect * k, VOTE_HEIGHT * k, 1);
    }
  });

  // Marks this planet hovered.
  const handleOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    onOver(planet.id);
  };

  // Clears hover for this planet.
  const handleOut = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    onOut(planet.id);
  };

  // Left-click forwards the pick; the overlay decides what it means.
  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    playClickSound("soft");
    onPick(planet.id);
  };

  return (
    <group position={[planet.x, 0, planet.z]}>
      {look ? (
        <group position-y={lift} scale={r}>
          {USE_CHEAP_PLANETS || !recipe ? (
            <CheapPlanet
              look={look}
              onPointerOver={handleOver}
              onPointerOut={handleOut}
              onClick={handleClick}
            />
          ) : (
            <BakedPlanet
              recipe={recipe}
              seed={seed}
              tuning={planet.tuning}
              roll={roll}
              bakeScale={MAP_BAKE_SCALE}
              sharpScale={sharpScale}
              highFidelity={highFidelity}
              onPointerOver={handleOver}
              onPointerOut={handleOut}
              onClick={handleClick}
              fallback={
                <CheapPlanet look={look} onPointerOver={handleOver} onPointerOut={handleOut} onClick={handleClick} />
              }
            />
          )}
        </group>
      ) : (
        <WaypointBody />
      )}
      {/* Idle ring on every capturable planet and every waypoint (look is null for waypoints). */}
      {(planet.capturable || !look) && !selected && !planet.inBattle ? (
        <mesh
          geometry={OWNER_RING_GEOMETRY}
          material={ownerRing}
          scale={r * RING_SCALE}
          position-y={lift + RING_LIFT}
          renderOrder={RING_RENDER_ORDER}
          raycast={noRaycast}
        />
      ) : null}
      <sprite
        ref={fullRef}
        material={callout.material}
        center={CALLOUT_CENTER}
        position={[r * 1.2, lift, r * 0.2]}
        scale={[calloutHeight * callout.aspect, calloutHeight, 1]}
        renderOrder={20}
        raycast={noRaycast}
      />
      <sprite
        ref={toRef}
        material={callout.material}
        center={CALLOUT_CENTER}
        position={[r * 1.2, lift, r * 0.2]}
        renderOrder={21}
        visible={false}
        raycast={noRaycast}
      />
      {emblem ? (
        <sprite
          ref={emblemRef}
          material={emblem.material}
          position={[-r * 0.8, lift, r * 0.8]}
          scale={[emblemHeight * emblem.aspect, emblemHeight, 1]}
          renderOrder={20}
          raycast={noRaycast}
        />
      ) : null}
      {voteBadge ? (
        <sprite
          ref={voteRef}
          material={voteBadge.material}
          center={VOTE_CENTER}
          position={[-r * 1.3, lift, 0]}
          scale={[VOTE_HEIGHT * voteBadge.aspect, VOTE_HEIGHT, 1]}
          renderOrder={12}
          raycast={noRaycast}
        />
      ) : null}
      {planet.inBattle ? (
        // White glow replaces the planet's idle owner ring while a battle is live.
        <BattleRing radius={r * RING_SCALE} color="#ffffff" y={lift + RING_LIFT} />
      ) : null}
      {planet.contested && !planet.inBattle ? (
        <mesh
          geometry={THIN_RING_GEOMETRY}
          material={ringMesh}
          scale={r * 1.55}
          position-y={lift + RING_LIFT}
          renderOrder={RING_RENDER_ORDER}
          raycast={noRaycast}
        />
      ) : null}
      <mesh
        geometry={SPHERE_GEOMETRY}
        material={HIT_MATERIAL}
        position-y={lift}
        scale={Math.max(r * 2.2, 0.6)}
        onPointerOver={handleOver}
        onPointerOut={handleOut}
        onClick={handleClick}
      />
    </group>
  );
}
