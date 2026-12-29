// Boots Kyber, then routes hub → settings / lobby / galaxy with conquest sessions.
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { appLog, describeError } from "./app/AppLog.js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { err, ok, type Result } from "true-myth/result";
import { tryOrElse } from "true-myth/task";
import {
  AppSessionProvider,
  HostFlow,
  JoinFlow,
  LocalLobbyDraft,
  MasterServerHost,
  ResumeFlow,
  SessionCatalog,
  type AppSessionMeta,
} from "./app/index.js";
import { nextUniqueCampaignName } from "./app/campaignName.js";
import { BattleJoinHost } from "./app/BattleJoin.js";
import { ListenHost } from "./app/ListenHost.js";
import { LocalSaves } from "./app/LocalSaves.js";
import { TauriKyberLauncher } from "./app/KyberLauncherPort.js";
import { AppProfile } from "./app/AppProfile.js";
import { ConquestPhaseSync, SessionDisconnectMonitor } from "./app/ConquestAppBridge.js";
import {
  getPlayerDisplayName,
  lastHostedCampaign,
  listRunningMatches,
  listSavedCampaigns,
  setPlayerDisplayName,
} from "./campaigns";
import type { CatalogEntry } from "./app/SessionCatalog.js";
import { hasGameplayFixMod, ModCatalogStore } from "./mods/catalog/ModCatalogStore.js";
import { checkIoi, ioiAbsence, SUPPORTED_IOI } from "./mods/catalog/supportedIoi.js";
import { localLaunchModList } from "./mods/localLaunchMods.js";
import { syncOwnMods } from "./mods/ownModsSync.js";
import { ModServices } from "./mods/ModServices.js";
import { PickedCollection } from "./mods/catalog/PickedCollection.js";
import { applyDefaultCollectionToDraft } from "./mods/defaultCollectionDraft.js";
import type { ConquestSession } from "./net/ConquestSession.js";
import { ConquestApi } from "./net/ConquestApi.js";
import { SessionStore } from "./net/SessionStore.js";
import { ConquestProvider } from "./net/hooks/ConquestProvider.js";
import { StageViewport } from "./StageViewport";
import { CardTransitProvider } from "./ui/CardBurst";
import { MenuBackdrop } from "./ui/MenuBackdrop";
import { BootScreen, type BootScreenStatus } from "./screens/BootScreen";
import {
  HostChoiceScreen,
  MultiplayerChoiceScreen,
  PlayChoiceScreen,
  SingleplayerChoiceScreen,
} from "./screens/HostChoiceScreen";
import { PLAY_LABELS, type Play, type TeamPlay } from "@shared/game/play.js";
import { HostSelectScreen } from "./screens/HostSelectScreen";
import { HubScreen, type RootTab } from "./screens/HubScreen";
import { CampaignListing, type ListedCampaign } from "./app/CampaignListing";
import { ResumeMatchesScreen } from "./screens/ResumeMatchesScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import {
  ConfirmDialog,
  ConnectionDialog,
  ExpandedMapsIoiDialog,
  JoinDialog,
  ListedJoinDialog,
  LoadingDialog,
  NoticeDialog,
  IoiVersionDialog,
  RecommendedModDialog,
  type JoinDialogPayload,
} from "./ui/BfDialog";
import { OUTDATED, outdatedFromError } from "./net/version";
import { expandedMapsPatch } from "./app/expandedMapsPatch.js";
import { startWarnings, type StartWarning } from "./app/startWarnings.js";
import type { ModIdentity } from "./mods/types.js";
import { MatchStartBar } from "./ui/MatchStartBar";
import { LobbyWithMods } from "./mods/container/LobbyWithMods";
import { joinerNeedsLobby } from "./app/ModLobbyGate";
import { ModSyncHost } from "./mods/container/ModSyncHost";
import { SettingsWithMods } from "./mods/container/SettingsWithMods";
import { GalaxyErrorBoundary } from "./galaxy/GalaxyErrorBoundary";
import { createDevMockSessionIfRequested } from "./galaxy/model/devMock.js";
import { StarWarsFade } from "./ui/StarWarsFade";
import { setMusicScope } from "./ui/music";
import "./theme.css";
import "./ui/menuMotion.css";

import {
  preloadGalaxyOverlayApp,
  ResilientGalaxyOverlayApp as GalaxyOverlayApp,
} from "./galaxy/loadGalaxyOverlayApp.js";

type KyberSetupReport = {
  ok: boolean;
  code?: string;
  message?: string;
};

type FlowLabel = "Host new" | "Host existing" | "New singleplayer" | "Resume";

// Builds full menu breadcrumbs for settings and lobby screens; a save loaded from Home's Resume card reads Resume.
function flowCrumbs(
  play: Play,
  flowLabel: FlowLabel | undefined,
  extra?: string,
  resume?: ResumeTarget,
): string[] {
  if (resume?.back === "hub") return extra ? ["Resume", extra] : ["Resume"];
  const mode = play === "singleplayer" ? ["Singleplayer"] : ["Multiplayer", PLAY_LABELS[play]];
  const step = crumbStep(flowLabel ?? newFlow(play));
  return extra ? ["Play", ...mode, step, extra] : ["Play", ...mode, step];
}

// The flow of a brand-new campaign of mode `play`.
function newFlow(play: Play): FlowLabel {
  return play === "singleplayer" ? "New singleplayer" : "Host new";
}

// The multiplayer mode of a campaign that is not singleplayer.
function teamPlay(play: Play): TeamPlay {
  return play === "coop" ? "coop" : "pvp";
}

// The menu `back` names, on the mode the campaign being left was in.
function menuPhase(back: MenuBack, play: Play): AppPhase {
  return back === "host-choice" || back === "host-select" ? { kind: back, play: teamPlay(play) } : { kind: back };
}

// Short breadcrumb text for a flow ("Host new" and "New singleplayer" both read "New").
function crumbStep(flowLabel: FlowLabel): string {
  if (flowLabel === "Host existing") return "Existing";
  if (flowLabel === "Resume") return "Resume";
  return "New";
}

/** A saved campaign being loaded, and the menu its lobby's Back returns to. */
type ResumeTarget = {
  id: string;
  back: "hub" | "host-select" | "sp-resume";
  /** A save the server goes back to as it starts; dropped once it has, so hosting again does not load it twice. */
  loadSave?: string;
};

/** A menu a settings screen or lobby can return to. */
type MenuBack = "hub" | "host-select" | "host-choice" | "sp-choice" | "sp-resume";

type AppPhase =
  | { kind: "checking" }
  | { kind: "signing-in" }
  | { kind: "error"; message: string; retry?: boolean }
  | { kind: "hub" }
  | { kind: "lobbies" }
  | { kind: "mods" }
  | { kind: "map-editor" }
  | { kind: "resume" }
  | { kind: "settings" }
  | { kind: "play-choice" }
  | { kind: "sp-choice" }
  | { kind: "sp-resume" }
  | { kind: "multiplayer-choice" }
  | { kind: "host-choice"; play: TeamPlay }
  | { kind: "host-select"; play: TeamPlay }
  | { kind: "saved" }
  | {
      kind: "host-settings";
      back: "hub" | "host-select" | "host-choice" | "sp-choice";
      play: Play;
      flowLabel: FlowLabel;
      /** Name of the campaign the host just closed in the lobby; its saved row does not block reuse. */
      closedName?: string;
      /** Re-hosting an existing campaign: reduced settings with hosting options only. */
      hostingOnly?: boolean;
      /** The saved campaign Host loads instead of creating a new one. */
      resume?: ResumeTarget;
    }
  | {
      kind: "edit-settings";
      role: "host" | "joiner";
      campaignName: string;
      gameId: string;
      play: Play;
      flowLabel?: FlowLabel;
      hostingOnly?: boolean;
      /** Carried back to the host lobby of a campaign loaded from its save. */
      resume?: ResumeTarget;
    }
  | {
      kind: "host-lobby";
      campaignName: string;
      play: Play;
      flowLabel?: FlowLabel;
      hostingOnly?: boolean;
      /** Set when the lobby holds a campaign loaded from its save. */
      resume?: ResumeTarget;
    }
  | { kind: "join-lobby"; gameId: string; campaignName: string }
  | { kind: "match"; role: "host" | "joiner"; campaignName: string; gameId: string };

type MatchPhase = Extract<AppPhase, { kind: "match" }>;

/** True on the hub's tabs: Home, Lobbies, Mods, Map editor. */
function isRootMenu(phase: AppPhase): phase is Extract<AppPhase, { kind: "hub" | "lobbies" | "mods" | "map-editor" }> {
  return phase.kind === "hub" || phase.kind === "lobbies" || phase.kind === "mods" || phase.kind === "map-editor";
}
type HandoffMode = "cover" | "hold" | "reveal";

const HANDOFF_HOLD_MS = 450;
const HANDOFF_READY_FALLBACK_MS = 20_000;
/** Status shown on the top bar while the map loads and bakes its planets, before the wipe. */
const LOADING_MAP_MESSAGE = "Loading planets…";
const HANDOFF_ANIM_FALLBACK_MS = 1600;

const PREVIEW = import.meta.env.DEV ? new URLSearchParams(window.location.search).get("screen") : null;
const HOST_LOBBY_LOADER_MS = 2000;

// Opens a named screen from ?screen= in Vite previews.
function previewPhase(): AppPhase | null {
  if (PREVIEW === "boot") return { kind: "signing-in" };
  if (PREVIEW === "boot-error") return { kind: "error", message: "Kyber authentication failed. Complete EA sign-in in the browser and try again.", retry: true };
  if (PREVIEW === "hub" || PREVIEW === "home" || PREVIEW === "join-dialog") return { kind: "hub" };
  if (PREVIEW === "lobbies") return { kind: "lobbies" };
  if (PREVIEW === "mods") return { kind: "mods" };
  if (PREVIEW === "map-editor") return { kind: "map-editor" };
  if (PREVIEW === "resume") return { kind: "resume" };
  if (PREVIEW === "settings") return { kind: "settings" };
  if (PREVIEW === "play-choice") return { kind: "play-choice" };
  if (PREVIEW === "sp-choice") return { kind: "sp-choice" };
  if (PREVIEW === "sp-resume") return { kind: "sp-resume" };
  // `&coop` previews the co-op form of a multiplayer screen.
  const previewPlay: TeamPlay = new URLSearchParams(window.location.search).has("coop") ? "coop" : "pvp";
  if (PREVIEW === "multiplayer-choice") return { kind: "multiplayer-choice" };
  if (PREVIEW === "host-choice") return { kind: "host-choice", play: previewPlay };
  if (PREVIEW === "host-select") return { kind: "host-select", play: previewPlay };
  if (PREVIEW === "saved") return { kind: "saved" };
  if (PREVIEW === "host-settings") {
    const params = new URLSearchParams(window.location.search);
    // `&resume` previews the hosting settings Home's Resume card opens for a multiplayer save.
    if (params.has("resume")) {
      const resume: ResumeTarget = { id: "preview", back: "hub" };
      return { kind: "host-settings", back: "hub", play: previewPlay, flowLabel: "Host existing", hostingOnly: true, resume };
    }
    const sp = params.has("sp");
    return {
      kind: "host-settings",
      back: sp ? "sp-choice" : "host-choice",
      play: sp ? "singleplayer" : previewPlay,
      flowLabel: sp ? "New singleplayer" : "Host new",
    };
  }
  if (PREVIEW === "sp-lobby") {
    return { kind: "host-lobby", campaignName: "New campaign", play: "singleplayer", flowLabel: "New singleplayer" };
  }
  if (PREVIEW === "host-lobby" || PREVIEW === "roster") {
    return { kind: "host-lobby", campaignName: "New campaign", play: previewPlay, flowLabel: "Host new" };
  }
  if (PREVIEW === "edit-settings") {
    const sp = new URLSearchParams(window.location.search).has("sp");
    return { kind: "edit-settings", role: "host", campaignName: "TEST-0000", gameId: "", play: sp ? "singleplayer" : previewPlay };
  }
  if (PREVIEW === "join-lobby") {
    // `&ipwarning` previews a Direct code whose first copy shows the IP warning.
    const gameId = new URLSearchParams(window.location.search).has("ipwarning")
      ? `[2001:db8::7]:7650,203.0.113.9:7650/TEST-0000#${"ab".repeat(32)}`
      : "127.0.0.1:8000/TEST-0000";
    return { kind: "join-lobby", gameId, campaignName: "TEST-0000" };
  }
  if (PREVIEW === "match" || PREVIEW === "match-closed") {
    return { kind: "match", role: "joiner", campaignName: "TEST-0000", gameId: "TEST-0000" };
  }
  return null;
}

// The message a Tauri command rejected with, or `fallback` when it gave none; the raw reason goes to the app log.
function commandError(reason: unknown, fallback: string): string {
  appLog("error", "boot", `${fallback} ${describeError(reason)}`);
  return typeof reason === "string" && reason.trim() ? reason : fallback;
}

/** The connection notice's heading: a version refusal names who is behind. */
function noticeTitle(error: string): string {
  const behind = outdatedFromError(error);
  return behind ? OUTDATED[behind].title : "Could not connect";
}

// Runs Kyber setup and token fetch, then opens the hub.
function App() {
  const [phase, setPhase] = useState<AppPhase>(previewPhase() ?? { kind: "checking" });
  const [joinOpen, setJoinOpen] = useState(PREVIEW === "join-dialog");
  const [quitOpen, setQuitOpen] = useState(false);
  const [noMatchesOpen, setNoMatchesOpen] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [joinPasswordRequired, setJoinPasswordRequired] = useState(false);
  // Campaign picked in the Lobbies tab; the join dialog then asks only for its optional password.
  const [joinListing, setJoinListing] = useState<{ name: string; joinCode: string } | null>(null);
  const [disconnectPrompt, setDisconnectPrompt] = useState<string | null>(null);
  const [hostEndedNotice, setHostEndedNotice] = useState<{ aur: string; title: string } | null>(null);
  const [hostBootError, setHostBootError] = useState<string | null>(null);
  const [hostBoot, setHostBoot] = useState(false);
  const [launchNotice, setLaunchNotice] = useState<string | null>(null);
  // Bumped to make campaign settings switch to its Mods section (IOI warning, "Go to Mods").
  const [settingsModsRequest, setSettingsModsRequest] = useState(0);
  // Campaign start held back by its prompts; the first of `warnings` is on screen.
  const [pendingStart, setPendingStart] = useState<{
    campaignName: string;
    play: Play;
    flowLabel: FlowLabel;
    hostingOnly?: boolean;
    warnings: StartWarning[];
  } | null>(null);
  const startWarning = pendingStart?.warnings[0];
  const missingIoi = ioiAbsence(ModServices.instance.installed.get() ?? [], ModCatalogStore.instance.get());
  const [joinBusy, setJoinBusy] = useState(false);
  /** Bumped by every join and by closing the join dialog, so a join the player abandoned is dropped. */
  const joinGen = useRef(0);
  /** The host start that is hosting now; an older abandoned start never stops its server. */
  const liveHostGen = useRef(0);
  /** True while a Resume is opening its seat, so a second click does not open a second socket. */
  const resuming = useRef(false);
  const bootGen = useRef(0);
  /** Bumped by every sign-in attempt (boot, Try again, Restart sign-in) so an abandoned one's result is dropped. */
  const signInAttempt = useRef(0);
  const [signInRun, setSignInRun] = useState(0);
  const booting = useRef(false);
  // Set when a host lobby closes: the draft and closed name survive until a campaign is hosted.
  const closedLobby = useRef<{ name?: string; play: Play } | null>(null);
  // Set while the player leaves on purpose, so the socket drop is not a lost connection.
  const leaving = useRef(false);
  const [conquestSession, setConquestSession] = useState<ConquestSession | null>(null);
  const [sessionMeta, setSessionMeta] = useState<AppSessionMeta | null>(null);
  const [warmScene, setWarmScene] = useState(false);
  const [handoff, setHandoff] = useState<HandoffMode | null>(null);
  const [sceneReady, setSceneReady] = useState(false);
  // True from a match entry until the hidden map is ready; the wipe waits for it, the menu shows a loading bar.
  const [loadingMap, setLoadingMap] = useState(false);
  const loadingFallback = useRef<number | null>(null);
  const [holdReleased, setHoldReleased] = useState(false);
  const handoffRef = useRef<HandoffMode | null>(null);
  const pendingMatch = useRef<MatchPhase | null>(null);
  const phaseRef = useRef(phase);
  const holdTimer = useRef<number | null>(null);
  const readyFallback = useRef<number | null>(null);
  const coverFallback = useRef<number | null>(null);
  const clearHandoffRef = useRef<() => void>(() => {});
  phaseRef.current = phase;

  const clearSession = useCallback(() => {
    setConquestSession(null);
    setSessionMeta(null);
  }, []);

  // Music owner: menu bed on front-end menus, silence under the cover wipe, the HUD's bed from the reveal on.
  // Silent while the boot loader is up; the menu bed fades in once it clears.
  const bootingUp = phase.kind === "checking" || phase.kind === "signing-in" || phase.kind === "error";
  useEffect(() => {
    if (bootingUp) return;
    if (handoff === "cover" || handoff === "hold") setMusicScope("handoff");
    else if (handoff === "reveal" || phase.kind === "match") setMusicScope("galaxy");
    else setMusicScope("menu");
  }, [bootingUp, phase.kind, handoff]);

  // DEV: `&running` on a lobby or edit-settings preview hosts the mock campaign, as if a running save was loaded.
  useEffect(() => {
    if (!PREVIEW || !new URLSearchParams(window.location.search).has("running")) return;
    let live = true;
    void createDevMockSessionIfRequested().then((mock) => {
      if (!live || !mock) return;
      // The mock implements the session port; the app's state is typed to the live session class.
      setConquestSession(mock as unknown as ConquestSession);
      setSessionMeta({ role: "host", joinCode: "", campaignName: "TEST-0000", play: PREVIEW === "sp-lobby" ? "singleplayer" : "pvp" });
    });
    return () => {
      live = false;
    };
  }, []);

  // Preload the 3D galaxy bundle once a lobby opens so Start never hits a cold Vite fetch.
  useEffect(() => {
    if (PREVIEW) return;
    if (phase.kind === "host-lobby" || phase.kind === "join-lobby") {
      preloadGalaxyOverlayApp();
    }
  }, [phase.kind]);

  // Signs in to EA and Kyber, then opens the hub. A failure stays on the loader with Try again.
  const signIn = useCallback(async () => {
    const attempt = ++signInAttempt.current;
    setSignInRun(attempt);
    setPhase({ kind: "signing-in" });
    const signedIn = await tryOrElse(
      (reason) => commandError(reason, "Kyber sign-in failed."),
      () => invoke<{ personaName?: string | null }>("kyber_get_token"),
    );
    if (attempt !== signInAttempt.current) return;
    if (signedIn.isErr) {
      appLog("error", "boot", `sign-in failed: ${signedIn.error}`);
      setPhase({ kind: "error", message: signedIn.error, retry: true });
      return;
    }
    const persona = signedIn.value?.personaName?.trim();
    if (persona) {
      setPlayerDisplayName(await AppProfile.instance.labelName(persona));
    }

    // A lobby left by a quit or crash never started, so it is not a save.
    await LocalSaves.instance.sweepUnstarted();
    if (attempt !== signInAttempt.current) return;
    setPhase({ kind: "hub" });
  }, []);

  // Kills the running get_token and starts sign-in over; the old attempt's failure is dropped.
  const restartSignIn = useCallback(async () => {
    signInAttempt.current += 1;
    await tryOrElse(
      (reason) => commandError(reason, "Could not stop EA sign-in."),
      () => invoke("kyber_cancel_sign_in"),
    );
    await signIn();
  }, [signIn]);

  useEffect(() => {
    let cancelled = false;

    // Stops boot and leaves the fault on the loader.
    function fail(message: string) {
      appLog("error", "boot", `boot stopped: ${message}`);
      if (!cancelled) setPhase({ kind: "error", message });
    }

    async function boot() {
      const report = await tryOrElse(
        (reason) => commandError(reason, "Kyber setup failed."),
        () => invoke<KyberSetupReport>("kyber_setup"),
      );
      if (cancelled) return;
      if (report.isErr) {
        fail(report.error);
        return;
      }
      if (!report.value.ok) {
        fail(report.value.message ?? "Kyber CLI setup failed.");
        return;
      }
      await signIn();
    }

    if (!previewPhase()) void boot();
    return () => {
      cancelled = true;
      signInAttempt.current += 1;
    };
  }, [signIn]);

  useEffect(() => {
    const unsub = MasterServerHost.instance.onExited(() => {
      if (leaving.current || !sessionMeta) return;
      setDisconnectPrompt("You disconnected from the campaign.");
      conquestSession?.dispose();
      clearSession();
      clearHandoffRef.current();
      void TauriKyberLauncher.instance.killGame();
      setPhase({ kind: "hub" });
    });
    return unsub;
  }, [sessionMeta, conquestSession, clearSession]);

  // Initializes draft settings and enters Campaign Settings.
  function enterNewCampaignSettings(next: {
    play: Play;
    back: "hub" | "host-select" | "host-choice" | "sp-choice";
    flowLabel: FlowLabel;
  }) {
    // After a closed lobby of the same mode, keep the draft so backing out and re-entering settings keeps the settings.
    const closed = closedLobby.current?.play === next.play ? closedLobby.current : null;
    if (!closed) {
      const unique = nextUniqueCampaignName(listSavedCampaigns().map((s) => s.name));
      if (next.play === "singleplayer") {
        LocalLobbyDraft.instance.resetSingleplayer(unique);
      } else {
        LocalLobbyDraft.instance.reset(unique);
      }
      // Only a brand-new draft starts on the default collection; a kept draft keeps the player's pick.
      applyDefaultCollectionToDraft();
    }
    setPhase({
      kind: "host-settings",
      back: next.back,
      play: next.play,
      flowLabel: next.flowLabel,
      closedName: closed?.name,
    });
  }

  // Opens Campaign Settings for a new campaign.
  function openNewCampaignSettings(
    play: Play,
    back: "hub" | "host-select" | "host-choice" | "sp-choice",
    flowLabel: FlowLabel,
  ) {
    enterNewCampaignSettings({ play, back, flowLabel });
  }

  // Starts a campaign, or holds it behind the prompts its draft raises. A loaded save already passed them when it was made.
  function requestCampaignStart(
    campaignName: string,
    play: Play,
    flowLabel: FlowLabel,
    hostingOnly = false,
    resume?: ResumeTarget,
  ) {
    if (resume) {
      void beginHost(play, flowLabel, hostingOnly, resume);
      return;
    }
    const warnings = startWarnings(LocalLobbyDraft.instance.getSnapshot());
    if (warnings.length > 0) {
      setPendingStart({ campaignName, play, flowLabel, hostingOnly, warnings });
      return;
    }
    LocalLobbyDraft.instance.patch({ name: campaignName });
    void beginHost(play, flowLabel, hostingOnly);
  }

  // Opens where the player can pick IOI: this campaign's Mods section when a saved collection has it, else the home Mods page.
  function openModsForIoi(hasIoi: (mods: readonly ModIdentity[]) => boolean) {
    setPendingStart(null);
    if (ModCatalogStore.instance.get().some((catalog) => hasIoi(catalog.mods))) setSettingsModsRequest((n) => n + 1);
    else setPhase({ kind: "mods" });
  }

  // Confirms the prompt on screen: shows the next one, or starts the held campaign after the last.
  function proceedPendingStart() {
    if (!pendingStart) return;
    // Confirming the Battlefront+ prompt turns the shop off for this campaign.
    if (pendingStart.warnings[0]?.kind === "battlefront-plus-shop") LocalLobbyDraft.instance.patch({ shopEnabled: false });
    const warnings = pendingStart.warnings.slice(1);
    if (warnings.length > 0) {
      setPendingStart({ ...pendingStart, warnings });
      return;
    }
    setPendingStart(null);
    LocalLobbyDraft.instance.patch({ name: pendingStart.campaignName });
    void beginHost(pendingStart.play, pendingStart.flowLabel, pendingStart.hostingOnly);
  }

  // Starts the campaign server on the current menu (on the save's own data when resuming), then opens the lobby.
  async function beginHost(play: Play, flowLabel?: FlowLabel, hostingOnly = false, resume?: ResumeTarget) {
    if (booting.current) return;
    booting.current = true;
    const gen = ++bootGen.current;
    setHostBoot(true);
    setHostBootError(null);
    const startedAt = Date.now();
    const draft = LocalLobbyDraft.instance.getSnapshot();
    type HostStart = Awaited<ReturnType<typeof HostFlow.start>>;
    const saved = resume ? SessionCatalog.instance.find(resume.id) : undefined;
    const hosting: Promise<HostStart> = !resume
      ? HostFlow.start(draft, getPlayerDisplayName(), { play })
      : saved
        ? HostFlow.resume(draft, saved, getPlayerDisplayName(), { play, loadSave: resume.loadSave })
        : Promise.resolve(err("This campaign is no longer in the saved campaigns."));
    const result: HostStart = await hosting.catch(
      (error: unknown) => err(error instanceof Error ? error.message : "Could not start the campaign server.") as HostStart,
    );
    if (bootGen.current !== gen) {
      await dropAbandonedHost(result, gen);
      return;
    }
    const holdMs = hostLoaderHoldMs(startedAt);
    if (holdMs > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, holdMs));
    }
    if (bootGen.current !== gen) {
      await dropAbandonedHost(result, gen);
      return;
    }
    booting.current = false;
    setHostBoot(false);
    if (result.isOk) liveHostGen.current = gen;
    if (result.isErr) {
      setHostBootError(result.error);
      return;
    }
    const resolvedFlow: FlowLabel = flowLabel ?? newFlow(play);
    setConquestSession(result.value.session);
    setSessionMeta({
      role: "host",
      joinCode: result.value.joinCode,
      campaignName: draft.name,
      play,
      flowLabel: resolvedFlow,
    });
    closedLobby.current = null;
    setPhase({
      kind: "host-lobby",
      campaignName: draft.name,
      play,
      flowLabel: resolvedFlow,
      hostingOnly,
      resume: resume && { id: resume.id, back: resume.back },
    });
  }

  // Stops a host start that the player already left, unless a newer start is booting or already hosting.
  async function dropAbandonedHost(result: Awaited<ReturnType<typeof HostFlow.start>>, gen: number) {
    if (!result.isOk) return;
    result.value.session.dispose();
    if (!booting.current && liveHostGen.current < gen) await MasterServerHost.instance.stop();
  }

  // Drops an in-flight host start when the player leaves the menu.
  function cancelHostBoot() {
    if (!booting.current) return;
    bootGen.current += 1;
    booting.current = false;
    setHostBoot(false);
  }

  // Black is fully up: swap to the map underneath, then wait until it has painted.
  const finishCover = useCallback(() => {
    if (handoffRef.current !== "cover") return;
    if (coverFallback.current !== null) {
      window.clearTimeout(coverFallback.current);
      coverFallback.current = null;
    }
    const next = pendingMatch.current;
    if (next && phaseRef.current.kind !== "match") setPhase(next);
    handoffRef.current = "hold";
    setHandoff("hold");
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => setHoldReleased(true), HANDOFF_HOLD_MS);
    if (readyFallback.current !== null) window.clearTimeout(readyFallback.current);
    readyFallback.current = window.setTimeout(() => setSceneReady(true), HANDOFF_READY_FALLBACK_MS);
  }, []);

  // Wipe has left the screen.
  const finishReveal = useCallback(() => {
    if (handoffRef.current !== "reveal") return;
    handoffRef.current = null;
    pendingMatch.current = null;
    setHandoff(null);
    setWarmScene(false);
    setHoldReleased(false);
    if (readyFallback.current !== null) window.clearTimeout(readyFallback.current);
    readyFallback.current = null;
  }, []);

  // Starts the wipe. The map phase is applied only once the screen is black.
  const startCover = useCallback(() => {
    if (handoffRef.current) return;
    handoffRef.current = "cover";
    setHoldReleased(false);
    setHandoff("cover");
    if (coverFallback.current !== null) window.clearTimeout(coverFallback.current);
    coverFallback.current = window.setTimeout(finishCover, HANDOFF_ANIM_FALLBACK_MS);
  }, [finishCover]);

  // Enters a match: mounts the hidden map, and wipes once it reports ready (planets baked) or the fallback passes.
  const beginHandoff = useCallback((match: MatchPhase) => {
    pendingMatch.current = match;
    setWarmScene(true);
    if (handoffRef.current) return;
    setLoadingMap(true);
    if (loadingFallback.current !== null) window.clearTimeout(loadingFallback.current);
    loadingFallback.current = window.setTimeout(() => setSceneReady(true), HANDOFF_READY_FALLBACK_MS);
  }, []);

  useEffect(() => {
    if (!loadingMap || !sceneReady) return;
    if (loadingFallback.current !== null) window.clearTimeout(loadingFallback.current);
    loadingFallback.current = null;
    setLoadingMap(false);
    startCover();
  }, [loadingMap, sceneReady, startCover]);

  const onSceneReady = useCallback(() => setSceneReady(true), []);

  // Mounts the hidden map while the host countdown runs, and drops it if they cancel.
  const warmLobbyScene = useCallback((warm: boolean) => {
    if (warm) {
      setWarmScene(true);
      return;
    }
    // A match entry (loading or wiping) keeps the map.
    if (handoffRef.current || pendingMatch.current) return;
    setWarmScene(false);
  }, []);

  const enterMatchFromLiveG = useCallback(
    (role: "host" | "joiner", campaignName: string, gameId: string) => {
      const current = phaseRef.current.kind;
      if (current === "match" || current === "host-lobby") return;
      beginHandoff({ kind: "match", role, campaignName, gameId });
    },
    [beginHandoff],
  );

  useEffect(() => {
    if (handoff !== "hold" || !sceneReady || !holdReleased) return;
    handoffRef.current = "reveal";
    setHandoff("reveal");
  }, [handoff, sceneReady, holdReleased]);

  useEffect(() => {
    if (handoff !== "reveal") return;
    const id = window.setTimeout(finishReveal, HANDOFF_ANIM_FALLBACK_MS);
    return () => window.clearTimeout(id);
  }, [handoff, finishReveal]);

  const showGalaxy = phase.kind === "match" || warmScene || handoff !== null;
  const inMatchOrEntering = phase.kind === "match" || handoff !== null;

  useEffect(() => {
    if (showGalaxy) return;
    setSceneReady(false);
  }, [showGalaxy]);

  // Keeps the shell's copy of this PC's load list current, for the battles this PC hosts.
  useEffect(() => {
    if (!conquestSession || PREVIEW) return;
    return syncOwnMods(
      [
        (listener) => conquestSession.subscribe(listener),
        PickedCollection.instance.subscribe,
        ModCatalogStore.instance.subscribe,
        ModServices.instance.installed.subscribe,
      ],
      () => localLaunchModList(conquestSession.getSnapshot().view),
      (mods) => {
        void TauriKyberLauncher.instance.keepOwnMods(mods).then((kept) => {
          if (kept.isErr) setLaunchNotice(kept.error.message);
        });
      },
    );
  }, [conquestSession]);

  const prewarmedSessionRef = useRef<object | null>(null);

  // Pre-warms Battlefront in the background once the campaign enters the galaxy map.
  useEffect(() => {
    if (!inMatchOrEntering || !conquestSession || PREVIEW) {
      if (!inMatchOrEntering || !conquestSession) prewarmedSessionRef.current = null;
      return;
    }
    const tryPrewarm = () => {
      if (prewarmedSessionRef.current === conquestSession) return;
      const view = conquestSession.getSnapshot().view;
      if (!view || view.phase === "lobby") return;
      prewarmedSessionRef.current = conquestSession;
      if (!ListenHost.instance.isActive()) return;
      if (view.phase === "battle" && view.battle.kind === "ready") {
        return;
      }
      const mods = localLaunchModList(view);
      void TauriKyberLauncher.instance.launchMatch(mods).then((launched) => {
        if (launched.isErr) setLaunchNotice(launched.error.message);
      });
    };
    tryPrewarm();
    if (prewarmedSessionRef.current === conquestSession) return;
    return conquestSession.subscribe(tryPrewarm);
  }, [inMatchOrEntering, conquestSession]);

  // Drops a warmup or a wipe when the player leaves the session.
  const clearHandoff = useCallback(() => {
    if (coverFallback.current !== null) window.clearTimeout(coverFallback.current);
    if (holdTimer.current !== null) window.clearTimeout(holdTimer.current);
    if (readyFallback.current !== null) window.clearTimeout(readyFallback.current);
    if (loadingFallback.current !== null) window.clearTimeout(loadingFallback.current);
    coverFallback.current = null;
    holdTimer.current = null;
    readyFallback.current = null;
    loadingFallback.current = null;
    handoffRef.current = null;
    pendingMatch.current = null;
    setLoadingMap(false);
    setHandoff(null);
    setWarmScene(false);
    setHoldReleased(false);
  }, []);
  clearHandoffRef.current = clearHandoff;

  const handleHostEndedCampaign = useCallback(
    (message: string) => {
      if (leaving.current) return;
      SessionStore.instance.clear();
      setDisconnectPrompt(null);
      setHostEndedNotice({ aur: "Campaign ended", title: message });
      conquestSession?.dispose();
      clearSession();
      clearHandoffRef.current();
      void TauriKyberLauncher.instance.killGame();
      setPhase({ kind: "hub" });
    },
    [conquestSession, clearSession],
  );

  const handleSessionDisconnect = useCallback(
    (message: string, known: boolean) => {
      // Keep the flag set: leaveActiveCampaign clears it on a timer, so later exit events stay quiet too.
      if (leaving.current) return;
      if (!sessionMeta) return;
      // A joiner's lobby lives on the host's PC: a plain drop there means the host left, so there is nothing to rejoin.
      if (phase.kind === "join-lobby" && !known) {
        SessionStore.instance.clear();
        setHostEndedNotice({ aur: "Lobby closed", title: "The host left, so the lobby is over." });
      } else {
        setDisconnectPrompt(message);
      }
      conquestSession?.dispose();
      clearSession();
      clearHandoffRef.current();
      void TauriKyberLauncher.instance.killGame();
      setPhase({ kind: "hub" });
    },
    [sessionMeta, conquestSession, clearSession, phase.kind],
  );

  const reconnectCampaign = useCallback(async () => {
    setDisconnectPrompt(null);
    const result = await ResumeFlow.instance.reconnectLast(getPlayerDisplayName());
    if (result.isErr) {
      setConnectionError(result.error);
      return;
    }
    setConquestSession(result.value.session);
    setSessionMeta({
      role: result.value.role,
      joinCode: result.value.joinCode,
      campaignName: result.value.campaignName,
    });
    const snapshot = result.value.session.getSnapshot();
    const snap = snapshot.view;
    const inLobby =
      !snap ||
      snap.phase === "lobby" ||
      (result.value.role === "joiner" && joinerNeedsLobby(snap));
    if (inLobby) {
      if (result.value.role === "host") {
        setPhase({
          kind: "host-lobby",
          campaignName: result.value.campaignName,
          play: snap?.hosting.play ?? "pvp",
        });
      } else {
        setPhase({
          kind: "join-lobby",
          gameId: result.value.joinCode,
          campaignName: result.value.campaignName,
        });
      }
      return;
    }
    beginHandoff({
      kind: "match",
      role: result.value.role,
      campaignName: result.value.campaignName,
      gameId: result.value.joinCode,
    });
  }, [beginHandoff]);

  useEffect(() => {
    // Escape closes prompts or goes back. On the hub with none, it opens quit confirm.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (connectionError) {
        setConnectionError(null);
        return;
      }
      if (joinOpen) {
        joinGen.current += 1;
        setJoinOpen(false);
        return;
      }
      if (noMatchesOpen) {
        setNoMatchesOpen(false);
        return;
      }
      if (quitOpen) {
        setQuitOpen(false);
        return;
      }
      // The lobby is wiping into the map: Escape must not leave the campaign mid-handoff.
      if (handoffRef.current) return;
      if (phase.kind === "host-settings") {
        cancelHostBoot();
        setPhase(menuPhase(phase.back, phase.play));
        return;
      }
      if (phase.kind === "edit-settings") {
        setPhase(
          phase.role === "host"
            ? {
                kind: "host-lobby",
                campaignName: phase.campaignName,
                play: phase.play,
                flowLabel: phase.flowLabel,
              }
            : { kind: "join-lobby", gameId: phase.gameId, campaignName: phase.campaignName },
        );
        return;
      }
      if (
        phase.kind === "play-choice" ||
        phase.kind === "sp-choice" ||
        phase.kind === "sp-resume" ||
        phase.kind === "multiplayer-choice" ||
        phase.kind === "host-choice" ||
        phase.kind === "host-select" ||
        phase.kind === "resume" ||
        phase.kind === "host-lobby" ||
        phase.kind === "join-lobby"
      ) {
        cancelHostBoot();
        void leaveActiveCampaign(conquestSession, sessionMeta, clearSession, leaving);
        clearHandoffRef.current();
        setPhase({ kind: "hub" });
        return;
      }
      if (isRootMenu(phase)) {
        setQuitOpen(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, joinOpen, noMatchesOpen, quitOpen, connectionError, conquestSession, sessionMeta, clearSession]);

  // Lobby countdown finished: pre-warm Battlefront in the background and open the galaxy map.
  async function launchFromLobby(
    role: "host" | "joiner",
    campaignName: string,
    gameId: string,
    skipGame: boolean,
  ): Promise<Result<void, string>> {
    void skipGame;
    beginHandoff({ kind: "match", role, campaignName, gameId });
    return ok(undefined);
  }

  // Opens the join dialog for a campaign picked in the Lobbies tab.
  function joinListed(campaign: ListedCampaign) {
    setConnectionError(null);
    setJoinListing({ name: campaign.name, joinCode: CampaignListing.joinCode(campaign) });
    setJoinOpen(true);
  }

  // Closes the join dialog and drops a join still running.
  function closeJoinDialog() {
    joinGen.current += 1;
    setJoinOpen(false);
    setConnectionError(null);
    setJoinPasswordRequired(false);
    setJoinListing(null);
  }

  // Play card opens Singleplayer vs Multiplayer picker.
  function openHost() {
    setPhase({ kind: "play-choice" });
  }

  // Hub Resume: picks up the newest campaign this PC hosted; with none, falls back to the running-matches list.
  function resumeLastHosted() {
    const last = lastHostedCampaign();
    if (!last) {
      if (listRunningMatches().length === 0) {
        setNoMatchesOpen(true);
        return;
      }
      setPhase({ kind: "resume" });
      return;
    }
    if (last.play === "singleplayer") resumeSingleplayer(last, "hub");
    else openExistingCampaign(last, teamPlay(last.play), "hub");
  }

  // Loads a hosted singleplayer campaign from its save into its lobby; the row is absent only if the catalog changed under the list.
  function resumeSingleplayer(row: CatalogEntry | undefined, back: "hub" | "sp-resume", loadSave?: string) {
    if (!row) return;
    LocalLobbyDraft.instance.loadFromCampaignSettings({
      ...(row.savedSettings ?? {}),
      name: row.campaignName,
      botFillTeams: false,
      botFillCapacity: true,
      allowAiReinforcements: true,
    });
    void beginHost("singleplayer", "Resume", false, { id: row.id, back, loadSave });
  }

  // Host existing: loads a hosted multiplayer campaign's saved settings into the draft and opens its hosting settings.
  function openExistingCampaign(row: CatalogEntry | undefined, play: TeamPlay, back: "hub" | "host-select", loadSave?: string) {
    if (row) {
      LocalLobbyDraft.instance.loadFromCampaignSettings({
        ...(row.savedSettings ?? {}),
        name: row.campaignName,
        network: row.network,
      });
    }
    setPhase({
      kind: "host-settings",
      back,
      play,
      flowLabel: "Host existing",
      hostingOnly: true,
      ...(row ? { resume: { id: row.id, back, loadSave } } : {}),
    });
  }

  // Closes a loaded campaign's lobby (the save stays) and returns to where it was loaded from: hosting settings in multiplayer.
  function leaveLoadedCampaign(resume: ResumeTarget, play: Play) {
    void leaveActiveCampaign(conquestSession, sessionMeta, clearSession, leaving);
    clearHandoff();
    if (play === "singleplayer" || resume.back === "sp-resume") {
      setPhase(menuPhase(resume.back, play));
      return;
    }
    setPhase({
      kind: "host-settings",
      back: resume.back,
      play,
      flowLabel: "Host existing",
      hostingOnly: true,
      resume,
    });
  }

  /** JoinFlow from the hub join dialog. */
  async function handleJoin(payload: JoinDialogPayload) {
    const gen = ++joinGen.current;
    setJoinBusy(true);
    setConnectionError(null);
    const result = await JoinFlow.instance
      .connect({
        joinCode: payload.joinCode,
        displayName: getPlayerDisplayName(),
        password: payload.password,
        hostAccess: payload.hostAccess,
      })
      .catch((error: unknown) => err(error instanceof Error ? error.message : "Could not join the campaign.") as Awaited<ReturnType<typeof JoinFlow.instance.connect>>)
      .finally(() => setJoinBusy(false));
    // The player closed the join dialog while it ran: leave them where they went instead.
    if (joinGen.current !== gen) {
      if (result.isOk) result.value.session.dispose();
      return;
    }
    if (result.isErr) {
      const needsPassword =
        result.error.toLowerCase().includes("join password") ||
        result.error.toLowerCase().includes("join_denied");
      if (needsPassword) {
        setJoinPasswordRequired(true);
      }
      // A version refusal replaces the join dialog with its own notice.
      if (outdatedFromError(result.error)) closeJoinDialog();
      setConnectionError(result.error);
      return;
    }
    setJoinPasswordRequired(false);
    setConquestSession(result.value.session);
    setSessionMeta({
      role: "joiner",
      joinCode: result.value.joinCode,
      campaignName: result.value.campaignName,
    });
    setJoinOpen(false);
    // A join always opens the lobby; in a running campaign the joiner sees (or picks) a side there and presses Join.
    setPhase({
      kind: "join-lobby",
      gameId: result.value.joinCode,
      campaignName: result.value.campaignName,
    });
  }

  /** ResumeFlow for a catalog row from the resume screen; it always opens the lobby, where a running campaign has Join. */
  async function handleResumeMatch(matchId: string) {
    if (resuming.current) return;
    resuming.current = true;
    setConnectionError(null);
    const result = await ResumeFlow.instance
      .reconnectCatalogId(matchId, getPlayerDisplayName())
      .finally(() => {
        resuming.current = false;
      });
    if (result.isErr) {
      setConnectionError(result.error);
      return;
    }
    setConquestSession(result.value.session);
    setSessionMeta({
      role: result.value.role,
      joinCode: result.value.joinCode,
      campaignName: result.value.campaignName,
    });
    setPhase(
      result.value.role === "host"
        ? {
            kind: "host-lobby",
            campaignName: result.value.campaignName,
            play: SessionCatalog.instance.find(matchId)?.play ?? "pvp",
          }
        : {
            kind: "join-lobby",
            gameId: result.value.joinCode,
            campaignName: result.value.campaignName,
          },
    );
  }

  const lobbyJoinCode = sessionMeta?.joinCode ?? "";
  const hostCampaignName =
    phase.kind === "host-lobby" ? phase.campaignName : sessionMeta?.campaignName ?? "";

  const menu =
    isRootMenu(phase) ? (
      <HubScreen
        tab={phase.kind === "hub" ? "home" : phase.kind}
        onTab={(next: RootTab) => setPhase({ kind: next === "home" ? "hub" : next })}
        onQuit={() => setQuitOpen(true)}
        onSettings={() => setPhase({ kind: "settings" })}
        onHost={openHost}
        onJoin={() => {
          setJoinListing(null);
          setJoinOpen(true);
        }}
        onJoinListed={joinListed}
        joining={joinBusy}
        backgroundOnly={joinOpen || quitOpen || noMatchesOpen || connectionError !== null}
        onResume={resumeLastHosted}
        onSaved={() => setPhase({ kind: "saved" })}
      />
    ) : phase.kind === "settings" ? (
      <SettingsScreen onBack={() => setPhase({ kind: "hub" })} />
    ) : phase.kind === "resume" ? (
      <ResumeMatchesScreen
        onBack={() => setPhase({ kind: "hub" })}
        onJoin={(match) => void handleResumeMatch(match.id)}
      />
    ) : phase.kind === "play-choice" ? (
      <PlayChoiceScreen
        onBack={() => setPhase({ kind: "hub" })}
        onSingleplayer={() => setPhase({ kind: "sp-choice" })}
        onMultiplayer={() => setPhase({ kind: "multiplayer-choice" })}
      />
    ) : phase.kind === "multiplayer-choice" ? (
      <MultiplayerChoiceScreen
        onBack={() => setPhase({ kind: "play-choice" })}
        onPick={(play) => setPhase({ kind: "host-choice", play })}
      />
    ) : phase.kind === "sp-choice" ? (
      <SingleplayerChoiceScreen
        onBack={() => setPhase({ kind: "play-choice" })}
        onResume={() => setPhase({ kind: "sp-resume" })}
        onNew={() => openNewCampaignSettings("singleplayer", "sp-choice", "New singleplayer")}
      />
    ) : phase.kind === "sp-resume" ? (
      <HostSelectScreen
        mode="singleplayer"
        onBack={() => {
          cancelHostBoot();
          setPhase({ kind: "sp-choice" });
        }}
        onHost={(campaign, loadSave) => resumeSingleplayer(SessionCatalog.instance.find(campaign.id), "sp-resume", loadSave)}
      />
    ) : phase.kind === "host-choice" ? (
      <HostChoiceScreen
        play={phase.play}
        onBack={() => setPhase({ kind: "multiplayer-choice" })}
        onExisting={() => setPhase({ kind: "host-select", play: phase.play })}
        onNew={() => openNewCampaignSettings(phase.play, "host-choice", "Host new")}
      />
    ) : phase.kind === "host-select" ? (
      <HostSelectScreen
        mode={phase.play}
        onBack={() => {
          cancelHostBoot();
          setPhase({ kind: "host-choice", play: phase.play });
        }}
        onHost={(campaign, loadSave) => {
          const row = SessionCatalog.instance.find(campaign.id);
          if (row && row.play !== phase.play) return;
          openExistingCampaign(row, phase.play, "host-select", loadSave);
        }}
      />
    ) : phase.kind === "saved" ? (
      <HostSelectScreen mode="manage" onBack={() => setPhase({ kind: "hub" })} />
    ) : phase.kind === "host-settings" ? (
      <SettingsWithMods
        mode="create"
        play={phase.play}
        hostingOnly={phase.hostingOnly}
        crumbs={flowCrumbs(phase.play, phase.flowLabel, undefined, phase.resume)}
        campaignName={LocalLobbyDraft.instance.getSnapshot().name}
        closedCampaignName={phase.closedName}
        onBack={() => {
          cancelHostBoot();
          setPendingStart(null);
          setPhase(menuPhase(phase.back, phase.play));
        }}
        onConfirm={(campaignName) =>
          requestCampaignStart(campaignName, phase.play, phase.flowLabel, phase.hostingOnly, phase.resume)
        }
        openModsRequest={settingsModsRequest}
      />
    ) : phase.kind === "edit-settings" ? (
      <SettingsWithMods
        mode="edit"
        play={phase.play}
        crumbs={flowCrumbs(phase.play, phase.flowLabel, "Lobby", phase.resume)}
        campaignName={phase.campaignName}
        onBack={() =>
          setPhase(
            phase.role === "host"
              ? {
                  kind: "host-lobby",
                  campaignName: phase.campaignName,
                  play: phase.play,
                  flowLabel: phase.flowLabel,
                  hostingOnly: phase.hostingOnly,
                  resume: phase.resume,
                }
              : {
                  kind: "join-lobby",
                  gameId: phase.gameId,
                  campaignName: phase.campaignName,
                },
          )
        }
        onConfirm={(campaignName) =>
          setPhase(
            phase.role === "host"
              ? {
                  kind: "host-lobby",
                  campaignName,
                  play: phase.play,
                  flowLabel: phase.flowLabel,
                  hostingOnly: phase.hostingOnly,
                  resume: phase.resume,
                }
              : {
                  kind: "join-lobby",
                  gameId: phase.gameId,
                  campaignName,
                },
          )
        }
      />
    ) : phase.kind === "host-lobby" ? (
      <LobbyWithMods
        role="host"
        play={phase.play}
        crumbs={flowCrumbs(phase.play, phase.flowLabel, undefined, phase.resume)}
        campaignName={hostCampaignName}
        gameId={lobbyJoinCode}
        startWithRoster={PREVIEW === "roster"}
        onLaunch={(skipGame) => launchFromLobby("host", hostCampaignName, lobbyJoinCode, skipGame)}
        onWarmScene={warmLobbyScene}
        entering={handoff !== null || loadingMap}
        loadingMap={loadingMap || handoff === "cover"}
        onLeave={() => {
          if (phase.resume) {
            leaveLoadedCampaign(phase.resume, phase.play);
            return;
          }
          // A lobby that never started is not a save: Host from the settings below makes a new campaign, so drop this one
          // from the list now and from disk once its server has stopped.
          const unstarted = conquestSession?.getSnapshot().view?.phase === "lobby";
          const matchID = conquestSession?.seat()?.matchID;
          if (unstarted && matchID) SessionCatalog.instance.remove(matchID);
          // Keep the settings and hosting options the host chose, then reopen settings (reduced if re-hosting).
          const closed = conquestSession?.getSnapshot().view?.settings;
          const keptNetwork = LocalLobbyDraft.instance.getSnapshot().network;
          if (closed) LocalLobbyDraft.instance.loadFromCampaignSettings({ ...closed, network: keptNetwork });
          closedLobby.current = { name: closed?.name, play: phase.play };
          void leaveActiveCampaign(conquestSession, sessionMeta, clearSession, leaving).then(() =>
            unstarted ? LocalSaves.instance.sweepUnstarted() : undefined,
          );
          clearHandoff();
          setPhase({
            kind: "host-settings",
            back: phase.hostingOnly ? "host-select" : "hub",
            play: phase.play,
            flowLabel: phase.flowLabel ?? newFlow(phase.play),
            closedName: closed?.name,
            hostingOnly: phase.hostingOnly,
          });
        }}
        onEditSettings={() =>
          setPhase({
            kind: "edit-settings",
            role: "host",
            campaignName: hostCampaignName,
            gameId: lobbyJoinCode,
            play: phase.play,
            flowLabel: phase.flowLabel,
            hostingOnly: phase.hostingOnly,
            resume: phase.resume,
          })
        }
      />
    ) : phase.kind === "join-lobby" ? (
      <LobbyWithMods
        role="joiner"
        campaignName={phase.campaignName}
        gameId={phase.gameId}
        onLaunch={(skipGame) =>
          launchFromLobby("joiner", phase.campaignName, phase.gameId, skipGame)
        }
        onJoinMatch={() =>
          beginHandoff({ kind: "match", role: "joiner", campaignName: phase.campaignName, gameId: phase.gameId })
        }
        onWarmScene={warmLobbyScene}
        entering={handoff !== null || loadingMap}
        loadingMap={loadingMap || handoff === "cover"}
        onLeave={() => {
          void leaveActiveCampaign(conquestSession, sessionMeta, clearSession, leaving);
          clearHandoff();
          setPhase({ kind: "hub" });
        }}
      />
    ) : null;

  const menuStage =
    phase.kind === "match" ? null : (
      <StageViewport backdrop={<MenuBackdrop />}>
        <CardTransitProvider>
        {menu ? (
          <div key={isRootMenu(phase) ? "root-menu" : phase.kind}>{menu}</div>
        ) : (
          <BootScreen
            status={bootStatusFromPhase(phase)}
            errorMessage={phase.kind === "error" ? phase.message : undefined}
            signInRun={signInRun}
            onRestartSignIn={() => void restartSignIn()}
            onRetry={phase.kind === "error" && phase.retry ? () => void signIn() : undefined}
          />
        )}
        {joinOpen && (phase.kind === "hub" || phase.kind === "lobbies") && (
          joinListing ? (
            <ListedJoinDialog
              campaignName={joinListing.name}
              joinCode={joinListing.joinCode}
              busy={joinBusy}
              errorMessage={connectionError}
              onCancel={closeJoinDialog}
              onJoin={(payload) => void handleJoin(payload)}
            />
          ) : (
            <JoinDialog
              busy={joinBusy}
              errorMessage={connectionError}
              focusPassword={joinPasswordRequired}
              onCancel={closeJoinDialog}
              onJoin={(payload) => void handleJoin(payload)}
            />
          )
        )}
        {noMatchesOpen && phase.kind === "hub" && (
          <NoticeDialog
            aur="Resume campaign"
            title="Sorry, no matches running"
            onClose={() => setNoMatchesOpen(false)}
          />
        )}
        {quitOpen && (
          <ConfirmDialog
            aur="Quit"
            title="Quit?"
            confirm="Quit"
            kind="bad"
            onCancel={() => setQuitOpen(false)}
            onConfirm={() => {
              if (conquestSession || sessionMeta?.role === "host") {
                void leaveActiveCampaign(
                  conquestSession,
                  sessionMeta,
                  clearSession,
                  leaving,
                ).finally(() => void quitShell());
                return;
              }
              void quitShell();
            }}
          />
        )}
        {connectionError && !joinOpen && (
          <NoticeDialog
            aur="Connection"
            title={noticeTitle(connectionError)}
            detail={connectionError}
            onClose={() => setConnectionError(null)}
          />
        )}
        {hostBoot &&
          (phase.kind === "host-select" ||
            phase.kind === "sp-resume" ||
            phase.kind === "host-settings") && (
            <MatchStartBar
              secondsLeft={null}
              message={
                phase.kind === "sp-resume" ||
                (phase.kind === "host-settings" && phase.play === "singleplayer")
                  ? "Loading match…"
                  : "Starting your campaign server."
              }
            />
          )}
        {/* A match entry from a menu without its own bar (a reconnect, a direct join) still shows the map loading. */}
        {(loadingMap || handoff === "cover") && phase.kind !== "host-lobby" && phase.kind !== "join-lobby" && (
          <MatchStartBar secondsLeft={null} message={LOADING_MAP_MESSAGE} />
        )}
        {/* The hub only starts a host for a singleplayer Resume, which has no menu to show the start bar on. */}
        {hostBoot && phase.kind === "hub" && (
          <LoadingDialog aur="Resume campaign" title="Loading match" onCancel={cancelHostBoot} />
        )}
        {hostBootError &&
          (phase.kind === "hub" ||
            phase.kind === "host-select" ||
            phase.kind === "sp-resume" ||
            phase.kind === "host-settings") && (
            <NoticeDialog
              aur={
                phase.kind === "hub" ||
                phase.kind === "sp-resume" ||
                (phase.kind === "host-settings" && phase.play === "singleplayer")
                  ? "Match"
                  : "Host"
              }
              title={
                phase.kind === "hub" ||
                phase.kind === "sp-resume" ||
                (phase.kind === "host-settings" && phase.play === "singleplayer")
                  ? "Match did not load"
                  : "Server did not start"
              }
              detail={hostBootError}
              onClose={() => setHostBootError(null)}
            />
          )}
        {hostEndedNotice && (
          <NoticeDialog
            aur={hostEndedNotice.aur}
            title={hostEndedNotice.title}
            onClose={() => setHostEndedNotice(null)}
          />
        )}
        {disconnectPrompt && (
          <ConnectionDialog
            aur="Connection lost"
            title={disconnectPrompt}
            onReconnect={() => void reconnectCampaign()}
            onLeave={() => setDisconnectPrompt(null)}
          />
        )}
        {startWarning?.kind === "battlefront-plus-shop" && (
          <ConfirmDialog
            aur="Battlefront+"
            title="Shop unavailable"
            detail="Battlefront+ isn't compatible with the shop. This campaign will run with the shop turned off."
            confirm="Confirm and proceed"
            onCancel={() => setPendingStart(null)}
            onConfirm={proceedPendingStart}
          />
        )}
        {startWarning?.kind === "ioi-version" && (
          <IoiVersionDialog
            foundVersion={startWarning.foundVersion}
            supportedVersion={SUPPORTED_IOI.version}
            supportedModId={SUPPORTED_IOI.nexusModId}
            onCancel={() => setPendingStart(null)}
            onContinue={proceedPendingStart}
          />
        )}
        {startWarning?.kind === "no-gameplay-mod" && (
          <RecommendedModDialog
            absence={missingIoi}
            // With IOI installed only an IOI collection will do; without one this lands on the Mods page to make it.
            onMods={() =>
              openModsForIoi(missingIoi === "not-installed" ? hasGameplayFixMod : (mods) => checkIoi(mods).kind !== "none")
            }
            onContinue={proceedPendingStart}
            onDismiss={() => setPendingStart(null)}
          />
        )}
        {startWarning?.kind === "expanded-maps-ioi" && (
          <ExpandedMapsIoiDialog
            supportedVersion={SUPPORTED_IOI.version}
            onMods={() => openModsForIoi((mods) => checkIoi(mods).kind === "supported")}
            onNativeMaps={() => {
              setPendingStart(null);
              LocalLobbyDraft.instance.patch(expandedMapsPatch(LocalLobbyDraft.instance.getSnapshot().factions, false));
            }}
            onDismiss={() => setPendingStart(null)}
          />
        )}
        </CardTransitProvider>
      </StageViewport>
    );

  return (
    <ConquestProvider session={conquestSession}>
      <AppSessionProvider
        session={conquestSession}
        meta={sessionMeta}
        beforeLeave={() => {
          // Intentional leave: keep the disconnect prompt quiet while the session and server wind down.
          leaving.current = true;
          window.setTimeout(() => {
            leaving.current = false;
          }, 3000);
        }}
        onSessionEnded={() => {
          clearSession();
          clearHandoff();
          void TauriKyberLauncher.instance.killGame();
          setPhase({ kind: "hub" });
        }}
      >
        <ConquestPhaseSync
          phase={phase}
          meta={sessionMeta}
          onEnterMatch={enterMatchFromLiveG}
        />
        <SessionDisconnectMonitor onDisconnected={handleSessionDisconnect} onHostEnded={handleHostEndedCampaign} />
        <BattleJoinHost enabled={inMatchOrEntering} />
        <ModSyncHost />
        {showGalaxy ? (
          <div className={phase.kind === "match" ? undefined : "gx-warm-root"}>
            <GalaxyErrorBoundary>
              <Suspense fallback={null}>
                <GalaxyOverlayApp onReady={onSceneReady} />
              </Suspense>
            </GalaxyErrorBoundary>
          </div>
        ) : null}
        {menuStage}
        {launchNotice ? (
          <NoticeDialog aur="Mods" title={launchNotice} onClose={() => setLaunchNotice(null)} />
        ) : null}
        {handoff ? (
          <StarWarsFade mode={handoff} onCovered={finishCover} onRevealed={finishReveal} />
        ) : null}
      </AppSessionProvider>
    </ConquestProvider>
  );
}

/** Stops the socket and the local server when leaving a connected campaign. */
async function leaveActiveCampaign(
  session: ConquestSession | null,
  meta: AppSessionMeta | null,
  clearSession: () => void,
  leaving: { current: boolean },
) {
  leaving.current = true;
  void TauriKyberLauncher.instance.killGame();
  const seat = session?.seat();
  if (meta?.role === "host") {
    if (seat) {
      await Promise.race([
        ConquestApi.forOrigin(seat.origin).hostLeave(seat.matchID, {
          playerID: seat.playerID,
          credentials: seat.credentials,
        }),
        new Promise((resolve) => window.setTimeout(resolve, 1_000)),
      ]);
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
    session?.dispose();
    await MasterServerHost.instance.stop();
  } else {
    // Before the start (or before the first snapshot arrives) the seat is removed; after the start the seat
    // stays offline, out of the game but remembering its side, so a rejoin with the join code lands on the same side.
    const view = session?.getSnapshot().view;
    if (!session || !view || view.phase === "lobby") {
      await Promise.race([session?.commands.leave(), new Promise((resolve) => window.setTimeout(resolve, 1_000))]);
    }
    session?.dispose();
  }
  SessionStore.instance.clear();
  clearSession();
  // Delay clearing so any late close event from this leave stays quiet.
  window.setTimeout(() => {
    leaving.current = false;
  }, 3000);
}

// Keeps the host lobby ring up for the rest of the two-second minimum.
function hostLoaderHoldMs(startedAt: number): number {
  return Math.max(0, HOST_LOBBY_LOADER_MS - (Date.now() - startedAt));
}

// Maps internal boot phase to loader status copy.
function bootStatusFromPhase(phase: AppPhase): BootScreenStatus {
  if (phase.kind === "error") return "error";
  if (phase.kind === "signing-in") return "signing-in";
  if (phase.kind === "host-lobby") return "hosting";
  return "checking";
}

// Closes the app; the shell kills Battlefront with it.
async function quitShell() {
  await getCurrentWindow().close();
}

export default App;
