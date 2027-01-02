// Full-size 3D galactic conquest map: planets, lanes, fleets, starfield and camera.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CameraRig, MAX_DIST, type TurnFocusTarget } from "./CameraRig";
import { MotionGate } from "./scene/MotionGate.js";
import { Fleets } from "./Fleets";
import { HyperspaceFx } from "./HyperspaceFx";
import { ShipDestroyFx } from "./ShipDestroyFx";
import { PlanetCaptureFx } from "./PlanetCaptureFx";
import { ShipComebackFx } from "./ShipComebackFx";
import { planetById, territoryOwners, type GalaxyState, type RouteTier } from "./galaxyData";
import { Lanes, type LaneMark } from "./Lanes";
import { PlanetMesh } from "./PlanetMesh";
import { BakeReadiness } from "./planets/BakeReadiness";
import { laneHeight, sharedUniforms, visualRadius } from "./sceneShared";
import type { FleetShipOrderView, Side } from "./model/types.js";
import { AnchorTracker, DestinationBlockView, FleetBadgeView, MoveButtonView, PurchaseFleetBadgeView, ShipDiamondView } from "./scene/MoveButton.js";
import type { HullVoteBadge } from "./scene/FleetVoteMarks.js";
import { GalaxySceneBounds } from "./scene/GalaxySceneBounds.js";
import { ShipLayout } from "./scene/ShipLayout.js";
import { battleHoldsCamera, battleShot, startShot, type CameraShot } from "./scene/CameraFraming.js";
import { factionPalette } from "./model/presentation.js";
import { ShipLighting } from "./scene/ShipLighting";
import { PickPulse } from "./PickPulse";
import { EditorLayer, type GalaxyEditorHooks } from "./EditorLayer";
import { SelectionMarkers } from "./SelectionMarkers";
import { GALAXY_OFFSET, GALAXY_RADIUS, GalaxyBackdrop, galaxyRadiusFor } from "./GalaxyBackdrop";
import { BACKDROP_ORDER, DeepSpace } from "./DeepSpace";
import { Starfield } from "./Starfield";
import { PostStack } from "./PostStack";
import { ShipPinLayer, ShipPinTracker, type ShipPin } from "./ships/ShipOrderPins";
import { useMapOnScreen } from "../ui/mapScreen";
import { FrameRateProbe, FrameRateView } from "./scene/FrameRate";
import { CappedFrameLoop } from "./scene/FramePacer";
import { FrameRateChoices, useFrameRateSetting } from "../app/FrameRateSetting";

export type GalaxySceneProps = {
  active?: boolean;
  state: GalaxyState;
  selectedId: string | null;
  hoveredId: string | null;
  marks?: LaneMark[];
  votes?: Record<string, { count: number; tier: RouteTier }>;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onMoveStart?: () => void;
  /** Clears the selected fleet's move order; offered next to Move only when it has one. */
  onCancelOrder?: () => void;
  moveButtonId?: string | null;
  /** The selected ship has no orders yet: Move carries the amber needs-orders look. */
  moveNeedsOrders?: boolean;
  /** Vote tallies anchored to each viewer hull. */
  hullBadges?: HullVoteBadge[];
  /** Destinations a ship cannot enter because another hull is there. */
  blockedDestinations?: { planetId: string; reason: string }[];
  /** Ship that already holds this turn's move or hold. */
  moverFleetId?: string | null;
  /** Destination just picked; plays a confirm burst on that planet. */
  pickFlash?: { planetId: string; seq: number } | null;
  viewerSide?: GalaxyState["viewerSide"];
  /** Hull the player picked. Ship ids are only unique within a side. */
  selectedFleetId?: string | null;
  /** Ship the order badge follows, including the fallback when nothing is picked. */
  focusFleetId?: string | null;
  onSelectFleet?: (side: Side, fleetId: string) => void;
  /** In-flight order for the focused ship, before the server acks it. */
  orderFocus?: { fleetId: string; order: FleetShipOrderView | null } | null;
  /** Fires once the first frame has drawn (textures and shaders are in). */
  onReady?: () => void;
  /** Map editor input hooks; the camera stops following selection while set. */
  editor?: GalaxyEditorHooks;
  /** One-off camera shot (a toast's Go to); a new `key` pans and zooms onto it. */
  goToShot?: (CameraShot & { key: string }) | null;
  /** True when the live server state already holds a battle, before its banner reveals. */
  holdBattleFocus?: boolean;
  /** F1 hid the map UI: the DOM tags and buttons over the 3D scene are hidden too. */
  hideOverlays?: boolean;
  /** F2 frame rate readout; stays up while F1 hides the rest of the UI. */
  showFrameRate?: boolean;
};

/** A hull with no plan tag that still gets a faction-colored diamond. */
type ShipMarker = { key: string; side: Side; fleetId: string; hex: string; comeback: boolean };

const MAX_FRAME_DT = 1 / 30;
/** Longest SceneReady waits for planet bakes before reporting ready anyway. */
const READY_MAX_MS = 20_000;

/** Stable DOM ref for one map overlay, created once per id. */
function overlayRef(
  map: Map<string, RefObject<HTMLDivElement | null>>,
  id: string,
): RefObject<HTMLDivElement | null> {
  const existing = map.get(id);
  if (existing) return existing;
  const created: RefObject<HTMLDivElement | null> = { current: null };
  map.set(id, created);
  return created;
}
// Samples average fps after a few seconds and stashes it on window for pass-1 notes.
function FpsProbe() {
  const frames = useRef(0);
  const elapsed = useRef(0);
  const logged = useRef(false);
  useFrame((_, dt) => {
    if (logged.current) return;
    frames.current += 1;
    elapsed.current += dt;
    if (elapsed.current < 3) return;
    logged.current = true;
    const fps = frames.current / elapsed.current;
    (window as Window & { __GALAXY_FPS?: number }).__GALAXY_FPS = fps;
    console.info(`[galaxy] fps ${fps.toFixed(1)}`);
  });
  return null;
}

// Reports ready once every planet's bake is done and has painted, so loaders can wait out shader compile and bakes.
// Gives up waiting on bakes after READY_MAX_MS so a stalled bake cannot hold a loader forever.
function SceneReady({ onReady }: { onReady?: () => void }) {
  const gl = useThree((s) => s.gl);
  const sent = useRef(false);
  const frames = useRef(0);
  const waited = useRef(0);
  const cb = useRef(onReady);
  cb.current = onReady;
  useFrame((_, dt) => {
    if (sent.current || !cb.current) return;
    waited.current += dt;
    if (BakeReadiness.instance.pending(gl) > 0 && waited.current * 1000 < READY_MAX_MS) {
      frames.current = 0;
      return;
    }
    frames.current += 1;
    if (frames.current < 2) return;
    sent.current = true;
    cb.current();
  });
  return null;
}

// Advances the shared shader clock with clamped delta so tab switches do not spike animations.
function SceneClock() {
  const simTime = useRef(0);
  useFrame((_, delta) => {
    simTime.current += Math.min(delta, MAX_FRAME_DT);
    sharedUniforms.uTime.value = simTime.current;
  });
  return null;
}

// Scene graph inside the canvas.
function GalaxyContents({
  state,
  selectedId,
  hoveredId,
  marks,
  votes,
  onSelect,
  onHover,
  moveButtonId = null,
  hullBadges = [],
  blockedDestinations = [],
  moverFleetId = null,
  pickFlash = null,
  selectedFleetId = null,
  focusFleetId = null,
  onSelectFleet,
  buttonRef,
  badgeRefs,
  blockRefs,
  pins,
  pinLayerRef,
  suppressMissRef,
  purchaseBadgeRef,
  purchaseAnchor,
  turnFocusRef,
  editor,
  goToShot = null,
  holdBattleFocus = false,
  markers,
  markerRefs,
  onReady,
}: GalaxySceneProps & {
  buttonRef: RefObject<HTMLDivElement | null>;
  badgeRefs: Map<string, RefObject<HTMLDivElement | null>>;
  blockRefs: Map<string, RefObject<HTMLDivElement | null>>;
  pins: ShipPin[];
  pinLayerRef: RefObject<HTMLDivElement | null>;
  suppressMissRef: RefObject<boolean>;
  purchaseBadgeRef: RefObject<HTMLDivElement | null>;
  purchaseAnchor: { x: number; y: number; z: number; extent: number } | null;
  turnFocusRef: RefObject<TurnFocusTarget>;
  markers: ShipMarker[];
  markerRefs: Map<string, RefObject<HTMLDivElement | null>>;
}) {
  const gl = useThree((s) => s.gl);
  const planetHoverRef = useRef<string | null>(null);
  const liveNetwork = useMemo(
    () => GalaxySceneBounds.instance.networkBounds(state.planets),
    [state.planets],
  );
  // Side each site counts as for lane tint and waypoint names.
  const owners = useMemo(() => territoryOwners(state), [state]);
  const pinnedNetworkRef = useRef(liveNetwork);
  if (!editor) pinnedNetworkRef.current = liveNetwork;
  const network = editor ? pinnedNetworkRef.current : liveNetwork;
  const netX = (network.minX + network.maxX) / 2;
  const netZ = (network.minZ + network.maxZ) / 2;
  const galaxyX = netX + GALAXY_OFFSET[0];
  const galaxyZ = netZ + GALAXY_OFFSET[1];
  const galaxyRadius = useMemo(
    () => galaxyRadiusFor(state.planets, galaxyX, galaxyZ),
    [state.planets, galaxyX, galaxyZ],
  );
  const maxDist = MAX_DIST * (galaxyRadius / GALAXY_RADIUS);
  const starArea = useMemo(
    () => ({ cx: galaxyX, cz: galaxyZ, half: galaxyRadius * 2.6 }),
    [galaxyX, galaxyZ, galaxyRadius],
  );
  const isEditor = Boolean(editor);
  const bounds = useMemo(
    () =>
      isEditor
        ? { minX: netX - 280, maxX: netX + 280, minZ: netZ - 280, maxZ: netZ + 280 }
        : GalaxySceneBounds.instance.panBounds(network, galaxyX, galaxyZ),
    [isEditor, netX, netZ, network, galaxyX, galaxyZ],
  );
  const selected = selectedId ? planetById(state, selectedId) : undefined;
  const hovered = hoveredId ? planetById(state, hoveredId) : undefined;
  const moveButtonPlanet = moveButtonId ? planetById(state, moveButtonId) : undefined;
  const shipMark =
    state.viewerSide && selectedFleetId ? ShipLayout.instance.anchor(state, state.viewerSide, selectedFleetId) : null;
  // Where the camera settles once the turn's animations end: the viewer's own focused ship.
  const homeShip =
    state.viewerSide && focusFleetId ? ShipLayout.instance.anchor(state, state.viewerSide, focusFleetId) : null;
  // The world of a live battle: the camera stays on it instead of returning to our ship.
  const battlePlanet =
    battleHoldsCamera(state.battle) && state.battle.planetId ? planetById(state, state.battle.planetId) : undefined;
  const moverMark =
    state.viewerSide && selectedFleetId && moverFleetId && moverFleetId !== selectedFleetId
      ? ShipLayout.instance.anchor(state, state.viewerSide, moverFleetId)
      : null;

  // Tracks the hovered planet and shows a pointer cursor.
  const handleOver = useCallback(
    (id: string) => {
      planetHoverRef.current = id;
      gl.domElement.style.cursor = "pointer";
      onHover(id);
    },
    [gl, onHover],
  );

  // Clears hover when the pointer leaves that planet.
  const handleOut = useCallback(
    (id: string) => {
      if (planetHoverRef.current !== id) return;
      planetHoverRef.current = null;
      gl.domElement.style.cursor = "";
      onHover(null);
    },
    [gl, onHover],
  );

  useEffect(() => () => void (gl.domElement.style.cursor = ""), [gl]);

  return (
    <>
      <SceneClock />
      <FpsProbe />
      <ShipLighting />
      <Suspense fallback={null}>
        <DeepSpace cx={galaxyX} cz={galaxyZ} radius={galaxyRadius} maxDist={maxDist} />
        <Starfield count={4200} area={starArea} brightness={0.5} renderOrder={BACKDROP_ORDER.stars} />
        <GalaxyBackdrop cx={galaxyX} cz={galaxyZ} focusX={netX} focusZ={netZ} radius={galaxyRadius} />
        {state.planets.map((p) => (
          <PlanetMesh
            key={p.id}
            planet={p}
            factions={state.factions}
            territory={owners.get(p.id) ?? null}
            onOver={handleOver}
            onOut={handleOut}
            onPick={onSelect}
            voteCount={votes?.[p.id]?.count ?? 0}
            voteTier={votes?.[p.id]?.tier}
            selected={selected?.id === p.id}
          />
        ))}
        {/* Inside the planets' Suspense: it mounts with them, so their bake holds count before its first frame. */}
        <SceneReady onReady={onReady} />
      </Suspense>
      <Lanes state={state} owners={owners} marks={marks} />
      {editor ? <EditorLayer editor={editor} hoveredId={hoveredId} selectedId={selectedId} planetHoverRef={planetHoverRef} suppressMissRef={suppressMissRef} state={state} /> : null}
      <PickPulse
        planet={pickFlash ? state.planets.find((p) => p.id === pickFlash.planetId) : undefined}
        seq={pickFlash?.seq ?? 0}
      />
      <SelectionMarkers
        selected={selected}
        ownerFactionId={selected?.owner ? state.factions[selected.owner]?.id : undefined}
        opponentFactionId={selected?.owner ? state.factions[selected.owner === "a" ? "b" : "a"]?.id : undefined}
        hovered={hovered}
        mover={moverMark && state.viewerSide ? { ...moverMark, side: state.viewerSide } : null}
      />
      {moveButtonPlanet ? (
        <AnchorTracker
          elRef={buttonRef}
          x={shipMark?.x ?? moveButtonPlanet.x}
          y={laneHeight(moveButtonPlanet)}
          z={shipMark?.z ?? moveButtonPlanet.z}
          extent={visualRadius(moveButtonPlanet)}
          placement="below"
        />
      ) : null}
      {state.viewerSide
        ? hullBadges.map((badge) => {
            const anchor = ShipLayout.instance.anchor(state, state.viewerSide!, badge.fleetId);
            if (!anchor) return null;
            return (
              <AnchorTracker
                key={badge.fleetId}
                elRef={overlayRef(badgeRefs, badge.fleetId)}
                x={anchor.x}
                y={anchor.y}
                z={anchor.z}
                extent={anchor.extent}
                placement="above"
              />
            );
          })
        : null}
      {markers.map((marker) => {
        const anchor = ShipLayout.instance.anchor(state, marker.side, marker.fleetId);
        if (!anchor) return null;
        return (
          <AnchorTracker
            key={marker.key}
            elRef={overlayRef(markerRefs, marker.key)}
            x={anchor.x}
            y={anchor.y}
            z={anchor.z}
            extent={anchor.extent}
            placement="above"
          />
        );
      })}
      {blockedDestinations.map((block) => {
        const planet = planetById(state, block.planetId);
        if (!planet) return null;
        return (
          <AnchorTracker
            key={block.planetId}
            elRef={overlayRef(blockRefs, block.planetId)}
            x={planet.x}
            y={laneHeight(planet)}
            z={planet.z}
            extent={visualRadius(planet)}
            placement="right"
          />
        );
      })}
      {purchaseAnchor ? (
        <AnchorTracker
          elRef={purchaseBadgeRef}
          x={purchaseAnchor.x}
          y={purchaseAnchor.y}
          z={purchaseAnchor.z}
          extent={purchaseAnchor.extent}
          placement="above"
        />
      ) : null}
      <ShipPinTracker pins={pins} layerRef={pinLayerRef} />
      <Suspense fallback={null}>
        <Fleets state={state} onPickShip={onSelectFleet} turnFocusRef={turnFocusRef} />
      </Suspense>
      <HyperspaceFx state={state} />
      <ShipDestroyFx state={state} turnFocusRef={turnFocusRef} />
      <PlanetCaptureFx state={state} turnFocusRef={turnFocusRef} />
      <ShipComebackFx state={state} />
      <CameraRig
        bounds={bounds}
        homeX={netX}
        homeZ={netZ}
        defaultZoom={state.defaultZoom}
        focusId={editor ? null : (selected?.id ?? null)}
        focusX={selected?.x ?? 0}
        focusZ={selected?.z ?? 0}
        planetHoverRef={planetHoverRef}
        turnFocusRef={turnFocusRef}
        returnTo={editor || !homeShip ? null : { x: homeShip.x, z: homeShip.z }}
        start={editor ? null : battlePlanet ? battleShot(battlePlanet) : homeShip ? startShot(homeShip) : null}
        holdFocus={!editor && (battlePlanet != null || holdBattleFocus)}
        battle={editor || !battlePlanet ? null : { ...battleShot(battlePlanet), key: battlePlanet.id }}
        goTo={editor ? null : goToShot}
        maxDist={maxDist}
      />
    </>
  );
}

// Full-size R3F canvas for the galaxy map.
export function GalaxyScene(props: GalaxySceneProps) {
  const {
    active = true,
    onSelect,
    onSelectFleet,
    onMoveStart,
    onCancelOrder,
    moveButtonId,
    moveNeedsOrders = false,
    hullBadges = [],
    blockedDestinations = [],
    focusFleetId = null,
    orderFocus = null,
    viewerSide = null,
  } = props;
  const buttonRef = useRef<HTMLDivElement>(null);
  const badgeRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const blockRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const pinLayerRef = useRef<HTMLDivElement>(null);
  const markerRefs = useRef(new Map<string, RefObject<HTMLDivElement | null>>());
  const suppressMissRef = useRef(false);
  const purchaseBadgeRef = useRef<HTMLDivElement>(null);
  const turnFocusRef = useRef<TurnFocusTarget>({ active: false, x: 0, z: 0, dist: 28 });
  const [, bumpGate] = useState(0);
  useEffect(() => MotionGate.instance.subscribe(() => bumpGate((n) => n + 1)), []);
  const activeAction = MotionGate.instance.activeAction();
  const purchaseAnchor = useMemo(() => {
    // Bought ships read "Purchased new fleet"; respawns read "Ship respawned" or the turns left; comebacks name the bonus.
    if (activeAction?.kind !== "purchase") return null;
    return ShipLayout.instance.anchor(props.state, activeAction.side, activeAction.id);
  }, [activeAction, props.state]);
  const orderPins = useMemo<ShipPin[]>(() => {
    const nameOf = (id: string) => planetById(props.state, id)?.name ?? id;
    const pins: ShipPin[] = [];
    for (const row of ShipLayout.instance.place(props.state)) {
      if (row.side !== viewerSide) continue;
      if (row.id === focusFleetId) continue;
      const ship = props.state.fleets.find((fleet) => fleet.side === row.side)?.ships.find((item) => item.id === row.id);
      const order =
        orderFocus && viewerSide === row.side && orderFocus.fleetId === row.id ? orderFocus.order : (ship?.order ?? null);
      if (!order) continue;
      const planet = planetById(props.state, row.planetId);
      if (!planet) continue;
      const sample = ShipLayout.instance.sample(planet, row.slot, row.count, row.side);
      pins.push({
        key: `order:${row.side}:${row.id}`,
        x: sample.x,
        y: laneHeight(planet),
        z: sample.z,
        extent: visualRadius(planet),
        label: ShipLayout.instance.pinText(order, nameOf),
        detail: "",
        fleet: { side: row.side, fleetId: row.id },
      });
    }
    return pins;
  }, [focusFleetId, orderFocus, props.state, viewerSide]);
  const pins = orderPins;
  // Every parked hull without a plan tag gets a faction diamond; hidden while ships fly, since anchors are parked spots.
  const motionBusy = MotionGate.instance.busy;
  const markers = useMemo<ShipMarker[]>(() => {
    if (props.editor || motionBusy) return [];
    const tagged = new Set(hullBadges.map((badge) => badge.fleetId));
    return ShipLayout.instance
      .place(props.state)
      .filter((row) => !(row.side === viewerSide && tagged.has(row.id)))
      .map((row) => ({
        key: `${row.side}:${row.id}`,
        side: row.side,
        fleetId: row.id,
        comeback: props.state.comebacks[row.side] != null,
        hex: factionPalette(
          row.side,
          props.state.factions[row.side]?.id,
          props.state.factions[row.side === "a" ? "b" : "a"]?.id,
        ).labelHex,
      }));
  }, [hullBadges, motionBusy, props.editor, props.state, viewerSide]);
  const viewerHex = viewerSide
    ? factionPalette(
        viewerSide,
        props.state.factions[viewerSide]?.id,
        props.state.factions[viewerSide === "a" ? "b" : "a"]?.id,
      ).labelHex
    : undefined;
  // No WebGL frames while Battlefront is in front (not minimized) or our window is hidden: the game gets the GPU.
  const mapOnScreen = useMapOnScreen();
  const drawing = active && mapOnScreen;
  // A frame rate cap below the display's rate draws on demand, paced by CappedFrameLoop.
  const frameCap = FrameRateChoices.instance.cap(useFrameRateSetting());
  const frameRateRef = useRef<HTMLDivElement>(null);
  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
    <Canvas
      style={{ width: "100%", height: "100%" }}
      dpr={[1, 1.5]}
      // No MSAA on the canvas itself: PostStack draws through its own 4x MSAA buffers and only a full-screen grade reaches it.
      gl={{ antialias: false }}
      shadows="percentage"
      flat
      frameloop={drawing ? (frameCap.isJust ? "demand" : "always") : "never"}
      camera={{ fov: 40, near: 0.1, far: 4000, position: [0, 22, 8] }}
      onPointerMissed={(e) => {
        if (e.button === 0 && !suppressMissRef.current && props.editor?.tool !== "add") onSelect(null);
      }}
    >
      <color attach="background" args={["#000000"]} />
      <GalaxyContents
        {...props}
        buttonRef={buttonRef}
        badgeRefs={badgeRefs.current}
        blockRefs={blockRefs.current}
        pins={pins}
        pinLayerRef={pinLayerRef}
        suppressMissRef={suppressMissRef}
        purchaseBadgeRef={purchaseBadgeRef}
        purchaseAnchor={purchaseAnchor}
        turnFocusRef={turnFocusRef}
        markers={markers}
        markerRefs={markerRefs.current}
      />
      {typeof window !== "undefined" && new URLSearchParams(window.location.search).has("nopost") ? null : (
        <PostStack />
      )}
      {props.showFrameRate ? <FrameRateProbe target={frameRateRef} /> : null}
      {drawing && frameCap.isJust ? <CappedFrameLoop fps={frameCap.value} /> : null}
    </Canvas>
    {props.showFrameRate ? <FrameRateView elRef={frameRateRef} /> : null}
    <div style={{ display: props.hideOverlays ? "none" : "contents" }}>
    <ShipPinLayer
      pins={pins}
      layerRef={pinLayerRef}
      onPick={(pin) => {
        if (pin.fleet) onSelectFleet?.(pin.fleet.side, pin.fleet.fleetId);
        else if (pin.planetId) onSelect(pin.planetId);
      }}
    />
    {hullBadges.map((badge) => (
      <FleetBadgeView
        key={badge.fleetId}
        elRef={overlayRef(badgeRefs.current, badge.fleetId)}
        rows={badge.rows}
        compact={badge.compact}
        yours={badge.yours}
        holdsMove={badge.holdsMove}
        yourTarget={badge.compact ? null : badge.yourTarget}
        comeback={viewerSide != null && props.state.comebacks[viewerSide] != null}
        hex={viewerHex}
      />
    ))}
    {markers.map((marker) => (
      <ShipDiamondView key={marker.key} elRef={overlayRef(markerRefs.current, marker.key)} hex={marker.hex} comeback={marker.comeback} />
    ))}
    {blockedDestinations.map((block) => (
      <DestinationBlockView
        key={block.planetId}
        elRef={overlayRef(blockRefs.current, block.planetId)}
        reason={block.reason}
      />
    ))}
    {purchaseAnchor ? (
      <PurchaseFleetBadgeView
        elRef={purchaseBadgeRef}
        respawned={activeAction?.kind === "purchase" && activeAction.regen === true}
        comeback={activeAction?.kind === "purchase" && activeAction.comeback === true}
        waiting={activeAction?.kind === "purchase" ? activeAction.waiting : undefined}
      />
    ) : null}
    {moveButtonId && onMoveStart ? (
      <MoveButtonView elRef={buttonRef} onMove={onMoveStart} onCancel={onCancelOrder} needsOrders={moveNeedsOrders} />
    ) : null}
    </div>
    </div>
  );
}
