// Galaxy map HUD: turn bar, tabs, planet card, and Tab scoreboard.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useIsHost, useLeaveCampaign, usePlay } from "../app/AppSession.js";
import { MasterServerHost } from "../app/MasterServerHost.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { CampaignSummaryDialog, quitCampaignCopy } from "./battle/CampaignEnd";
import { useBattleJoin } from "../app/BattleJoin.js";
import { CampaignChat } from "../chat/CampaignChat.js";
import { useCommands } from "../net/hooks/useCommands.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import { planetById, type GalaxyViewState, type Planet, type Side } from "./galaxyData";
import type { PlanetBonusView } from "./model/types.js";
import { bonusMarkSide, planetBonusLabel } from "./model/PlanetBonuses.js";
import { factionPalette } from "./model/presentation.js";
import { SidePresentation } from "./model/SidePresentation.js";
import type { CampaignViewState, ElectionViewState, ShopViewState } from "./model/types.js";
import { GalaxyScoreboard } from "./GalaxyScoreboard";
import { FactionEmblem } from "./FactionEmblem";
import { MatchScoreboard, useHoldTab } from "./MatchScoreboard";
import { ShopPanel, type ShopAction } from "./ShopPanel";
import { CommandPanel, type CommandSubtab } from "./CommandPanel";
import { CampaignPanel } from "./CampaignPanel";
import { ElectionCallNotice } from "./ElectionCallNotice";
import { CommanderSuccessionNotice } from "./CommanderSuccessionNotice";
import { useSeenFocused } from "./hud/useSeenFocused.js";
import { ElectionResultNotice } from "./ElectionResultNotice";
import { closedBallot, type BallotOutcome } from "./model/electionNotices.js";
import { ServerClock } from "../net/ServerClock.js";
import { WaitingForPlayersNotice } from "./WaitingForPlayersNotice";
import { ShopNotifications } from "./ShopNotifications";
import { NoticeSlot } from "./NoticeSlot";
import { CommanderOrderNotices } from "./ships/CommanderOrderNotices";
import { planetShipYard, ShipYardSection } from "./ships/ShipYardSection";
import "./ships/ships.css";
import {
  CreditIcon,
  CommandIcon,
  FlagIcon,
  LockIcon,
  RouteIcon,
  StarIcon,
  UserRoundIcon,
  UsersIcon,
} from "../ui/icons";
import { playClickSound, playHoverSound } from "../ui/sounds";
import { setGalaxyMusicBed } from "../ui/music";
import { useMapOnScreen } from "../ui/mapScreen";
import { appLog } from "../app/AppLog.js";
import { PLANET_CARD_ART, warmPlanetPanel } from "./hud/PlanetPanelWarmup";
import { PlanetSky } from "./hud/PlanetSky";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import { packCount } from "@shared/galaxy/bonuses.js";
import { CreditsWidget } from "./CreditsWidget.js";
import { ConfirmDialog, PauseDialog } from "../ui/BfDialog";
import { PauseClockSync } from "./hud/PauseClockSync.js";
import { useHasChildren } from "./hud/useHasChildren.js";
import { turnBarFill, turnMsLeft } from "./hud/turnClock.js";
import { SettingsScreen } from "../screens/SettingsScreen";
import { SaveFilesDialog, type SaveFilesMode } from "./SaveFilesDialog";
import { maySurrender, mayWin } from "./battle/surrender.js";
import { BattleLiveBanner } from "./battle/BattleLiveBanner";
import { BattleResultCard } from "./battle/BattleResultCard";
import { OutcomeBanner } from "./battle/VictoryBanner";
import { MotionGate } from "./scene/MotionGate.js";
import "./battle/BattleStatus.css";
import "./GalaxyHud.css";

export type GalaxyHudProps = {
  state: GalaxyViewState;
  campaign: CampaignViewState;
  /** False when the host turned the shop off: no Shop tab. */
  shopEnabled: boolean;
  shop: ShopViewState | null;
  election: ElectionViewState | null;
  selectedId: string | null;
  onClearSelection: () => void;
  tab: HudTab;
  onTab: (tab: HudTab) => void;
  /** True during a battle or a turn's animations: Shop and Campaign are unavailable. */
  locked: boolean;
  /** True during a turn's animations: the Command tab is unavailable too. */
  commandLocked: boolean;
  /** True while a battle is starting, live or failed: Command offers only the hand-over. */
  battleLive: boolean;
  /** Selects one of the viewer's ships and flies the camera onto it. */
  onGoToShip?: (fleetId: string) => void;
};

export type HudTab = "fleet" | "shop" | "command" | "campaign";

// Formats seconds as mm:ss for the turn timer.
function formatTimer(sec: number): string {
  const m = Math.floor(Math.max(0, sec) / 60);
  const s = Math.max(0, sec) % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Faction emblem on its colored hex.
function FactionHex({ state, side, size }: { state: GalaxyViewState; side: Side; size: number }) {
  const { id, name } = state.factions[side];
  return (
    <span
      className={`gx-own-hex gx-own-hex--${SidePresentation.instance.visualSkin(side)}`}
      style={{ background: factionPalette(side, id, state.factions[side === "a" ? "b" : "a"].id).hex }}
      role="img"
      aria-label={name}
      title={name}
    >
      <FactionEmblem factionId={id} size={size} />
    </span>
  );
}

// Planet-card value for a bonus row.
function bonusValue(bonus: PlanetBonusView): ReactNode {
  if (bonus.type === "shop-discount") return `${bonus.percent}% off`;
  if (bonus.type === "unlock") return bonus.free ? "Free unlock" : "Unlock";
  if (bonus.type === "grant") {
    if (bonus.inPacks) return `Grant ${packCount(bonus.qty)} on conquer`;
    return bonus.qty === 1 ? "Grant on conquer" : `Grant ×${bonus.qty} on conquer`;
  }
  if (bonus.type === "battle-income") return `+${bonus.percent}%`;
  if (bonus.type === "shipyard") return bonus.percent > 0 ? `Ships ${bonus.percent}% off` : null;
  if (bonus.type === "recruitment-center") return `+${bonus.amount}${bonus.inPercent ? "%" : ""} per pack`;
  return <CreditText text={`${formatCredits(bonus.credits)} / turn`} />;
}

// Planet-card credit value: the credit mark as a prefix, then the text, sized to the 15px kv row.
function CreditText({ text }: { text: string }) {
  return (
    <span className="gx-credits">
      <CreditIcon size={11} />
      <span className="gx-credits-n">{text}</span>
    </span>
  );
}

// Maps owner side to the display faction name from the view's faction cards.
function factionLabel(state: GalaxyViewState, side: Side): string {
  return state.factions[side].name;
}

// Galaxy map chrome laid over the 3D board.
export function GalaxyHud({
  state,
  campaign,
  shopEnabled,
  shop,
  election,
  selectedId,
  onClearSelection,
  tab,
  onTab: setTab,
  locked,
  commandLocked,
  battleLive,
  onGoToShip,
}: GalaxyHudProps) {
  const commands = useCommands();
  const play = usePlay();
  const singleplayer = play === "singleplayer";
  const leftStackRef = useRef<HTMLDivElement>(null);
  const noticesUp = useHasChildren(leftStackRef);
  const viewerShips = state.viewerSide ? state.fleets.find((fleet) => fleet.side === state.viewerSide)?.ships : undefined;
  const battleJoin = useBattleJoin();
  const tabHeld = useHoldTab();
  const { status, localConnection, isHost: serverSaysHost } = useConquestStatus();
  const [secondsLeft, setSecondsLeft] = useState(state.secondsLeft);
  const [callDismissed, setCallDismissed] = useState(false);
  const [successionDismissedKey, setSuccessionDismissedKey] = useState<string | null>(null);
  const successionSeen = useSeenFocused(state.commanderSuccession?.key ?? null);
  const [commandSubtab, setCommandSubtab] = useState<CommandSubtab>("elections");
  useEffect(() => {
    if (tab !== "command") setCommandSubtab("elections");
  }, [tab]);
  const [ballotOutcome, setBallotOutcome] = useState<BallotOutcome | null>(null);
  const previousElection = useRef(election);
  const [surrenderOpen, setSurrenderOpen] = useState(false);
  const [endTurnConfirmOpen, setEndTurnConfirmOpen] = useState(false);
  const [campaignBannerDismissed, setCampaignBannerDismissed] = useState(false);
  // Inaction banner plays once per timed-out turn; one already recorded when the map mounts counts as seen.
  const [ackedInaction, setAckedInaction] = useState(state.lastInaction);
  // Where the quit confirm was opened from, so that cancelling it goes back there; null while it is closed.
  const [quitFrom, setQuitFrom] = useState<"menu" | "map" | null>(null);
  const quitOpen = quitFrom !== null;
  // Kept above ShopPanel so an in-flight buy/vote/revoke stays pending across Shop tab remounts.
  const [pendingShopAction, setPendingShopAction] = useState<ShopAction | null>(null);
  // Escape on the map opens the pause menu (Settings / Save / Load / Quit); Settings covers the map, blurred.
  const [pauseOpen, setPauseOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savesOpen, setSavesOpen] = useState<SaveFilesMode | null>(null);
  // Singleplayer pause: the planning clock stops while the pause menu, its Settings, or the quit confirm is up.
  const pauseSync = useMemo(
    () => new PauseClockSync({ pause: () => void commands.pauseClock(), resume: () => void commands.resumeClock() }),
    [commands],
  );
  const menuPaused = singleplayer && (pauseOpen || settingsOpen || quitOpen || savesOpen !== null);
  useEffect(() => {
    pauseSync.update(menuPaused, `${state.turn}:${state.phase}`);
  }, [pauseSync, menuPaused, state.turn, state.phase]);
  useEffect(() => () => pauseSync.update(false, ""), [pauseSync]);
  // End summary shows once after the banner; "View galaxy" closes it and leaves the map roamable.
  const [summaryOpen, setSummaryOpen] = useState(true);
  const isHost = useIsHost();
  const leaveCampaign = useLeaveCampaign();
  const players = useCampaignView((view) => view?.players);
  const displaced = useMemo(() => {
    const me = state.viewerPlayerId;
    return (players ?? []).filter((player) => player.id !== me && player.connected).length;
  }, [players, state.viewerPlayerId]);
  // Dev builds only: a production build never offers the cheat buttons.
  const battleCheats = useCampaignView((view) => view?.settings.battleCheats) ?? false;
  const cheats = import.meta.env.DEV && battleCheats;
  const surrenderable = maySurrender({
    play,
    isCommander: state.commanders.some((commander) => commander.side === state.viewerSide && commander.playerId === state.viewerPlayerId),
    others: displaced,
    participates: state.battle.viewerParticipates,
    cheats,
  });
  const winnable = mayWin({ participates: state.battle.viewerParticipates, cheats });
  const turnBarRef = useRef<HTMLDivElement>(null);
  // Result card shows per finished battle (incl. auto-victory skips) off `lastResult`, which the server
  // always provides regardless of whether it has already chained into a new battle's live `kind`; stays
  // up until dismissed so a chained second battle's banner never silently overwrites the first's result.
  // None replay for battles finished before mount.
  const [ackedResultCount, setAckedResultCount] = useState(state.battle.historyCount);
  const [motionBusy, setMotionBusy] = useState(MotionGate.instance.hasPendingTurnAnimation());
  // Decode the card art for this map's looks and the card fonts now, so the first planet click does not pay for them mid-pan.
  useEffect(() => warmPlanetPanel(state.planets.flatMap((planet) => (planet.look ? [planet.look] : []))), [state.planets]);
  useEffect(() => {
    setMotionBusy(MotionGate.instance.hasPendingTurnAnimation());
    return MotionGate.instance.subscribe(() => setMotionBusy(MotionGate.instance.hasPendingTurnAnimation()));
  }, []);
  // A played Kyber match reports its result while BF2 is still in front. The whole after-battle sequence (turn
  // animations, then the result card or campaign banner) waits until the map is on screen again, or it plays out
  // unseen behind the game. Another app having focus (a browser, a second test client) does not hold it.
  const mapOnScreen = useMapOnScreen();
  useEffect(() => {
    MotionGate.instance.hold(!mapOnScreen);
    appLog("info", "map", mapOnScreen ? "map on screen: after-battle sequence plays" : "map off screen: after-battle sequence held");
  }, [mapOnScreen]);
  // Leaving the map never leaves the shared queue held for the next campaign.
  useEffect(() => () => MotionGate.instance.hold(false), []);
  // A rebuilt gc-master never reaches an already-running host process (it keeps executing whatever
  // it loaded at spawn time); warn the host so they know to leave and rejoin to pick up a fix.
  const [buildStale, setBuildStale] = useState(false);
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  useEffect(() => {
    if (!isHost) {
      setBuildStale(false);
      return;
    }
    let cancelled = false;
    const check = () => {
      void MasterServerHost.instance.buildFreshness().then((freshness) => {
        if (!cancelled) setBuildStale(freshness.stale);
      });
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isHost]);

  const viewerSide = state.viewerSide;
  const viewerFleet = useMemo(
    () => state.fleets.find((f) => f.side === viewerSide),
    [state.fleets, viewerSide],
  );
  const isCommander = campaign.isCommander;
  const canCommandFleet =
    isCommander &&
    state.phase === "planning" &&
    viewerFleet != null &&
    !viewerFleet.done;
  const canReopenTurn =
    isCommander &&
    state.phase === "planning" &&
    viewerFleet != null &&
    viewerFleet.done;
  const viewerIsPlayer =
    viewerSide != null &&
    state.viewerPlayerId != null &&
    state.viewerRole !== "observer";
  const canVoteHold =
    !singleplayer &&
    !isCommander &&
    viewerIsPlayer &&
    state.phase === "planning" &&
    viewerFleet != null &&
    !viewerFleet.done;
  const hasOrderedFleetMove = Boolean(viewerFleet?.ships.some((ship) => ship.order?.kind === "move"));

  const selected = selectedId ? planetById(state, selectedId) : undefined;

  // While the finished turn plays out (or its battle runs) the clock is meaningless: the Time cell says so and the bar holds.
  // Singleplayer turns have no time limit, so the widget drops its Time cell and bar.
  const turnStatus = state.phase === "resolving" ? "Resolving" : state.phase === "battle" ? "Battle" : null;

  // Counts down against server time; the bar shows the share of the whole turn used, so a new snapshot never restarts it.
  useEffect(() => {
    if (turnStatus) return;
    const clock = state.turnClock;
    let raf = 0;
    const tick = () => {
      const now = ServerClock.instance.nowMs();
      if (turnBarRef.current) turnBarRef.current.style.width = `${turnBarFill(clock, now) * 100}%`;
      const next = Math.ceil(turnMsLeft(clock, now) / 1000);
      setSecondsLeft((prev) => (prev === next ? prev : next));
      if (clock.deadlineMs !== null && now < clock.deadlineMs) raf = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(raf);
  }, [state.turnClock, state.turn, turnStatus]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (selectedId) {
        onClearSelection();
        return;
      }
      // Open dialogs swallow Escape themselves; other tabs close with their own handlers.
      if (tab === "fleet" && !quitOpen && !pauseOpen && !settingsOpen && !savesOpen && !surrenderOpen && !endTurnConfirmOpen) {
        setPauseOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClearSelection, selectedId, tab, quitOpen, pauseOpen, settingsOpen, savesOpen, surrenderOpen, endTurnConfirmOpen]);

  useEffect(() => {
    if (election?.status !== "petition") setCallDismissed(false);
  }, [election?.status]);

  // A ballot that closes at its deadline is announced once; a new petition or ballot clears the notice.
  useEffect(() => {
    const outcome = closedBallot(previousElection.current, election, ServerClock.instance.nowMs());
    previousElection.current = election;
    if (outcome) setBallotOutcome(outcome);
    else if (election && election.status !== "idle") setBallotOutcome(null);
  }, [election]);

  const connectionAlert =
    status === "disconnected" || localConnection?.status === "disconnected"
      ? { tone: "bad" as const, title: "Connection lost", detail: "Reconnecting to campaign" }
      : localConnection?.status === "losing"
        ? {
            tone: "bad" as const,
            title: "Losing connection",
            detail:
              localConnection.rttMs !== null
                ? `${localConnection.rttMs} ms · Packet timeout`
                : "Packet timeout",
          }
        : status === "connecting"
          ? { tone: "warn" as const, title: "Connecting", detail: "Syncing campaign" }
          : localConnection?.status === "degraded"
            ? {
                tone: "warn" as const,
                title: "Poor connection",
                detail:
                  localConnection.rttMs !== null
                    ? `${localConnection.rttMs} ms · High latency`
                    : "Unstable link",
              }
            : null;

  const showElectionNotice =
    !singleplayer &&
    (tab !== "command" || commandSubtab === "handoff") &&
    !callDismissed &&
    election?.status === "petition";

  const resultNotice =
    !singleplayer && ballotOutcome ? (
      <ElectionResultNotice outcome={ballotOutcome} onDismiss={() => setBallotOutcome(null)} />
    ) : null;

  const hudStyle = viewerSide
    ? ({
        "--viewer-side": factionPalette(
          viewerSide,
          state.factions[viewerSide].id,
          state.factions[viewerSide === "a" ? "b" : "a"].id,
        ).labelHex,
      } as CSSProperties)
    : undefined;

  // The previous battle's result card (if pending) takes priority: a chained second battle's live
  // banner waits until the player has seen the first one's outcome.
  const pendingResult =
    !state.winner &&
    state.battle.lastResult != null &&
    state.battle.historyCount > ackedResultCount &&
    !motionBusy &&
    mapOnScreen
      ? state.battle.lastResult
      : null;

  const inLiveBattle =
    pendingResult == null &&
    (state.battle.kind === "starting" ||
      state.battle.kind === "ready" ||
      state.battle.kind === "failed");

  useEffect(() => {
    if (!inLiveBattle) setSurrenderOpen(false);
  }, [inLiveBattle]);

  // Map music: battle bed while a Kyber battle is starting or live, otherwise faction ambient.
  const musicFactions = viewerSide
    ? state.factions[viewerSide].id
    : `${state.factions.a.id}+${state.factions.b.id}`;
  const battleMusic = inLiveBattle && state.battle.kind !== "failed";
  const finalBattle = state.battle.finalBattle;
  useEffect(() => {
    const factions = musicFactions.split("+");
    setGalaxyMusicBed(
      battleMusic ? { kind: "battle", factions, final: finalBattle } : { kind: "ambient", factions },
    );
  }, [musicFactions, battleMusic, finalBattle]);

  useEffect(() => {
    if (!canCommandFleet) setEndTurnConfirmOpen(false);
  }, [canCommandFleet]);

  // A campaign-ending battle still queues a result gate; the per-battle card is suppressed below in
  // favor of the campaign banner, so nothing else would ever release it.
  useEffect(() => {
    if (state.winner) MotionGate.instance.releaseResultGate();
  }, [state.winner]);
  // The queue waits on a result card for as long as it takes, so a gate whose card is already dismissed releases here.
  useEffect(() => {
    const releaseDismissed = () => {
      const gate = MotionGate.instance.pendingResultGate();
      if (gate && gate.historyCount <= ackedResultCount) MotionGate.instance.releaseResultGate();
    };
    releaseDismissed();
    return MotionGate.instance.subscribe(releaseDismissed);
  }, [ackedResultCount]);

  return (
    <div className="gx-hud" style={hudStyle} aria-hidden={false}>
      {state.winner && !campaignBannerDismissed && viewerSide && mapOnScreen ? (
        <OutcomeBanner
          tone={state.winner === viewerSide ? "victory" : "defeat"}
          title={state.winner === viewerSide ? "Campaign victory" : "Campaign defeat"}
          factionName={factionLabel(state, viewerSide)}
          onDismiss={() => setCampaignBannerDismissed(true)}
        />
      ) : null}
      {!state.winner && state.lastInaction !== null && state.lastInaction !== ackedInaction && mapOnScreen ? (
        <OutcomeBanner
          key={state.lastInaction}
          tone="inaction"
          factionName="Nobody made a move"
          onDismiss={() => setAckedInaction(state.lastInaction)}
        />
      ) : null}
      {state.winner && (campaignBannerDismissed || !viewerSide) && summaryOpen && !quitOpen ? (
        <CampaignSummaryDialog
          state={state}
          onViewGalaxy={() => setSummaryOpen(false)}
          onExit={() => setQuitFrom("map")}
        />
      ) : null}
      {state.winner && (campaignBannerDismissed || !viewerSide) && !summaryOpen ? (
        <div className="gx-over gx-hit gx-over--end" role="status">
          <b>{factionLabel(state, state.winner)} wins the campaign</b>
          <button type="button" className="gx-over-btn" onClick={() => setSummaryOpen(true)}>
            Summary
          </button>
          <button type="button" className="gx-over-btn" onClick={() => setQuitFrom("map")}>
            Exit
          </button>
        </div>
      ) : null}
      {pauseOpen ? (
        <PauseDialog
          onSettings={() => {
            setPauseOpen(false);
            setSettingsOpen(true);
          }}
          {...(isHost
            ? {
                onSave: () => {
                  setPauseOpen(false);
                  setSavesOpen("save");
                },
              }
            : {})}
          {...(isHost && singleplayer
            ? {
                onLoad: () => {
                  setPauseOpen(false);
                  setSavesOpen("load");
                },
              }
            : {})}
          onQuit={() => {
            setPauseOpen(false);
            setQuitFrom("menu");
          }}
          onCancel={() => setPauseOpen(false)}
        />
      ) : null}
      {settingsOpen ? (
        <SettingsScreen
          overlay
          crumbs={["Campaign"]}
          onBack={() => {
            setSettingsOpen(false);
            setPauseOpen(true);
          }}
        />
      ) : null}
      {savesOpen ? (
        <SaveFilesDialog
          mode={savesOpen}
          campaignName={campaign.settings.campaignName}
          turn={state.turn}
          onClose={() => {
            setSavesOpen(null);
            setPauseOpen(true);
          }}
          onLoaded={() => setSavesOpen(null)}
        />
      ) : null}
      {quitOpen ? (
        <ConfirmDialog
          aur="Campaign"
          {...quitCampaignCopy({
            singleplayer,
            isHost,
            ended: state.winner != null,
            displaced,
          })}
          kind="bad"
          onCancel={() => {
            setPauseOpen(quitFrom === "menu");
            setQuitFrom(null);
          }}
          onConfirm={() => {
            setQuitFrom(null);
            void leaveCampaign();
          }}
        />
      ) : null}
      {connectionAlert || buildStale ? (
        <div className={`gx-conn-stack${inLiveBattle || pendingResult ? " has-battle" : ""}`}>
          {connectionAlert ? (
            <div
              className={`gx-conn gx-conn--${connectionAlert.tone} gx-hit`}
              role="status"
            >
              <span>{connectionAlert.title}</span>
              <span className="gx-conn-detail">· {connectionAlert.detail}</span>
            </div>
          ) : null}
          {buildStale ? (
            <div className="gx-conn gx-conn--warn gx-hit" role="status">
              <span>Server code changed</span>
              <span className="gx-conn-detail">· Leave and rejoin to apply it</span>
              <button type="button" className="gx-over-btn" onClick={() => setRestartConfirmOpen(true)}>
                Restart
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {restartConfirmOpen ? (
        <ConfirmDialog
          aur="Campaign"
          title="Restart the server?"
          detail={
            displaced > 0
              ? `This leaves the campaign so the local server can restart on the fixed code. The lobby will close and ${displaced} ${displaced === 1 ? "player" : "players"} will be displaced. Resume it from the hub once it's back up.`
              : "This leaves the campaign so the local server can restart on the fixed code. Resume it from the hub once it's back up."
          }
          confirm="Restart"
          kind="bad"
          onCancel={() => setRestartConfirmOpen(false)}
          onConfirm={() => {
            setRestartConfirmOpen(false);
            void leaveCampaign();
          }}
        />
      ) : null}
      {inLiveBattle ? (
        <BattleLiveBanner
          status={state.battle}
          join={{ state: battleJoin.state, onJoin: () => void battleJoin.join() }}
          retry={serverSaysHost ? { onRetry: () => void commands.retryBattleServer() } : undefined}
          surrender={surrenderable ? { onSurrender: () => setSurrenderOpen(true) } : undefined}
          win={winnable ? { onWin: () => void commands.winBattle() } : undefined}
        />
      ) : null}
      {surrenderOpen && inLiveBattle && surrenderable ? (
        <ConfirmDialog
          aur="Surrender"
          title="Surrender this battle?"
          confirm="Surrender"
          kind="bad"
          onCancel={() => setSurrenderOpen(false)}
          onConfirm={() => {
            setSurrenderOpen(false);
            void commands.surrender();
          }}
        />
      ) : null}
      {pendingResult ? (
        <BattleResultCard
          key={state.battle.historyCount}
          result={pendingResult}
          winnerFactionId={state.factions[pendingResult.winner].id}
          loserFactionId={state.factions[pendingResult.winner === "a" ? "b" : "a"].id}
          viewerFactionName={viewerSide ? factionLabel(state, viewerSide) : undefined}
          onDismiss={() => {
            setAckedResultCount(state.battle.historyCount);
            MotionGate.instance.releaseResultGate();
          }}
        />
      ) : null}
      <div className="gx-hud-chrome">
      {singleplayer ? null : <CampaignChat placement="map" />}
      <div className={`gx-w gx-w--turn gx-hit${singleplayer ? " is-untimed" : ""}`}>
        {viewerSide ? (
          <div
            className={`gx-cell gx-cell--emblem gx-cmdr--${SidePresentation.instance.visualSkin(viewerSide)}`}
            title={state.factions[viewerSide].name}
          >
            <i
              style={{
                background: factionPalette(
                  viewerSide,
                  state.factions[viewerSide].id,
                  state.factions[viewerSide === "a" ? "b" : "a"].id,
                ).hex,
              }}
              aria-hidden="true"
            >
              <FactionEmblem factionId={state.factions[viewerSide].id} size={24} />
            </i>
          </div>
        ) : null}
        <div className="gx-cell">
          <small>Turn</small>
          <b>{state.turn}</b>
        </div>
        {singleplayer ? null : (
          <>
            <div className="gx-cell">
              <small>Time</small>
              {turnStatus ? (
                <b className="gx-timer-status">
                  <span className="gx-cmdr-mark gx-cmdr-mark--deciding" aria-hidden="true" />
                  {turnStatus}
                </b>
              ) : (
                <b className="gx-timer-v">{formatTimer(secondsLeft)}</b>
              )}
            </div>
            <div className="gx-turn-bar" ref={turnBarRef} />
          </>
        )}
      </div>

      {tab === "fleet" && !singleplayer ? (
        <GalaxyScoreboard
          commanders={state.commanders}
          factions={state.factions}
          viewerSide={state.viewerSide}
        />
      ) : null}

      <div className="gx-w gx-w--tabs gx-hit">
        <button
          type="button"
          className={`gx-tab${tab === "fleet" ? " is-on" : ""}`}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            setTab("fleet");
          }}
        >
          <span className="gx-tab-in">
            <RouteIcon size={20} />
            Galaxy
          </span>
        </button>
        {shopEnabled ? (
          <button
            type="button"
            className={`gx-tab${tab === "shop" ? " is-on" : ""}`}
            onMouseEnter={shop && !locked ? playHoverSound : undefined}
            onClick={() => {
              playClickSound("soft");
              setTab("shop");
            }}
            disabled={!shop || locked}
          >
            <span className="gx-tab-in">
              <UsersIcon />
              Shop
            </span>
          </button>
        ) : null}
        {!singleplayer ? (
          <button
            type="button"
            className={`gx-tab${tab === "command" ? " is-on" : ""}`}
            onMouseEnter={election && !commandLocked ? playHoverSound : undefined}
            onClick={() => {
              playClickSound("soft");
              setTab("command");
            }}
            disabled={!election || commandLocked}
          >
            <span className="gx-tab-in">
              <CommandIcon />
              Command
            </span>
          </button>
        ) : null}
        <button
          type="button"
          className={`gx-tab${tab === "campaign" ? " is-on" : ""}`}
          onMouseEnter={locked ? undefined : playHoverSound}
          onClick={() => {
            playClickSound("soft");
            setTab("campaign");
          }}
          disabled={locked}
        >
          <span className="gx-tab-in">
            <FlagIcon size={20} />
            Campaign
          </span>
        </button>
      </div>

      <CreditsWidget
        credits={state.treasury.credits}
        changes={state.ledgerChanges}
        label={singleplayer ? "Credits" : "Team credits"}
      />

      {tab === "shop" && shop ? (
        <ShopPanel
          shop={shop}
          galaxy={{
            phase: state.phase,
            isCommander: state.isCommander,
            treasury: state.treasury,
            singleplayer,
          }}
          onBack={() => setTab("fleet")}
          noticeColumn={noticesUp}
          pendingAction={pendingShopAction}
          onPendingActionChange={setPendingShopAction}
        />
      ) : null}
      <div ref={leftStackRef} className="gx-left-stack">
        <NoticeSlot>
          {state.waitingFor.length > 0 ? (
            <WaitingForPlayersNotice names={state.waitingFor.map((side) => state.factions[side].name)} />
          ) : null}
        </NoticeSlot>
        <NoticeSlot>
          {showElectionNotice && election ? (
            <ElectionCallNotice
              standing={election.standingCount}
              needed={election.standingNeed}
              disabled={campaign.isCommander}
              onStand={() => {
                void commands.stand();
                setCommandSubtab("elections");
                if (!commandLocked) setTab("command");
              }}
              onDismiss={() => setCallDismissed(true)}
            />
          ) : null}
        </NoticeSlot>
        <NoticeSlot>{resultNotice}</NoticeSlot>
        <NoticeSlot>
          {!showElectionNotice &&
          state.commanderSuccession &&
          successionSeen &&
          successionDismissedKey !== state.commanderSuccession.key ? (
            <CommanderSuccessionNotice
              succession={state.commanderSuccession}
              onDismiss={() =>
                setSuccessionDismissedKey(state.commanderSuccession!.key)
              }
            />
          ) : null}
        </NoticeSlot>
        {!singleplayer ? (
          <ShopNotifications
            turn={state.turn}
            phase={state.phase}
            isCommander={state.isCommander}
            shop={shop}
          />
        ) : null}
        {!singleplayer && viewerShips && onGoToShip ? (
          <CommanderOrderNotices
            phase={state.phase}
            isCommander={state.isCommander}
            ships={viewerShips}
            nameOf={(id) => planetById(state, id)?.name ?? id}
            onGoTo={onGoToShip}
          />
        ) : null}
      </div>
      {!singleplayer && tab === "command" && election ? (
        <CommandPanel
          subtab={commandSubtab}
          onSubtab={setCommandSubtab}
          electionsLocked={battleLive}
          campaignOver={state.winner != null}
          election={election}
          canCallElection={campaign.canCallElection}
          isCommander={campaign.isCommander}
          turnSecondsLeft={secondsLeft}
          turn={state.turn}
          onBack={() => setTab("fleet")}
        />
      ) : null}
      {tab === "campaign" ? (
        <CampaignPanel
          campaign={campaign}
          onBack={() => setTab("fleet")}
        />
      ) : null}

      {tabHeld ? (
        <MatchScoreboard
          roster={campaign.roster}
          factionNames={{ a: state.factions.a.name, b: state.factions.b.name }}
          factionIds={{ a: state.factions.a.id, b: state.factions.b.id }}
          galaxyName={campaign.settings.galaxyName}
          campaignName={campaign.settings.campaignName}
        />
      ) : null}

      {selected && tab === "fleet" ? (
        <PlanetPanel planet={selected} state={state} />
      ) : null}

      {canCommandFleet && tab === "fleet" ? (
        <button
          type="button"
          className="gx-btn gx-btn--confirm gx-hit"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("hard");
            if (hasOrderedFleetMove) void commands.confirmTurn();
            else setEndTurnConfirmOpen(true);
          }}
        >
          <span>End turn</span>
          {!singleplayer && viewerFleet.holdVotes.voters > 0 ? (
            <em
              className="gx-btn-votes"
              aria-label={`${viewerFleet.holdVotes.voted} of ${viewerFleet.holdVotes.voters} teammates voted not to move`}
            >
              Don't move {viewerFleet.holdVotes.voted}/{viewerFleet.holdVotes.voters}
            </em>
          ) : null}
        </button>
      ) : null}
      {canReopenTurn && tab === "fleet" ? (
        <button
          type="button"
          className="gx-btn gx-btn--confirm gx-hit"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            void commands.reopenTurn();
          }}
        >
          <span>Resume turn</span>
        </button>
      ) : null}
      {canVoteHold && tab === "fleet" ? (
        <button
          type="button"
          className={`gx-btn gx-btn--confirm gx-btn--vote gx-hit${viewerFleet.holdVotes.myVote ? " is-voted" : ""}`}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            void commands.holdVote();
          }}
        >
          <span>{viewerFleet.holdVotes.myVote ? "Voted: don't move" : "Vote: don't move"}</span>
          {viewerFleet.holdVotes.voters > 0 ? (
            <em
              className="gx-btn-votes"
              aria-label={`${viewerFleet.holdVotes.voted} of ${viewerFleet.holdVotes.voters} teammates voted not to move`}
            >
              <UsersIcon />
              {viewerFleet.holdVotes.voted}/{viewerFleet.holdVotes.voters}
            </em>
          ) : null}
        </button>
      ) : null}
      {endTurnConfirmOpen && canCommandFleet ? (
        <ConfirmDialog
          // With no fleet to move (its ship is waiting to respawn) the question cannot be about moving one.
          aur={viewerFleet?.ships.length === 0 ? "End turn" : "Don't move"}
          title={viewerFleet?.ships.length === 0 ? "Are you sure?" : "End the turn without moving any fleet?"}
          confirm="End turn"
          onCancel={() => setEndTurnConfirmOpen(false)}
          onConfirm={() => {
            setEndTurnConfirmOpen(false);
            void commands.confirmTurn();
          }}
        />
      ) : null}
      </div>
    </div>
  );
}

type PlanetPanelProps = {
  planet: Planet;
  state: GalaxyViewState;
};

// Centered-right detail card for the selected planet.
function PlanetPanel({ planet, state }: PlanetPanelProps) {
  const owner = planet.owner;
  const hasHero = Boolean(planet.hero);
  const showStatus = owner === null;
  const yard = planetShipYard(state, planet);

  return (
    <aside className={`gx-rp gx-hit${yard ? " gx-rp--yard" : ""}`} aria-label={`${planet.name} details`}>
      {/* Keyed so the art eases in again for each world picked. */}
      <div className="gx-rp-hero" aria-hidden="true" key={planet.id}>
        {planet.look ? <img className="gx-rp-art" src={PLANET_CARD_ART[planet.look]} alt="" /> : null}
        <i className="gx-rp-sc" />
        <PlanetSky planetId={planet.id} hasGlobe={Boolean(planet.look)} />
      </div>
      <div className="gx-rp-bd">
        <div className="gx-aur">{planet.name}</div>
        <h2>{planet.name}</h2>
        <div className="gx-own">
          {owner ? (
            <>
              <FactionHex state={state} side={owner} size={12} />
              {factionLabel(state, owner)}
            </>
          ) : (
            <>
              <span className="gx-own-hex gx-own-hex--neutral" />
              {planet.capturable ? "Neutral" : "Waypoint"}
            </>
          )}
        </div>
        <p>{planet.blurb}</p>
        <div className="gx-kvs">
          {planet.capturable && !owner ? (
            <div className={`gx-kv${showStatus ? "" : " gx-kv--last"}`}>
              <span>Capture reward</span>
              <CreditText text={formatCredits(planet.conquerReward)} />
            </div>
          ) : planet.capturable && owner !== state.viewerSide ? (
            <div className={`gx-kv${showStatus ? "" : " gx-kv--last"}`}>
              <span>Capture / loss</span>
              <CreditText text={`${formatCredits(planet.attackWinReward)} / ${formatCredits(planet.attackLossReward)}`} />
            </div>
          ) : null}
          {showStatus ? (
            <div className="gx-kv gx-kv--last">
              <span>Status</span>
              {planet.capturable ? "Capturable" : "Waypoint"}
            </div>
          ) : null}
        </div>
        {planet.capturable && planet.bonuses.length > 0 ? (
          <>
            <div className="gx-lbl">Bonuses</div>
            <div className="gx-kvs">
              {planet.bonuses.map((bonus, index) => {
                const markSide = bonusMarkSide(bonus, state.factions);
                return (
                  <div className="gx-kv gx-kv--last" key={`${bonus.type}-${index}`}>
                    <span>
                      {planetBonusLabel(bonus, state.factions)}
                      {markSide ? <FactionHex state={state} side={markSide} size={10} /> : null}
                    </span>
                    {bonusValue(bonus)}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        {hasHero ? (
          <>
            <div className="gx-lbl">Planet effect</div>
            <div className="gx-slots">
              <div className="gx-slot">
                <StarIcon size={22} />
              </div>
              <div className="gx-slot gx-slot--empty">
                <UserRoundIcon size={22} />
                <span className="gx-slot-lk">
                  <LockIcon size={10} />
                </span>
              </div>
              <small className="gx-slots-note">{planet.hero} · locked</small>
            </div>
            <div className="gx-note">
              <b>Hero planet.</b> Holding it unlocks {planet.hero} in the shop.
            </div>
          </>
        ) : null}
        {yard ? <ShipYardSection yard={yard} /> : null}
      </div>
    </aside>
  );
}
