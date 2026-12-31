// Full-bleed 3D galaxy with the scaled HTML HUD on top.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Side } from "../net/wire/primitives.js";
import { useIsSingleplayer } from "../app/AppSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import type { ConquestSessionPort } from "../net/ConquestSessionPort.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import { StageViewport } from "../StageViewport";
import { ConfirmDialog } from "../ui/BfDialog";
import { GalaxyHud, type HudTab } from "./GalaxyHud";
import { GalaxyScene } from "./GalaxyScene";
import { ScreenBackdropViewport } from "./ScreenBackdrop";
import { destinationChoices, planetById, voteCounts } from "./galaxyData";
import type { LaneMark } from "./Lanes";
import { CommandErrorText } from "../net/CommandErrorText.js";
import { useCommands } from "../net/hooks/useCommands.js";
import { createDevMockSessionIfRequested } from "./model/devMock.js";
import { MockConquestSession } from "./model/MockConquestSession.js";
import { MockResetButton } from "./MockResetButton.js";
import { useGalaxyView } from "./model/useGalaxyView.js";
import { serverHolding, usePresentedGalaxy } from "./scene/usePresentedGalaxy.js";
import { MotionGate } from "./scene/MotionGate.js";
import { battleHoldsCamera, startShot, type CameraShot } from "./scene/CameraFraming.js";
import { ShipLayout } from "./scene/ShipLayout.js";
import { FleetInteraction } from "./scene/FleetInteraction.js";
import { FleetVoteMarks } from "./scene/FleetVoteMarks.js";
import type { MyFleetVote } from "./model/types.js";
import { GalaxySceneToast } from "./scene/GalaxySceneToast.js";
import { shipOrderStore } from "./ships/ShipOrderStore.js";
import { ShipOrderNoticeMessage } from "./ships/ShipOrderNotice.js";
import { useShipOrders } from "./ships/useShipOrders.js";
import { useHiddenCursor, useKeyToggle, useUiHidden } from "./scene/useUiToggle.js";
import type { FleetShipOrderView, FleetShipView } from "./model/types.js";
import "../theme.css";
import "./GalaxyOverlayApp.css";

type PendingFleetMove = {
  kind: "commander" | "advisory";
  target: string;
  fleetId: string;
  startedAt: number;
};

/** Ship order to draw, including a move that has not been acked yet. */
function shownOrder(
  ship: FleetShipView | null,
  pending: PendingFleetMove | null,
): FleetShipOrderView | null {
  if (!ship) return null;
  if (!pending || pending.fleetId !== ship.id || pending.kind === "advisory") return ship.order;
  if (!ship.planetId) return ship.order;
  return pending.target === ship.planetId ? ship.order : { kind: "move", to: pending.target };
}

type GalaxyOverlayAppProps = {
  /** First painted frame of the WebGL scene. */
  onReady?: () => void;
};

/** Galaxy stage wired to conquest state or DEV ?mock fixture. */
export function GalaxyOverlayApp({ onReady }: GalaxyOverlayAppProps = {}) {
  const [mockSession, setMockSession] = useState<ConquestSessionPort | null>(
    null,
  );
  const [mockReady, setMockReady] = useState(false);
  // A loaded save rewinds the campaign: the map starts over, so nothing animates from the game that was left.
  const appSession = useConquestSession();

  useEffect(() => {
    let active = true;
    void createDevMockSessionIfRequested().then((session) => {
      if (!active) return;
      setMockSession(session);
      setMockReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  if (!mockReady && isDevMockPending()) {
    return <div className="gx-app">Loading galaxy…</div>;
  }

  if (mockSession) {
    const reset = mockSession instanceof MockConquestSession ? mockSession.resetMoveTest : null;
    return (
      <ConquestProvider session={mockSession}>
        <LoadedGalaxy session={mockSession} onReady={onReady} />
        {reset ? <MockResetButton onReset={reset} /> : null}
      </ConquestProvider>
    );
  }

  return <LoadedGalaxy session={appSession} onReady={onReady} />;
}

// The galaxy stage, started over for each save loaded in this session.
function LoadedGalaxy({ session, onReady }: GalaxyOverlayAppProps & { session: ConquestSessionPort | null }) {
  const loads = useSyncExternalStore(
    useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]),
    () => session?.getSnapshot().events.loads ?? 0,
  );
  // A black cover over the start-over, lifted when the new scene has painted. The first mount has none: the match
  // entry fade covers that one.
  const [firstLoads] = useState(loads);
  const [painted, setPainted] = useState(firstLoads);
  const ready = useCallback(() => {
    setPainted(loads);
    onReady?.();
  }, [loads, onReady]);
  return (
    <>
      <GalaxyOverlayBody key={loads} onReady={ready} />
      {loads !== firstLoads ? <div className={`gx-load-cover${painted === loads ? " is-done" : ""}`} aria-hidden="true" /> : null}
    </>
  );
}

/** True when DEV mock query is present but the fixture is not ready yet. */
function isDevMockPending(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("mock");
}

/** Owns selection, fleet orders, and the HUD/scoreboard split. */
function GalaxyOverlayBody({ onReady }: GalaxyOverlayAppProps) {
  const view = useGalaxyView();
  const commands = useCommands();
  const galaxy = usePresentedGalaxy(view?.galaxy);
  const session = useConquestSession();
  const local = session?.getSnapshot().localPlayer;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [fleetFrom, setFleetFrom] = useState<string | null>(null);
  const [moveMode, setMoveMode] = useState(false);
  const [destinationId, setDestinationId] = useState<string | null>(null);
  const [tab, setTab] = useState<HudTab>("fleet");
  const [toast, setToast] = useState<string | null>(null);
  // Shop/Command/Campaign close while ships move, explode, or regenerate so the camera shots are seen.
  // The server's own motionUntil floor (serverHolding) backstops MotionGate.busy in case a snapshot
  // update was ever missed, so the tab still snaps back even when no local animation got queued.
  // A finished campaign never locks the HUD: its end banner plays over a free map and top buttons.
  const motionBusy = galaxy?.winner == null && (MotionGate.instance.busy || serverHolding(galaxy));
  // A battle that is starting, live, or failed to launch also closes Shop and Campaign. Command stays for the hand-over.
  const battleKind = galaxy?.battle.kind;
  const battleLive = galaxy?.winner == null && (battleKind === "starting" || battleKind === "ready" || battleKind === "failed");
  const hudLocked = motionBusy || battleLive;
  // The host turning the shop off while it is open also sends the player back to the map.
  const shopGone = tab === "shop" && view?.shopEnabled === false;
  useEffect(() => {
    const closed = tab === "command" ? motionBusy : hudLocked || shopGone;
    if (closed && tab !== "fleet") setTab("fleet");
  }, [hudLocked, motionBusy, shopGone, tab]);
  // Destination just ordered; drives the confirm burst in the scene.
  const [pickFlash, setPickFlash] = useState<{ planetId: string; seq: number } | null>(null);
  const [moveBlock, setMoveBlock] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingFleetMove | null>(null);
  const [pendingVote, setPendingVote] = useState<MyFleetVote | null>(null);

  const singleplayer = useIsSingleplayer();
  const viewerSide = galaxy?.viewerSide ?? null;
  const { selectedFleetId } = useShipOrders(galaxy ?? null, viewerSide);
  const canInteract =
    galaxy && local
      ? FleetInteraction.instance.canIssueFleetMoves(galaxy, local)
      : false;
  const isCommander = galaxy?.isCommander ?? false;
  const myVoteRecord = galaxy?.myVote ?? null;

  const focus = galaxy && viewerSide
    ? FleetInteraction.instance.focusShip(galaxy, viewerSide, selectedFleetId)
    : null;
  const focusShip = focus?.isJust ? focus.value : null;
  const viewerPlanetId = focusShip?.planetId ?? null;
  const shown = shownOrder(focusShip, pending);
  const choiceShip = focusShip ? { ...focusShip, order: shown } : null;
  const shipStillThere =
    galaxy && viewerSide && fleetFrom
      ? FleetInteraction.instance.shipAt(galaxy, viewerSide, fleetFrom).isJust
      : false;

  const choices = useMemo(() => {
    if (!galaxy || !choiceShip?.planetId) return [];
    const preview = FleetVoteMarks.instance.previewVotes(
      choiceShip,
      local?.name ?? "",
      myVoteRecord,
      pendingVote,
    );
    return destinationChoices(galaxy, choiceShip, preview.myVote, voteCounts(preview));
  }, [choiceShip, galaxy, local?.name, myVoteRecord, pendingVote]);
  // Amber one-hop paths: standing orders/votes always persist; hovering a neighbor previews it in move mode.
  const previewId = moveMode && canInteract ? (destinationId ?? hoveredId) : null;
  const marks = useMemo<LaneMark[]>(() => {
    if (!galaxy) return [];
    const out: LaneMark[] = [];
    for (const fleet of galaxy.fleets) {
      if (fleet.side !== viewerSide) continue;
      for (const ship of fleet.ships) {
        if (ship.destroyed || !ship.planetId) continue;
        const pendingForShip =
          pending && pending.fleetId === ship.id && fleet.side === viewerSide ? pending : null;
        const order = shownOrder(ship, pendingForShip);
        let target: string | null = order?.kind === "move" ? order.to : null;
        const focused = fleet.side === viewerSide && ship.id === focusShip?.id;
        if (focused && moveMode && canInteract && previewId) {
          target = previewId === ship.planetId ? null : previewId;
        }
        if (!target) continue;
        const tier = fleet.side === viewerSide ? "commander" : "advisory";
        for (const lane of FleetInteraction.instance.hopLanes(galaxy, ship.planetId, target)) {
          out.push({ lane, tier });
        }
      }
    }
    if (viewerPlanetId && focusShip) {
      const preview = FleetVoteMarks.instance.previewVotes(
        focusShip,
        local?.name ?? "",
        myVoteRecord,
        pendingVote,
      );
      const advisory = new Set(preview.voters.map((voter) => voter.target));
      if (!isCommander && previewId) advisory.add(previewId);
      const focusTarget = shown?.kind === "move" ? shown.to : null;
      if (focusTarget) advisory.delete(focusTarget);
      for (const target of advisory) {
        for (const lane of FleetInteraction.instance.hopLanes(galaxy, viewerPlanetId, target)) {
          out.push({ lane, tier: "advisory" });
        }
      }
    }
    return out;
  }, [
    canInteract,
    focusShip?.id,
    galaxy,
    isCommander,
    moveMode,
    local?.name,
    myVoteRecord,
    pendingVote,
    previewId,
    shown,
    focusShip?.votes,
    viewerPlanetId,
    viewerSide,
  ]);
  const votes = useMemo(
    () =>
      Object.fromEntries(
        choices
          .filter((choice) => choice.votes > 0)
          .map((choice) => [
            choice.planetId,
            { count: choice.votes, tier: choice.tier },
          ]),
      ),
    [choices],
  );

  const dispatchFleetTarget = useCallback(
    (planetId: string): boolean => {
      if (!galaxy || !local || !viewerSide) return false;
      if (!FleetInteraction.instance.canIssueFleetMoves(galaxy, local)) return false;
      const picked = FleetInteraction.instance.focusShip(galaxy, viewerSide, selectedFleetId);
      if (picked.isNothing || !picked.value.planetId) return false;
      const from = picked.value.planetId;
      const fleetId = picked.value.id;

      if (
        !FleetInteraction.instance.isLegalTarget(galaxy, from, planetId) &&
        !FleetInteraction.instance.isViewerFleetAt(galaxy, viewerSide, planetId)
      ) {
        return false;
      }
      if (!FleetInteraction.instance.isLegalTarget(galaxy, from, planetId)) return false;

      if (planetId === from) return false;
      if (viewerSide && FleetInteraction.instance.arrivalBlocked(galaxy, viewerSide, planetId)) {
        setMoveBlock("A fleet already occupies that planet.");
        return false;
      }
      // The commander orders the move; only teammates vote (the server refuses a commander's vote).
      if (isCommander) {
        const block = FleetInteraction.instance.orderBlockReason(
          galaxy,
          viewerSide,
          fleetId,
          planetId,
        );
        if (block) {
          setMoveBlock(block);
          return false;
        }
        const order: PendingFleetMove = { kind: "commander", target: planetId, fleetId, startedAt: Date.now() };
        setPending(order);
        void commands.setOrder(fleetId, planetId).then((result) => {
          setPending((current) => (current === order ? null : current));
          if (result.isErr) setToast(CommandErrorText.instance.of(result.error));
        });
        setFleetFrom(from);
        return true;
      }
      const next = { fleetId, target: planetId };
      const current = galaxy.myVote;
      if (current && current.fleetId !== next.fleetId) {
        const at = planetById(galaxy, from);
        setToast(`Vote moved to ${at?.name ?? "that fleet"}`);
      }
      setPendingVote(next);
      void commands.fleetVote(fleetId, planetId).then((result) => {
        setPendingVote((pendingNow) => (pendingNow === next ? null : pendingNow));
        if (result.isErr) setToast(CommandErrorText.instance.of(result.error));
      });
      setFleetFrom(from);
      return true;
    },
    [commands, galaxy, isCommander, local, selectedFleetId, viewerSide],
  );

  // Leaves move mode and clears the planet card.
  const cancelMove = useCallback(() => {
    setMoveMode(false);
    setDestinationId(null);
    setFleetFrom(null);
    shipOrderStore.select(null);
    setSelectedId(null);
  }, []);

  // Routes a planet click through the pure pick rules.
  const handleSelect = useCallback(
    (id: string | null) => {
      if (id === null) {
        cancelMove();
        return;
      }
      if (!galaxy) return;
      const outcome = FleetInteraction.instance.pickOutcome(
        galaxy,
        viewerSide,
        { moveMode, fleetFrom },
        id,
      );
      if (outcome === "ignore") return;
      if (outcome === "destination") {
        if (fleetFrom && FleetInteraction.instance.isLegalTarget(galaxy, fleetFrom, id)) {
          if (dispatchFleetTarget(id)) {
            setPickFlash({ planetId: id, seq: Date.now() });
            cancelMove();
          }
        } else {
          setToast("Fleets jump one lane per turn; pick an adjacent system.");
        }
        return;
      }
      setMoveMode(false);
      setDestinationId(null);
      setSelectedId(id);
      if (outcome === "select_fleet" && viewerSide) {
        const at = FleetInteraction.instance.shipsAt(galaxy, viewerSide, id);
        const cycling = selectedId === id && !!selectedFleetId && at.some((ship) => ship.id === selectedFleetId);
        const next = FleetInteraction.instance.cycleShip(at, cycling ? selectedFleetId : null);
        shipOrderStore.select(next?.id ?? null);
        setFleetFrom(next?.planetId ?? id);
      } else {
        shipOrderStore.select(null);
        setFleetFrom(null);
      }
    },
    [cancelMove, dispatchFleetTarget, fleetFrom, galaxy, moveMode, selectedFleetId, selectedId, viewerSide],
  );

  // Selects our hull, or the planet under an enemy hull; while moving, an enemy hull is a destination.
  const handleSelectFleet = useCallback(
    (side: Side, fleetId: string) => {
      if (!galaxy) return;
      const ship = FleetInteraction.instance.ship(galaxy, side, fleetId);
      if (ship.isNothing || !ship.value.planetId || ship.value.destroyed) return;
      const planetId = ship.value.planetId;
      if (FleetInteraction.instance.hullPicksDestination(viewerSide, { moveMode, fleetFrom }, side)) {
        handleSelect(planetId);
        return;
      }
      setMoveMode(false);
      setDestinationId(null);
      setSelectedId(planetId);
      if (!viewerSide || side !== viewerSide) {
        shipOrderStore.select(null);
        setFleetFrom(null);
        return;
      }
      shipOrderStore.select(fleetId);
      setFleetFrom(planetId);
    },
    [fleetFrom, galaxy, handleSelect, moveMode, viewerSide],
  );

  // One-off camera shot from a notice's Go to; a fresh key re-runs it on the same ship.
  const [goToShot, setGoToShot] = useState<(CameraShot & { key: string }) | null>(null);

  // Go to: selects our ship, back on the map tab, and pans and zooms the camera onto its hull.
  const goToShip = useCallback(
    (fleetId: string) => {
      if (!galaxy || !viewerSide) return;
      const anchor = ShipLayout.instance.anchor(galaxy, viewerSide, fleetId);
      if (!anchor) return;
      setTab("fleet");
      handleSelectFleet(viewerSide, fleetId);
      setGoToShot({ ...startShot(anchor), key: `${fleetId}:${Date.now()}` });
    },
    [galaxy, handleSelectFleet, viewerSide],
  );

  // Escape cancels move mode / fleet selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelMove();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelMove]);

  // Clears the one-move notice on its own.
  useEffect(() => {
    if (!moveBlock) return;
    const id = window.setTimeout(() => setMoveBlock(null), 3200);
    return () => window.clearTimeout(id);
  }, [moveBlock]);

  // Drops move targeting when the viewer can no longer act, and a pick whose ship has left.
  useEffect(() => {
    if (!canInteract) {
      setMoveMode(false);
      setDestinationId(null);
    }
    if (fleetFrom && !shipStillThere) {
      setMoveMode(false);
      setDestinationId(null);
      setFleetFrom(null);
      shipOrderStore.select(null);
    }
  }, [canInteract, fleetFrom, shipStillThere]);

  // Dev mock: ?select=<planetId> opens that planet card once orders can be issued.
  useEffect(() => {
    if (!import.meta.env.DEV || !canInteract || !galaxy) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("mock")) return;
    const id = params.get("select");
    if (!id || !galaxy.planets.some((planet) => planet.id === id)) return;
    setSelectedId((current) => current ?? id);
  }, [canInteract, galaxy]);

  const moveButtonId = FleetInteraction.instance.moveButtonPlanet(
    fleetFrom,
    moveMode,
    canInteract,
  );

  // Set when moving the selected fleet would undo the order or vote already placed on another fleet.
  const [switchWarning, setSwitchWarning] = useState<{ kind: "order" | "vote"; fleetId: string } | null>(null);

  // Opens move mode so a destination click can set the one order or move the vote; warns first when another fleet holds it.
  const startMove = useCallback(() => {
    const selectedShipId = focusShip?.id ?? null;
    if (galaxy && viewerSide) {
      if (isCommander) {
        const holder = galaxy.fleets
          .find((fleet) => fleet.side === viewerSide)
          ?.ships.find((ship) => ship.planetId && !ship.destroyed && ship.order?.kind === "move");
        if (holder && holder.id !== selectedShipId) {
          setSwitchWarning({ kind: "order", fleetId: holder.id });
          return;
        }
      } else if (myVoteRecord && myVoteRecord.fleetId !== selectedShipId) {
        setSwitchWarning({ kind: "vote", fleetId: myVoteRecord.fleetId });
        return;
      }
    }
    setMoveMode(true);
  }, [focusShip?.id, galaxy, isCommander, myVoteRecord, viewerSide]);

  // Confirms the switch: the commander's old order is cleared first, then move mode opens.
  const confirmSwitch = useCallback(() => {
    if (switchWarning?.kind === "order") void commands.clearOrder(switchWarning.fleetId);
    setSwitchWarning(null);
    setMoveMode(true);
  }, [commands, switchWarning]);

  // Cancels the selected fleet's move order and leaves move mode.
  const cancelOrder = useCallback(() => {
    if (!focusShip) return;
    void commands.clearOrder(focusShip.id);
    setMoveMode(false);
    setDestinationId(null);
  }, [focusShip, commands]);
  const canCancelOrder = isCommander && canInteract && focusShip?.order?.kind === "move";

  const sceneActive = tab === "fleet";

  const hullBadges = useMemo(() => {
    if (!galaxy || !viewerSide || !canInteract) return [];
    return FleetVoteMarks.instance.badges({
      state: galaxy,
      side: viewerSide,
      focusId: focusShip?.id ?? null,
      focusOrder: shown,
      viewerName: local?.name ?? "",
      current: myVoteRecord,
      pending: pendingVote,
      voters: singleplayer ? 1 : galaxy.voters,
    });
  }, [canInteract, focusShip?.id, galaxy, local?.name, myVoteRecord, pendingVote, shown, viewerSide]);
  // A selected ship with no orders: its Move button turns amber, under the Needs orders tag on its hull.
  const focusId = focusShip?.id ?? null;
  const moveNeedsOrders =
    moveButtonId != null && focusId != null && hullBadges.some((badge) => badge.fleetId === focusId && badge.rows.length === 0);
  const blockedDestinations = useMemo(
    () =>
      galaxy && canInteract && viewerSide
        ? FleetVoteMarks.instance.blockedDestinations(galaxy, viewerSide, fleetFrom)
        : [],
    [canInteract, fleetFrom, galaxy, viewerSide],
  );
  const moverFleetId = useMemo(() => {
    if (!galaxy || !viewerSide) return null;
    const ship = galaxy.fleets
      .find((fleet) => fleet.side === viewerSide)
      ?.ships.find(
        (row) =>
          row.planetId &&
          !row.destroyed &&
          row.order?.kind === "move",
      );
    return ship?.id ?? null;
  }, [galaxy, viewerSide]);

  const uiHidden = useUiHidden(sceneActive && !switchWarning);
  useHiddenCursor(uiHidden);
  const showFrameRate = useKeyToggle("F2", sceneActive);

  if (!galaxy || !view) {
    return <div className="gx-app">Connect to a campaign to view the galaxy.</div>;
  }

  return (
    <div className="gx-app">
      {uiHidden ? null : <GalaxySceneToast message={toast} onClear={() => setToast(null)} />}
      {switchWarning ? (
        <ConfirmDialog
          aur="Change fleet"
          title={
            switchWarning.kind === "order"
              ? "Moving this fleet will undo the move order on your other fleet."
              : "Moving this fleet will move your vote off the other fleet."
          }
          confirm="Continue"
          onCancel={() => setSwitchWarning(null)}
          onConfirm={confirmSwitch}
        />
      ) : null}
      {!sceneActive ? <ScreenBackdropViewport /> : null}
      <div
        className={`gx-app-scene${sceneActive ? "" : " is-paused"}`}
      >
        <GalaxyScene
          active={sceneActive}
          state={galaxy}
          selectedId={selectedId}
          hoveredId={hoveredId}
          marks={marks}
          votes={singleplayer ? {} : votes}
          onSelect={handleSelect}
          onSelectFleet={handleSelectFleet}
          onHover={setHoveredId}
          onMoveStart={startMove}
          onCancelOrder={canCancelOrder ? cancelOrder : undefined}
          moveButtonId={moveButtonId}
          moveNeedsOrders={moveNeedsOrders}
          hullBadges={hullBadges}
          blockedDestinations={blockedDestinations}
          moverFleetId={moverFleetId}
          pickFlash={pickFlash}
          viewerSide={viewerSide}
          selectedFleetId={selectedFleetId}
          focusFleetId={focusShip?.id ?? null}
          orderFocus={focusShip ? { fleetId: focusShip.id, order: shown } : null}
          goToShot={goToShot}
          holdBattleFocus={view.galaxy.winner == null && battleHoldsCamera(view.galaxy.battle)}
          onReady={onReady}
          hideOverlays={uiHidden}
          showFrameRate={showFrameRate}
        />
      </div>
      <div className="gx-app-hud" hidden={uiHidden}>
        <StageViewport>
          <GalaxyHud
            state={galaxy}
            campaign={view.campaign}
            shopEnabled={view.shopEnabled}
            shop={view.shop}
            election={view.election}
            selectedId={selectedId}
            onClearSelection={() => setSelectedId(null)}
            tab={tab}
            onTab={setTab}
            locked={hudLocked}
            commandLocked={motionBusy}
            battleLive={battleLive}
            onGoToShip={goToShip}
          />
          {moveBlock && tab === "fleet" ? (
            <ShipOrderNoticeMessage message={moveBlock} onDismiss={() => setMoveBlock(null)} />
          ) : null}
        </StageViewport>
      </div>
    </div>
  );
}
