// Host and joiner lobby wired to the live view, side pick, and campaign start.
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import rebelLogo from "../assets/faction-rebel.svg";
import empireLogo from "../assets/faction-empire.svg";
import { useIsHost, useJoinCode, usePlay } from "../app/AppSession.js";
import { PLAY_LABELS, type Play } from "@shared/game/play.js";
import { LocalLobbyDraft, useLobbyDraft } from "../app/LocalLobbyDraft.js";
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { getPlayerDisplayName } from "../campaigns.js";
import { CampaignChat } from "../chat/CampaignChat.js";
import { emblemUrl } from "../galaxy/FactionEmblem.js";
import { UserRoundIcon, UsersIcon } from "../ui/icons";
import { isTextField } from "../ui/inputGuards.js";
import { useCardTransit } from "../ui/CardBurst";
import { Result } from "true-myth/result";
import { ConfirmDialog, NoticeDialog, StartWithoutDialog } from "../ui/BfDialog";
import { CopyJoinCodeButton } from "../ui/CopyJoinCodeButton";
import { MatchStartBar } from "../ui/MatchStartBar";
import { StarButton } from "../ui/StarButton";
import { playClickSound, playHoverSound } from "../ui/sounds";
import type { Side } from "../net/wire/primitives.js";
import { CommandErrorText } from "../net/CommandErrorText.js";
import type { CommandError, CommandTask } from "../net/PendingCommands.js";
import type { CampaignView } from "../net/wire/view.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import { devJoinLobbyModSyncFixture } from "../mods/lobby/devModSyncFixture.js";
import type { ServerModEntry, SyncState } from "../mods/types.js";
import { LobbyViewMapper } from "./model/LobbyViewMapper.js";
import { SettingsViewMapper } from "./model/SettingsViewMapper.js";
import { SidePresentation } from "./model/SidePresentation.js";
import { PlayerCountRow } from "./PlayerCountRow";
import { RosterOverlay } from "./RosterOverlay";
import { devRosterFixture } from "./model/devRosterFixture.js";
import "../ui/menuMotion.css";
import "./LobbyScreen.css";

export type LobbyRole = "host" | "joiner";

export type LobbyModSyncConfig = {
  serverMods: readonly ServerModEntry[];
  syncStates: readonly SyncState[];
  /** Host: opens the read-only list of the campaign's mods. */
  onViewMods?: () => void;
  /** Joiners: opens the Sync mods dialog. */
  onSyncMods?: () => void;
  /** Joiners: opens the dialog that picks which collection adds client mods. */
  onPickCollection?: () => void;
};

type LobbyScreenProps = {
  role: LobbyRole;
  campaignName: string;
  gameId: string;
  play?: Play;
  crumbs?: readonly string[];
  onLeave: () => void;
  onEditSettings?: () => void;
  onLaunch: (skipGame: boolean) => Promise<Result<void, string>>;
  /** True while the host countdown is running so the map can compile offscreen. */
  onWarmScene?: (warm: boolean) => void;
  startWithRoster?: boolean;
  modSync?: LobbyModSyncConfig;
  /** Joiner left in the lobby after the start: enters the running campaign once mods are synced. */
  onJoinMatch?: () => void;
  /** A dialog from the container (Sync mods, collection) covers the lobby, so only the backdrop shows. */
  covered?: boolean;
  /** True while the app wipes from the lobby to the map; the lobby can no longer be left. */
  entering?: boolean;
  /** True while the hidden map loads and bakes its planets, and through the wipe to black; shows the loading bar. */
  loadingMap?: boolean;
};

const SIDES: Side[] = ["a", "b"];
const SIDE_LOGO = { a: rebelLogo, b: empireLogo } as const;
const MATCH_START_SECONDS = 1;

// Shared lobby for a new host session or a joiner who pasted a game ID.
export function LobbyScreen({
  role,
  campaignName,
  gameId,
  play: playProp,
  crumbs: crumbsProp,
  onLeave,
  onEditSettings,
  onLaunch,
  onWarmScene,
  startWithRoster = false,
  modSync,
  onJoinMatch,
  covered = false,
  entering = false,
  loadingMap = false,
}: LobbyScreenProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { backThen } = useCardTransit();
  const view = useCampaignView();
  const { playerID, isHost: seatIsHost, localPlayer } = useConquestStatus();
  const session = useConquestSession();
  const isHostRole = useIsHost() || role === "host";
  const sessionPlay = usePlay();
  const devSpLobby =
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).get("screen") === "sp-lobby";
  const play: Play = playProp ?? (devSpLobby ? "singleplayer" : sessionPlay);
  const isSingleplayer = play === "singleplayer";
  const isCoop = play === "coop";
  const draft = useLobbyDraft();
  const joinCodeFromApp = useJoinCode();

  const devModFixture = useMemo(() => {
    if (modSync || !import.meta.env.DEV) return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("screen") !== "join-lobby" || !params.has("mock")) return null;
    return devJoinLobbyModSyncFixture();
  }, [modSync]);

  const modSyncResolved: LobbyModSyncConfig | undefined = modSync ?? devModFixture ?? undefined;

  const [roster, setRoster] = useState(startWithRoster);
  const [holdRoster, setHoldRoster] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [startWithoutOpen, setStartWithoutOpen] = useState(false);
  const [launchSec, setLaunchSec] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  // From the countdown until the map takes over, the lobby cannot be left (the countdown bar has Cancel).
  const starting = launchSec !== null || launching || entering;
  // A leave prompt opened just before the start must not linger over it.
  useEffect(() => {
    if (starting) setLeaveOpen(false);
  }, [starting]);
  const hideLobbyChrome = leaveOpen || roster || launchError !== null || startWithoutOpen || covered;
  // A dialog that handles Escape itself is up.
  const promptOpen = leaveOpen || launchError !== null || startWithoutOpen || covered;

  const inLobbyPhase = !view || view.phase === "lobby";
  const battleCheats = view ? view.settings.battleCheats : draft.battleCheats;
  const mapper = LobbyViewMapper.instance;

  const modSyncView = useMemo(() => {
    if (!modSyncResolved) return null;
    return mapper.modSyncView(modSyncResolved.serverMods, modSyncResolved.syncStates);
  }, [modSyncResolved, mapper]);
  const galaxies = LocalLobbyDraft.instance.galaxyOptions();
  // A campaign loaded from its save opens here; the host resumes it instead of starting it.
  const campaignStarted = view !== undefined && !inLobbyPhase;
  // A joiner still here after the start waits for mods, then joins the running campaign.
  const campaignRunning = campaignStarted && !isHostRole;
  const modsReady = !modSyncView || modSyncView.installed === modSyncView.total;
  // Only joiners sync mods; the host picked them, so the host sees no sync widgets.
  // A server without mods shows no mods panel or count at all.
  const hasServerMods = (modSyncView?.total ?? 0) > 0;
  const showModSync = !isSingleplayer && !isHostRole && !seatIsHost && hasServerMods && modSyncResolved !== undefined;
  // The host, singleplayer included, sees the mods panel with the mod count and View mods (the mods are fixed once the server runs).
  const hostModsPanel = !showModSync && hasServerMods && modSyncResolved !== undefined;
  const showModsPanel = showModSync || hostModsPanel;
  const unsynced = useMemo(
    () => (view && !isSingleplayer ? mapper.unsyncedPlayers(view, playerID) : []),
    [view, isSingleplayer, mapper, playerID],
  );

  const players = useMemo(() => {
    if (!view) return import.meta.env.DEV && new URLSearchParams(window.location.search).get("screen") === "roster" ? devRosterFixture() : [];
    return mapper.roster(view, playerID);
  }, [view, playerID, mapper]);

  const facts = useMemo(() => {
    if (view) {
      return mapper.campaignFacts(view, galaxies, playerID);
    }
    const galaxy = galaxies.find((g) => g.id === draft.galaxyId);
    return {
      campaignName: draft.name || campaignName,
      matchupLabel: ShippedCatalog.instance.formatMatchupLabel(
        draft.factions.a,
        draft.factions.b,
      ),
      galaxyLabel: galaxy
        ? SettingsViewMapper.instance.galaxyPickerLabel(galaxy.name, galaxy.planetCount)
        : "—",
      hostName: isHostRole ? "You" : "—",
      maxPlayers: draft.maxPlayers,
      playerCount: 0,
    };
  }, [view, galaxies, playerID, draft, campaignName, isHostRole, mapper]);

  const joinCode = joinCodeFromApp.trim() || gameId.trim() || "—";
  const campaign = JoinCodes.instance.identity(joinCode);
  const mySide = localPlayer?.side ?? null;
  // Co-op: the side the AI plays, which nobody can join. The host moves the humans' team before the start.
  const aiSide: Side | null = isCoop ? ((view?.coopSide ?? "a") === "a" ? "b" : "a") : null;
  const canMoveTeam = isCoop && isHostRole && (view === undefined || (seatIsHost && inLobbyPhase));
  // Co-op counts seats on the one human team, half of max players.
  const shownMax = isCoop ? Math.floor(facts.maxPlayers / 2) : facts.maxPlayers;
  // Before the start any player switches; after it only a late joiner who still has no side picks. An observer the
  // host moved off the sides never picks.
  const observing = localPlayer?.role === "observer";
  const canPickSide = !observing && (inLobbyPhase || (campaignRunning && mySide === null));
  const displayName = localPlayer?.name ?? getPlayerDisplayName();
  const crumbs = crumbsProp ?? (
    isSingleplayer
      ? ["Play", "Singleplayer", "New"]
      : isHostRole
        ? ["Play", "Multiplayer", PLAY_LABELS[play], "New"]
        : ["Join"]
  );
  const factionIds = view ? { a: view.factions.a.id, b: view.factions.b.id } : draft.factions;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Tab" && !isTextField(event.target)) {
        event.preventDefault();
        setHoldRoster(true);
        setRoster(true);
      }
      if (event.key === "Escape" && roster) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setRoster(false);
        setHoldRoster(false);
      }
      // Starting: Escape must not reach the app's back handler, which would leave the lobby.
      if (event.key === "Escape" && starting) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      // Nothing else open: Escape asks before leaving instead of reaching the app's back handler. Escape in a
      // text field (the chat box) belongs to that field.
      if (event.key === "Escape" && !starting && !roster && !promptOpen && !isTextField(event.target)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setLeaveOpen(true);
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.key === "Tab") {
        event.preventDefault();
        setHoldRoster(false);
        if (!startWithRoster) setRoster(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [roster, startWithRoster, starting, promptOpen]);

  useEffect(() => {
    if (launchSec === null) return;
    const id = window.setInterval(() => {
      setLaunchSec((sec) => (sec === null ? null : Math.max(0, sec - 1)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [launchSec !== null]);

  useEffect(() => {
    if (launchSec !== 0) return;
    setLaunchSec(null);
    setLaunching(true);
    void finishLaunch().then((result) => {
      setLaunching(false);
      if (result.isErr) setLaunchError(result.error);
    });
  }, [launchSec]);

  // Host pressed Start: ask first when players are still syncing mods (a running campaign does not wait for them).
  function requestStart() {
    if (unsynced.length > 0 && !campaignStarted) {
      setStartWithoutOpen(true);
      return;
    }
    beginLaunchCountdown();
  }

  // Host confirmed start — show the top countdown and start compiling the map.
  function beginLaunchCountdown() {
    onWarmScene?.(true);
    setLaunchSec(MATCH_START_SECONDS);
  }

  // Host backed out of the countdown.
  function cancelLaunchCountdown() {
    onWarmScene?.(false);
    setLaunchSec(null);
  }

  // Starts the campaign (or lets a loaded one run again), then opens the map.
  async function finishLaunch(): Promise<Result<void, string>> {
    try {
      const current = session?.getSnapshot().view;
      if (session && current && seatIsHost) {
        const sent = current.phase === "lobby" ? await session.commands.start() : await continueLoaded(session, current);
        if (sent.isErr) {
          onWarmScene?.(false);
          return Result.err(CommandErrorText.instance.of(sent.error));
        }
      } else if (current?.phase === "lobby") {
        onWarmScene?.(false);
        return Result.err("Only the host can start the campaign.");
      }
      return await onLaunch(true);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Launch failed";
      return Result.err(message);
    }
  }

  // True when the side already holds half of max players.
  function sideFull(side: Side): boolean {
    return view ? mapper.sideFull(view, side) : false;
  }

  // Corner tag of a side card; null when the player cannot pick sides.
  function sideTag(side: Side): string | null {
    if (side === aiSide) return canMoveTeam ? "Switch team" : null;
    if (mySide === side) return "Your team";
    if (!canPickSide) return null;
    if (sideFull(side)) return "Full";
    return mySide === null ? "Pick team" : "Switch team";
  }

  // Switches sides before the start; after it, a late joiner without a side picks one once.
  function pickSide(side: Side) {
    if (side === aiSide) {
      if (session && canMoveTeam) void session.commands.setCoopSide(side);
      return;
    }
    if (!session || !canPickSide || mySide === side || sideFull(side)) return;
    void session.commands.switchSide(side);
  }

  // Admin removes a player from the roster.
  function kick(id: string) {
    return refusalOf(session?.commands.kick(id));
  }

  // Admin removes a player and bars their Kyber account from this campaign.
  function ban(id: string) {
    return refusalOf(session?.commands.ban(id));
  }

  // Admin assigns a player to a side, or makes them an observer.
  function setSide(playerId: string, side: Side | null) {
    return refusalOf(session?.commands.assignSide(playerId, side));
  }

  // Host toggles the dev battle cheats (Win and Surrender on every live battle).
  function toggleBattleCheats() {
    if (!isHostRole) return;
    const next = !battleCheats;
    LocalLobbyDraft.instance.patch({ battleCheats: next });
    if (session && inLobbyPhase && seatIsHost) {
      void session.commands.editSettings({ battleCheats: next });
    }
  }

  const factionNames = view
    ? { a: mapper.factionName(view, "a"), b: mapper.factionName(view, "b") }
    : {
        a: ShippedCatalog.instance.factionName(draft.factions.a),
        b: ShippedCatalog.instance.factionName(draft.factions.b),
      };

  return (
    <div className={`lb-frame${hideLobbyChrome ? " lb-frame--bg-only" : ""}`} ref={rootRef} data-card-root="">
      {launchSec !== null && (
        <MatchStartBar
          secondsLeft={launchSec}
          message={isHostRole ? (campaignStarted ? "Resuming campaign…" : "Starting campaign…") : "Campaign starting…"}
          showCancel={isHostRole}
          onCancel={cancelLaunchCountdown}
        />
      )}
      {launching && !loadingMap && (
        <MatchStartBar secondsLeft={null} message="Opening the map…" />
      )}
      {loadingMap && launchSec === null && <MatchStartBar secondsLeft={null} message="Loading planets…" />}

      <div className="menu-chrome">
        <div className="lb-prof menu-enter-fade" style={{ animationDelay: "0ms" }}>
          <span className="lb-av" aria-hidden="true">
            <UserRoundIcon size={20} />
          </span>
          <span className="lb-nm">{displayName}</span>
          <div className="lb-state">
            {isSingleplayer
              ? `Singleplayer · ${facts.campaignName}`
              : isHostRole
                ? `Hosting ${facts.campaignName} · you are the host`
                : campaignRunning
                  ? mySide === null
                    ? "Campaign started · pick a team"
                    : modsReady
                      ? "Campaign started"
                      : "Campaign started · syncing mods"
                  : `Waiting for the host to start`}
          </div>
        </div>

        <div className="lb-crumb menu-enter-fade" style={{ animationDelay: "40ms" }}>
          Galactic Conquest
          {crumbs.map((part) => (
            <Fragment key={part}>
              <i>/</i>
              {part}
            </Fragment>
          ))}
          <i>/</i>
          <b>Lobby</b>
        </div>

        {isSingleplayer ? null : (
          <div className="lb-stat menu-enter-fade" style={{ animationDelay: "40ms" }}>
            <span>
              <UsersIcon />
              Players <b>{view ? players.length : facts.playerCount}</b>{" "}
              <em>/ {shownMax}</em>
            </span>
            {showModSync && modSyncView ? (
              <span>
                Mods synced <b>{modSyncView.installed}</b> <em>/ {modSyncView.total}</em>
              </span>
            ) : null}
          </div>
        )}

        {SIDES.map((side, index) => (
          <TeamCard
            key={side}
            side={side}
            factionId={factionIds[side]}
            factionName={factionNames[side]}
            selected={mySide === side}
            tag={sideTag(side)}
            locked={side === aiSide ? !canMoveTeam : mySide !== side && (!canPickSide || sideFull(side))}
            count={view ? mapper.sideCount(view, side) : null}
            ai={side === aiSide}
            showPlayerCount={!isSingleplayer}
            fadeDelayMs={index * 100}
            onPick={() => pickSide(side)}
          />
        ))}

        {!isSingleplayer ? (
          <div className="lb-pn lb-pn--code menu-enter-fade" style={{ animationDelay: "180ms" }} aria-label="Session code">
            <div className="lb-pn-lbl">Session code</div>
            <CopyJoinCodeButton joinCode={joinCode === "—" ? null : joinCode} className="lb-act-btn lb-copy-code" />
          </div>
        ) : null}

        {showModsPanel && modSyncView && modSyncResolved ? (
          <div
            className={`lb-pn lb-pn--mods${isSingleplayer ? " is-sp" : ""} menu-enter-fade`}
            style={{ animationDelay: "300ms" }}
            aria-label={isSingleplayer ? "Mods" : "Server mods"}
          >
            <div className="lb-pn-lbl lb-pn-lbl--bright">{isSingleplayer ? "Mods" : "Server mods"}</div>
            <div className="lb-pn-meta">
              {showModSync ? (
                <span>
                  <b>{modSyncView.installed}</b> <em className="is-muted">/</em> <b>{modSyncView.total}</b> synced
                </span>
              ) : (
                <span>
                  <b>{modSyncView.total}</b> {modSyncView.total === 1 ? "mod" : "mods"}
                </span>
              )}
              <span className="lb-pn-acts">
                {modSyncResolved.onViewMods ? <LobbyActButton label="View mods" onPick={modSyncResolved.onViewMods} /> : null}
                {modSyncResolved.onPickCollection ? (
                  <LobbyActButton label="Collection" onPick={modSyncResolved.onPickCollection} />
                ) : null}
                {modSyncResolved.onSyncMods ? (
                  <LobbyActButton label="Sync mods" onPick={modSyncResolved.onSyncMods} />
                ) : null}
              </span>
            </div>
          </div>
        ) : null}

        <div
          className={`lb-pn lb-pn--campaign${isSingleplayer ? " is-sp" : ""} menu-enter-fade`}
          style={{ animationDelay: "240ms" }}
          aria-label="Campaign details"
        >
          <div className="lb-pn-row lb-pn-row--head">
            <div className="lb-pn-h">{facts.campaignName}</div>
            {isHostRole && (
              <button
                type="button"
                className="lb-act-btn"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  onEditSettings?.();
                }}
              >
                Settings
              </button>
            )}
            {!isHostRole && !isSingleplayer && campaign ? (
              <StarButton
                className="lb-act-btn lb-star"
                labelled
                star={{
                  ...campaign,
                  name: facts.campaignName,
                  play: isCoop ? "coop" : "pvp",
                  factionA: factionNames.a,
                  factionB: factionNames.b,
                }}
              />
            ) : null}
          </div>
          <div className="lb-pn-kv">
            <span>Matchup</span>
            <b>{facts.matchupLabel}</b>
          </div>
          <div className="lb-pn-kv">
            <span>Galaxy</span>
            <b>{facts.galaxyLabel}</b>
          </div>
          <div className="lb-pn-kv">
            <span>Mode</span>
            <b>{PLAY_LABELS[play]}</b>
          </div>
          {isSingleplayer ? null : (
            <div className="lb-pn-kv">
              <span>Host</span>
              <b>{facts.hostName}</b>
            </div>
          )}
        </div>

        {/* Dev builds only: the panel is compiled out of production builds. */}
        {import.meta.env.DEV && (isHostRole || battleCheats) ? (
          <div
            className={`lb-pn lb-pn--debug${isSingleplayer ? " is-sp" : ""}${showModsPanel ? " has-mods" : ""} menu-enter-fade`}
            style={{ animationDelay: isSingleplayer ? "280ms" : "340ms" }}
            aria-label="Debug options"
          >
            <div className="lb-pn-lbl">Debug</div>
            <div className="lb-pn-row lb-pn-row--dbg">
              <span className="lb-pn-dbg-name">Battle cheats</span>
              {isHostRole ? (
                <button
                  type="button"
                  className={`lb-act-btn${battleCheats ? " is-on" : ""}`}
                  aria-pressed={battleCheats}
                  disabled={!inLobbyPhase}
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    toggleBattleCheats();
                  }}
                >
                  {battleCheats ? "On" : "Off"}
                </button>
              ) : (
                <b className="lb-pn-dbg-stat">Active</b>
              )}
            </div>
          </div>
        ) : null}

        {isSingleplayer ? null : <CampaignChat placement="lobby" />}

        <div className="lb-go menu-enter-fade" style={{ animationDelay: "120ms" }}>
          <button
            type="button"
            className="lb-btn"
            disabled={starting}
            onMouseEnter={starting ? undefined : playHoverSound}
            onClick={() => {
              if (starting) return;
              if (isHostRole) {
                playClickSound("soft");
                setLeaveOpen(true);
              } else {
                backThen(onLeave);
              }
            }}
          >
            Back
          </button>
          {isHostRole && (
            <button
              type="button"
              className="lb-btn"
              disabled={launchSec !== null || launching}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                requestStart();
              }}
            >
              {campaignStarted ? "Resume campaign" : "Start campaign"}
            </button>
          )}
          {campaignRunning && onJoinMatch ? (
            <button
              type="button"
              className="lb-btn"
              disabled={!modsReady || mySide === null}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("hard");
                onJoinMatch();
              }}
            >
              Join
            </button>
          ) : null}
        </div>

        <div className="lb-hint menu-enter-fade" style={{ animationDelay: "160ms" }}>
          Hold <span className="lb-key">Tab</span> for {isSingleplayer ? "scoreboard" : "roster"}
          {isHostRole && seatIsHost && !isSingleplayer ? " · click a player to move, kick, or ban" : ""}
        </div>
      </div>

      {leaveOpen && !starting && (
        <ConfirmDialog
          aur={isSingleplayer ? "Close match" : isHostRole ? "Close lobby" : "Leave lobby"}
          title="Are you sure?"
          detail={isSingleplayer ? "This will close the match." : isHostRole ? "This will close the lobby." : undefined}
          confirm={isSingleplayer ? "Close match" : isHostRole ? "Close lobby" : "Leave lobby"}
          kind="bad"
          onCancel={() => setLeaveOpen(false)}
          onConfirm={() => {
            setLeaveOpen(false);
            backThen(onLeave);
          }}
        />
      )}

      {startWithoutOpen && (
        <StartWithoutDialog
          players={unsynced}
          total={players.filter((p) => p.role === "player").length}
          onKick={kick}
          onStart={() => {
            setStartWithoutOpen(false);
            beginLaunchCountdown();
          }}
          onWait={() => setStartWithoutOpen(false)}
        />
      )}

      {launchError !== null && (
        <NoticeDialog
          aur="Start failed"
          title="Could not start the campaign"
          detail={launchError}
          onClose={() => setLaunchError(null)}
        />
      )}

      {roster && (
        <RosterOverlay
          campaignName={facts.campaignName}
          matchupLabel={facts.matchupLabel}
          factionNames={factionNames}
          factionIds={factionIds}
          isHost={isHostRole && seatIsHost}
          players={players}
          onKick={kick}
          onBan={ban}
          onSetSide={isHostRole && seatIsHost ? setSide : undefined}
          fullSides={{ a: sideFull("a"), b: sideFull("b") }}
          aiSide={aiSide}
          onClose={() => {
            if (!holdRoster && !startWithRoster) setRoster(false);
          }}
        />
      )}
    </div>
  );
}

// A campaign loaded from its save waits: its turn clock is paused and its battle held until the host goes on.
async function continueLoaded(session: SessionCommands, view: CampaignView): Promise<Result<void, CommandError>> {
  if (view.phase === "planning" && view.clock?.pausedRemainingMs != null) return await session.commands.resumeClock();
  if (view.phase === "battle" && view.battle.kind === "failed") return await session.commands.retryBattleServer();
  return Result.ok(undefined);
}

/** The part of a session that sends commands. */
type SessionCommands = { commands: { resumeClock: () => CommandTask; retryBattleServer: () => CommandTask } };

// The server's refusal text for a host command, or null once it went through.
async function refusalOf(task: CommandTask | undefined): Promise<string | null> {
  if (!task) return "Not connected to the campaign.";
  const result = await task;
  return result.isErr ? CommandErrorText.instance.of(result.error) : null;
}

type TeamCardProps = {
  side: Side;
  factionId: string;
  factionName: string;
  selected: boolean;
  /** Corner tag; null shows none. */
  tag: string | null;
  /** The card cannot be picked: the side is full, or the player's side is fixed. */
  locked: boolean;
  count: number | null;
  showPlayerCount?: boolean;
  /** The co-op side the AI plays. */
  ai?: boolean;
  fadeDelayMs: number;
  onPick: () => void;
};

// Side card: emblem mark, Aurebesh slot label, faction name.
function TeamCard({
  side,
  factionId,
  factionName,
  selected,
  tag,
  locked,
  count,
  showPlayerCount = true,
  ai = false,
  fadeDelayMs,
  onPick,
}: TeamCardProps) {
  const css = SidePresentation.instance.cssSuffix(side);
  const logo = emblemUrl(factionId) ?? SIDE_LOGO[side];

  return (
    <button
      type="button"
      className={`lb-cd menu-enter-fade ${selected ? "is-on" : "is-off"} lb-cd--${css}`}
      style={{ animationDelay: `${fadeDelayMs}ms` }}
      disabled={locked}
      onMouseEnter={locked ? undefined : playHoverSound}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.preventDefault();
      }}
      onClick={() => {
        playClickSound("soft");
        onPick();
      }}
    >
      <img className="lb-cd-logo" src={logo} alt="" aria-hidden="true" />
      {tag ? <span className="lb-tag">{tag}</span> : null}
      <div className="lb-cd-ct">
        <div className="lb-aur">{factionName}</div>
        <h3>{factionName}</h3>
        {ai ? (
          <div className="lb-rule pc-row">
            <span>Opponent</span>
            <span className="pc-value">AI</span>
          </div>
        ) : showPlayerCount ? <PlayerCountRow count={count} /> : null}
      </div>
    </button>
  );
}

type LobbyActButtonProps = { label: string; onPick?: () => void };

// One lobby panel action button (View mods, Collection, Sync mods).
function LobbyActButton({ label, onPick }: LobbyActButtonProps) {
  return (
    <button
      type="button"
      className="lb-act-btn"
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onPick?.();
      }}
    >
      {label}
    </button>
  );
}
