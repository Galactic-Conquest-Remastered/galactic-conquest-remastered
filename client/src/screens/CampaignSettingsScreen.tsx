// Host campaign settings — BF II Options layout bound to CampaignSettings.
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  AI_INCOME,
  BOT_AIM,
  COMEBACK_LOSSES_MAX,
  PLAYER_RANGE,
  snapPlayerCap,
  type BattleSize,
  type CampaignSettings,
} from "@shared/game/settings.js";
import { Economy } from "@shared/gameplay/economy.js";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import type { SpawnMode } from "@shared/gameplay/schema.js";
import { isCampaignNameTaken, nextUniqueCampaignName } from "../app/campaignName.js";
import { DEFAULT_DIRECT_PORT, directNetworkProblem, type HostNetwork } from "../app/HostNetwork.js";
import { getPlayerDisplayName, listSavedCampaigns } from "../campaigns.js";
import { GameplayConfigService } from "../gameplay/GameplayConfigService.js";
import { expandedMapsPatch } from "../app/expandedMapsPatch.js";
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import {
  LocalLobbyDraft,
  useLobbyDraft,
  type LobbyDraftSnapshot,
} from "../app/LocalLobbyDraft.js";
import { useIsHost, usePlay } from "../app/AppSession.js";
import { PLAY_LABELS, type Play } from "@shared/game/play.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import { useCardTransit } from "../ui/CardBurst.js";
import { ExportIcon, ImportIcon, UserRoundIcon } from "../ui/icons";
import { playClickSound, playHoverSound } from "../ui/sounds";
import {
  SettingsViewMapper,
  type SettingsFieldErrors,
} from "./model/SettingsViewMapper.js";
import "../ui/menuMotion.css";
import {
  catalogFocusForMods,
  CatalogDetail,
  CatalogPicker,
  type ModsLockedReason,
} from "../mods/settings/CatalogPicker.js";
import type { ModSyncCount } from "../mods/settings/ModSettingsViewMapper.js";
import { campaignMods, catalogModKey, useModCatalogs, type ModCatalog } from "../mods/catalog/ModCatalogStore.js";
import { useInstalledLibrary, useIsCosmeticMod } from "../mods/container/hooks.js";
import { PickedCollection, usePickedCollectionId } from "../mods/catalog/PickedCollection.js";
import { defaultCatalog } from "../mods/defaultCollectionDraft.js";
import type { ServerModEntry } from "../mods/types.js";
import { CostsModal } from "./CostsModal.js";
import { PackSizesModal } from "./PackSizesModal.js";
import { StartingKitModal } from "./StartingKitModal.js";
import { DirectReach, type DirectReachProbe } from "../app/DirectReach.js";
import "./CampaignSettingsScreen.css";

export type SettingsMode = "create" | "edit";

type CampaignSettingsScreenProps = {
  mode: SettingsMode;
  campaignName: string;
  play?: Play;
  crumbs?: readonly string[];
  onBack: () => void;
  onConfirm: (campaignName: string) => void;
  /** Name of the campaign the host just closed in the lobby (create mode only). */
  closedCampaignName?: string;
  /** The campaign's current mod list. */
  mods?: readonly ServerModEntry[];
  /** Players fully synced, shown in the collection detail (lobby only). */
  modSyncSummary?: ModSyncCount;
  modsEditable?: boolean;
  modsLockedReason?: ModsLockedReason;
  /** Applies a catalog to the campaign; null clears the mod list. */
  onApplyCatalog?: (catalog: ModCatalog | null) => void;
  /** Bumped by the parent to switch to the Mods section (e.g. from the IOI warning). */
  openModsRequest?: number;
  /** Re-hosting an existing campaign: only hosting options (password, EOS vs Direct) are editable. */
  hostingOnly?: boolean;
};

type GroupId = "campaign" | "economy" | "forces" | "turns" | "mods";

// Formats turn timer seconds (30..300) into compact seconds or minutes text.
function formatTurnTimer(seconds: number): string {
  const clamped = Math.min(300, Math.max(30, Math.round(seconds)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  if (mins === 0) return `${secs} s`;
  if (secs === 0) return `${mins} min`;
  return `${mins}m ${secs}s`;
}
// Stepper order (user 2026-12-09): Off, Fill to mode, Balance teams, Fill to max.
const BOT_FILL_OPTIONS = [
  { id: "off", label: "Off", botFillTeams: false, botFillCapacity: false, battleSize: undefined },
  { id: "mode", label: "Fill to mode", botFillTeams: false, botFillCapacity: true, battleSize: "vanilla" },
  { id: "balance", label: "Balance teams", botFillTeams: true, botFillCapacity: false, battleSize: undefined },
  { id: "max", label: "Fill to max", botFillTeams: false, botFillCapacity: true, battleSize: "custom" },
] as const;

// Index of the bot fill option the settings hold.
function botFillIndexOf(settings: { botFillTeams: boolean; botFillCapacity: boolean; battleSize: BattleSize }): number {
  if (settings.botFillCapacity) return settings.battleSize === "vanilla" ? 1 : 3;
  return settings.botFillTeams ? 2 : 0;
}
const CATEGORY_LABEL = {
  reinforcement: "Reinforcements",
  vehicle: "Vehicles",
  hero: "Heroes",
} as const;

const PREVIEW_GROUP = import.meta.env.DEV
  ? new URLSearchParams(window.location.search).get("group")
  : null;

type Help = {
  title: string;
  body?: string;
  options?: [string, string][];
  facts?: [string, string][];
};

const CAMPAIGN_GROUPS: { id: GroupId; label: string }[] = [
  { id: "campaign", label: "Match" },
  { id: "mods", label: "Mods" },
];

const GAMEPLAY_GROUPS: { id: GroupId; label: string }[] = [
  { id: "economy", label: "Economy" },
  { id: "forces", label: "Forces" },
  { id: "turns", label: "Turns" },
];

// First focused row of each group.
const GROUP_FOCUS: Record<GroupId, string> = {
  campaign: "name",
  economy: "startCredits",
  forces: "startingKit",
  turns: "maxShips",
  mods: "requireMods",
};

// First focused row where a running campaign hides the usual one.
const RUNNING_FOCUS: Partial<Record<GroupId, string>> = {
  economy: "lossReward",
  forces: "comebackAfterLosses",
  turns: "respawnTurns",
};

const HELP: Record<string, Help> = {
  name: {
    title: "Campaign name",
    facts: [["Default", "New campaign"]],
  },
  savedName: {
    title: "Campaign name",
    body: "Set when the campaign was created.",
  },
  preset: {
    title: "Preset",
    body: "The two factions at war. Cross-era matchups need cross-era battles on.",
    options: [
      ["Rebels vs Empire", "Original trilogy."],
      ["Republic vs Separatists", "Prequel era."],
      ["Resistance vs First Order", "Sequel era."],
      ["Empire vs Separatists", "Cross-era."],
    ],
  },
  expandedMaps: {
    title: "Cross-era battles",
    body: "Allows cross-era matchups and non-vanilla faction combos on any world; requires Instant Online Improvements.",
    facts: [["Default", "Off"]],
  },
  galaxy: {
    title: "Galaxy",
    body: "Galaxy map layout, or import a custom .galaxy.json.",
    facts: [["Default", "Classic"]],
  },
  lateJoin: {
    title: "Late joiners",
    body: "The side a player gets when they join after the campaign started.",
    options: [
      ["Auto balance", "The smaller side. They cannot switch."],
      ["Player chooses", "They pick a side in the lobby before they join."],
    ],
    facts: [["Default", "Auto balance"]],
  },
  maxPlayers: {
    title: "Max players",
    body: "Player cap for the lobby. Fill to max fills battles with bots up to this count.",
    facts: [
      ["Default", "64"],
      ["Range", "2 – 64"],
    ],
  },
  battleSize: {
    title: "Battle size",
    body: "How many fight in each battle.",
    options: [
      ["Vanilla", "Each mode's own size: 8 in Heroes Versus Villains, 40 in Supremacy."],
      ["Custom", "The same count in every mode."],
    ],
    facts: [["Default", "Vanilla"]],
  },
  battlePlayers: {
    title: "Players",
    body: "Players in every battle, bots included. Overrides each mode's own size.",
    facts: [
      ["Default", "64"],
      ["Range", "2 – 64"],
    ],
  },
  allowAiReinforcements: {
    title: "Bots use reinforcements",
    body: "Bots on human teams get their own reinforcements and vehicles stock.",
    options: [
      ["On", "Bots spawn from their own reinforcements and vehicles pool."],
      ["Off", "Bots spawn as standard troopers only."],
    ],
    facts: [["Default", "Off"]],
  },
  botFill: {
    title: "Bot fill",
    body: "How bots fill empty player slots in battle.",
    options: [
      ["Off", "Real players only."],
      ["Fill to mode", "Fill both sides to the mode's own size. Past it, bots only even the sides."],
      ["Balance teams", "Fill smaller side to match larger."],
      ["Fill to max", "Fill both sides to max players in every mode, whether the mode is 8v8, 20v20 or any other size."],
    ],
    facts: [["Default", "Fill to mode"]],
  },
  enemyBotAim: {
    title: "Enemy bot aim",
    body: botAimHelp("How well the enemy's bots shoot."),
  },
  aiIncome: {
    title: "AI income",
    body: "Multiplies the credits the AI earns. It needs to be high: the AI will lose most battles, which earns it less, and without a boost it can't afford anything.",
    facts: [
      ["Default", incomeLabel(AI_INCOME.default)],
      ["Range", `${incomeLabel(AI_INCOME.min)} – ${incomeLabel(AI_INCOME.max)}`],
    ],
  },
  password: {
    title: "Join password",
    body: "Optional lobby join password.",
    facts: [["Default", "None"]],
  },
  connection: {
    title: "Connection",
    body: "How players reach this campaign.",
    options: [
      ["EOS relay", "Through Epic's relays. Your IP stays hidden."],
      ["Direct", "Players connect to this PC's own addresses. The router opens the port when it allows UPnP."],
    ],
    facts: [["Default", "EOS relay"]],
  },
  public: {
    title: "Public",
    body: "Lists this campaign in the lobby browser. Anyone can find it and join; set a join password to choose who.",
    facts: [["Default", "Off"]],
  },
  directPort: {
    title: "Port",
    body: "Port players connect to. The router opens it when it allows UPnP; otherwise forward it to this PC.",
    facts: [
      ["Default", String(DEFAULT_DIRECT_PORT)],
      ["Range", "1024 – 65535"],
    ],
  },
  winCondition: {
    title: "Win condition",
    body: "How a side wins the campaign.",
    options: [
      ["All planets", "Capture every world."],
      ["Capital", "Capture the enemy capital."],
    ],
    facts: [["Default", "All planets"]],
  },
  comebackAfterLosses: {
    title: "Comeback after",
    body: "A side that loses this many battles in a row, attacks or defences, fights with the top gun tier and one of every hero each battle until it wins again. Heroes it owns are spent first; the comeback ones never are.",
    facts: [
      ["Default", "4 losses"],
      ["Range", "Off – 10 losses"],
    ],
  },
  maxShips: {
    title: "Max fleets per side",
    body: "How many fleets each side can field at once.",
    facts: [
      ["Default", "3"],
      ["Range", "1 – 16"],
    ],
  },
  respawnTurns: {
    title: "Respawn wait",
    body: "Turns a side waits for a new fleet after losing its last one. The waiting fleet cannot move; buying still works.",
    facts: [
      ["Default", "1 turn"],
      ["Range", "At once – 3 turns"],
    ],
  },
  turnMinutes: {
    title: "Turn timer",
    body: "How long a commander has to move each turn.",
    facts: [["Range", "30 s – 5 min"]],
  },

  startCredits: {
    title: "Starting credits",
    body: "Each side’s opening credits.",
    facts: [["Default", "0"]],
  },
  lossReward: {
    title: "Loss reward",
    body: "Share of the capture payout a side earns when it loses a battle, attacking or defending.",
    facts: [["Default", "40%"]],
  },
  defendReward: {
    title: "Defence reward",
    body: "Share of the capture payout a side earns for holding its own world against a ground or space attack. The planet's multiplier and battle income count. Losing it pays the loss reward instead.",
    facts: [["Default", "70%"]],
  },
  conquerPercent: {
    title: "Neutral capture",
    body: "Credits a side earns when it takes a neutral world, as a share of the capture reward. The planet's multiplier and bonuses don't apply.",
    facts: [["Default", "50%"]],
  },
  priceMultiplier: {
    title: "Price multiplier",
    body: "Multiplies every unit, upgrade, and fleet price at once. Payouts don't change.",
    facts: [
      ["Default", "1.00×"],
      ["Range", "0.25× – 4.00×"],
    ],
  },
  costs: {
    title: "Costs",
    body: "Unit prices, fleet cost, and upgrade tiers.",
  },
  shopEnabled: {
    title: "Shop",
    body: "Off removes the shop. Battles then run as the unmodded game: no reinforcement, hero, gun, or star card limits.",
    facts: [["Default", "On"]],
  },
  gameplayImport: {
    title: "Import gameplay",
    body: "Load gameplay rules from gameplay.json.",
    facts: [["Format", "gameplay.json"]],
  },
  gameplayExport: {
    title: "Export gameplay",
    body: "Save gameplay rules to gameplay.json.",
    facts: [["Format", "gameplay.json"]],
  },
  mode: {
    title: "Purchase mode",
    body: "How purchased units behave in the shop.",
    options: [
      ["Shared stock", "Shared pool of spawns spent in battle."],
      ["Permanent unlock", "Buy once for unlimited team spawns."],
    ],
    facts: [["Default", "Shared stock"]],
  },
  startingKit: {
    title: "Starting kit",
    body: "Starting units and upgrade levels for each faction.",
  },
  packSizes: {
    title: "Pack sizes",
    body: "How many reinforcements or vehicles one shop purchase adds. Packs grow with the number of players per side.",
    facts: [["Default", "4 / 6 / 10 / 12 reinforcements"]],
  },
  shipCost: {
    title: "Fleet cost",
    body: "Fleet price in units. One unit is the credits paid for a capture.",
    facts: [["Default", "1.5 units"]],
  },
  itemCost: {
    title: "Unit cost",
    body: "Shop price per unit purchase, in capture units.",
    facts: [["Unit", "1 = capture"]],
  },
  tierCost: {
    title: "Upgrade price",
    body: "Price of an upgrade tier, in capture units.",
    facts: [["Unit", "1 = capture"]],
  },
  requireMods: {
    title: "Campaign mods",
    body: "Collection loaded by every player. Gameplay and map mods sync; cosmetics stay local.",
  },
  immunityTurns: {
    title: "Commander immunity",
    body: "Turns a newly elected commander cannot be recalled.",
    facts: [["Default", "2"]],
  },
  callCooldownTurns: {
    title: "Election cooldown",
    body: "Turns before a new petition can be called after one fails.",
    facts: [["Default", "1"]],
  },
  ballotSeconds: {
    title: "Ballot length",
    body: "How long voting stays open. A petition can only be called while the turn timer has this plus 10 seconds left.",
    facts: [
      ["Default", "30 s"],
      ["Range", "10 – 120 s"],
    ],
  },
  quorumPercent: {
    title: "Quorum",
    body: "Share of a side's connected players needed to open a commander ballot (at least 2) and then to vote in it. Too few votes and the commander stays.",
    facts: [
      ["Default", "40%"],
      ["Range", "0 – 100%"],
    ],
  },
};

/** Help that reads differently in co-op: one team fills half the lobby, and bot fill cannot be Off. */
const COOP_HELP: Record<string, Help> = {
  maxPlayers: {
    ...HELP.maxPlayers!,
    body: "Player cap across both sides, so your team holds half. Fill to max fills battles with bots up to this count.",
  },
  botFill: { ...HELP.botFill!, options: HELP.botFill!.options!.filter(([name]) => name !== "Off") },
};

/** Help that differs when an AI side plays (singleplayer and co-op), where each team's bots aim apart. */
const AI_OPPONENT_HELP: Record<string, Help> = {
  botAim: { title: "Team bot aim", body: botAimHelp("How well the bots on your team shoot.") },
};

// The bot aim help: what it sets, then where the slider's named values sit.
function botAimHelp(subject: string): string {
  return `${subject} The base game's bots are just above Bad, and Kyber's default is the middle.`;
}

// BF II Options screen for a new host or an in-lobby edit.
export function CampaignSettingsScreen({
  mode,
  campaignName: _campaignName,
  play: playProp,
  crumbs: crumbsProp,
  onBack,
  onConfirm,
  closedCampaignName,
  mods: modsProp,
  modSyncSummary,
  modsEditable: modsEditableProp,
  modsLockedReason,
  onApplyCatalog,
  openModsRequest = 0,
  hostingOnly = false,
}: CampaignSettingsScreenProps) {
  const mapper = SettingsViewMapper.instance;
  const view = useCampaignView();
  const session = useConquestSession();
  const { isHost: seatIsHost, localPlayer } = useConquestStatus();
  const sessionPlay = usePlay();
  const devSp =
    import.meta.env.DEV &&
    new URLSearchParams(window.location.search).has("sp");
  const play: Play = playProp ?? (devSp ? "singleplayer" : sessionPlay);
  const isSingleplayer = play === "singleplayer";
  const isCoop = play === "coop";
  const hasAiOpponent = isSingleplayer || isCoop;
  // Co-op's AI side has no players, so its bot fill cannot be Off.
  const firstBotFill = isCoop ? 1 : 0;
  const draft = useLobbyDraft();
  const direct = draft.network.mode === "direct" ? draft.network : null;
  const directProblem = direct ? directNetworkProblem(direct) : null;
  const reach = useDirectReachProbe(direct !== null);
  const lastDirect = useRef<Extract<HostNetwork, { mode: "direct" }>>({
    mode: "direct",
    port: DEFAULT_DIRECT_PORT,
  });
  const catalogVersion = useSyncExternalStore(
    (listener) => ShippedCatalog.instance.subscribe(listener),
    () => ShippedCatalog.instance.getVersion(),
    () => ShippedCatalog.instance.getVersion(),
  );
  void catalogVersion;
  useEffect(() => {
    void ShippedCatalog.instance.ensureUserGalaxiesLoaded();
  }, []);
  const galaxies = ShippedCatalog.instance.listGalaxies();
  const matchupPresets = LocalLobbyDraft.instance.matchupPresets();
  const isHostRole = useIsHost();

  // After the start the matchup, galaxy, starting setup, purchase rules, shop and fleet cap are locked, and their rows are
  // hidden (server `only_live_fields_changed`).
  const running = mode === "edit" && view !== undefined && view.phase !== "lobby";
  const live = (view?.phase === "lobby" || running) && session && seatIsHost && isHostRole;
  const settings = live ? view!.settings : draft;

  const { backThen } = useCardTransit();
  const catalogs = useModCatalogs();
  const isCosmetic = useIsCosmeticMod();
  const librarySnapshot = useInstalledLibrary();
  const installedMods = useMemo(
    () => (librarySnapshot ? new Set(librarySnapshot.map(catalogModKey)) : undefined),
    [librarySnapshot],
  );
  const pickedId = usePickedCollectionId();
  // Without a wrapper (dev preview) the picker keeps its own selection.
  const [localMods, setLocalMods] = useState<readonly ServerModEntry[]>([]);
  const mods = modsProp ?? localMods;
  // The pick is this player's own list; only its synced part goes to the campaign.
  const applyCatalog = (catalog: ModCatalog | null) => {
    PickedCollection.instance.set(catalog?.id ?? null);
    if (onApplyCatalog) onApplyCatalog(catalog);
    else setLocalMods(campaignMods(catalog?.mods ?? [], isCosmetic));
  };
  const modsEditable = modsEditableProp ?? (modsLockedReason === undefined);

  const isPreviewGroup = (v: string | null): v is GroupId =>
    v === "campaign" ||
    v === "economy" ||
    v === "forces" ||
    v === "turns" ||
    v === "mods";
  // A running campaign has no Mods section, and each section starts on its first editable row.
  const focusOf = running ? { ...GROUP_FOCUS, ...RUNNING_FOCUS } : GROUP_FOCUS;
  const initialGroup: GroupId =
    !hostingOnly && isPreviewGroup(PREVIEW_GROUP) && !(running && PREVIEW_GROUP === "mods") ? PREVIEW_GROUP : "campaign";
  const [group, setGroup] = useState<GroupId>(initialGroup);
  const [focus, setFocus] = useState(() =>
    hostingOnly
      ? "connection"
      : initialGroup === "mods"
        ? catalogFocusForMods(mods, catalogs, pickedId, isCosmetic)
        : focusOf[initialGroup],
  );
  // Switches to the Mods section each time the parent bumps the request.
  useEffect(() => {
    if (openModsRequest === 0) return;
    setGroup("mods");
    setFocus(catalogFocusForMods(mods, catalogs, pickedId, isCosmetic));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request switches sections
  }, [openModsRequest]);
  const fileInput = useRef<HTMLInputElement>(null);
  const galaxyFileInput = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | undefined>();
  const [galaxyError, setGalaxyError] = useState<string | undefined>();
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<SettingsFieldErrors>({});
  const [startingKitOpen, setStartingKitOpen] = useState(false);
  const [costsOpen, setCostsOpen] = useState(false);
  const [packsOpen, setPacksOpen] = useState(false);

  // Saved names that block a new campaign; the campaign just closed in the lobby does not block itself.
  const existingSaveNames = useMemo(
    () =>
      mode === "create"
        ? listSavedCampaigns()
            .map((s) => s.name)
            .filter((name) => name !== closedCampaignName)
        : [],
    [mode, closedCampaignName],
  );
  const trimmedName = settings.name.trim();
  const nameUniqueError =
    mode === "create" && !hostingOnly
      ? !trimmedName
        ? "Campaign name is required."
        : isCampaignNameTaken(trimmedName, existingSaveNames)
          ? "A campaign with this name already exists."
          : undefined
      : undefined;

  const sideAName = live && view ? view.factions.a.name : mapper.factionLabel(settings.factions.a);
  const sideBName = live && view ? view.factions.b.name : mapper.factionLabel(settings.factions.b);
  const presetLabel = mapper.matchupPresetLabel(settings.factions);
  const pickablePresets = settings.expandedMaps ? matchupPresets : matchupPresets.filter((preset) => preset.sameEra);
  const matchupCoverageErrors = useMemo(
    () =>
      ShippedCatalog.instance.validateMatchupCoverage(
        settings.galaxyId,
        settings.factions.a,
        settings.factions.b,
        isSingleplayer,
        !settings.expandedMaps,
      ),
    [settings.galaxyId, settings.factions.a, settings.factions.b, isSingleplayer, settings.expandedMaps],
  );
  const matchupError =
    matchupCoverageErrors[0] ?? fieldErrors.matchup ?? fieldErrors.factions;

  const selectedGalaxy = galaxies.find((g) => g.id === settings.galaxyId);
  const supportsCapitals = selectedGalaxy?.supportsCapitals === true;
  const galaxyLabel = useMemo(() => {
    if (selectedGalaxy) {
      return mapper.galaxyPickerLabel(selectedGalaxy.name, selectedGalaxy.planetCount);
    }
    return settings.galaxyId;
  }, [selectedGalaxy, settings.galaxyId, mapper]);

  // The two bot aim sliders are named for the players' and enemy's teams against the AI, else for each faction.
  const firstAimLabel = hasAiOpponent ? "Team bot aim" : mapper.factionBotAimLabel(settings.factions.a);
  const secondAimLabel = hasAiOpponent ? "Enemy bot aim" : mapper.factionBotAimLabel(settings.factions.b);
  const pvpHelp: Record<string, Help> = {
    botAim: { title: firstAimLabel, body: botAimHelp(`How well the ${sideAName} bots shoot.`) },
    enemyBotAim: { title: secondAimLabel, body: botAimHelp(`How well the ${sideBName} bots shoot.`) },
  };
  const catalogFocused = group === "mods" && focus.startsWith("cat:");
  const baseHelp =
    (isCoop ? COOP_HELP[focus] : undefined) ?? (hasAiOpponent ? AI_OPPONENT_HELP[focus] : pvpHelp[focus]) ?? HELP[focus] ?? HELP[focus.split(":")[0]] ?? HELP.maxPlayers;
  const help =
    focus === "connection" && direct ? { ...baseHelp, facts: [...(baseHelp.facts ?? []), ...(reachFacts(reach) ?? [])] } : baseHelp;
  const gp = settings.gameplay;
  const sides = [
    { key: "a" as const, faction: { id: settings.factions.a, name: sideAName } },
    { key: "b" as const, faction: { id: settings.factions.b, name: sideBName } },
  ];
  const botFillIndex = botFillIndexOf(settings);

  // Moves the bot fill stepper by one option.
  function stepBotFill(delta: number) {
    const next = BOT_FILL_OPTIONS[Math.min(BOT_FILL_OPTIONS.length - 1, Math.max(firstBotFill, botFillIndex + delta))]!;
    applyPatch({
      botFillTeams: next.botFillTeams,
      botFillCapacity: next.botFillCapacity,
      ...(next.battleSize ? { battleSize: next.battleSize } : {}),
    });
  }

  const playersSlider = (
    <Slider
      min={PLAYER_RANGE.min}
      max={PLAYER_RANGE.max}
      step={PLAYER_RANGE.step}
      value={snapPlayerCap(settings.maxPlayers)}
      onChange={(v) => applyPatch({ maxPlayers: v })}
    />
  );

  const nameRow = (
    <SettingRow id="name" label="Campaign name" focus={focus} onFocus={focusRow} error={nameUniqueError ?? fieldErrors.name}>
      <label className="cs-tx">
        <input
          value={settings.name}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => applyPatch({ name: event.target.value })}
          onFocus={() => focusRow("name")}
        />
      </label>
    </SettingRow>
  );

  // Singleplayer battle size, with the player count when custom.
  const battleSizeRows = (
    <>
      <SettingRow id="battleSize" label="Battle size" focus={focus} onFocus={focusRow}>
        <Segment
          value={settings.battleSize}
          options={[
            { id: "vanilla", label: "Vanilla" },
            { id: "custom", label: "Custom" },
          ]}
          onChange={(v) => applyPatch({ battleSize: v })}
        />
      </SettingRow>
      <CollapsibleRows open={settings.battleSize === "custom"}>
        <SettingRow id="battlePlayers" label="Players" focus={focus} onFocus={focusRow} error={fieldErrors.maxPlayers}>
          {playersSlider}
        </SettingRow>
      </CollapsibleRows>
    </>
  );

  // Price multiplier and per-faction costs.
  const pricingRows = (
    <>
      <div className="cs-sec">Pricing</div>
      <SettingRow id="priceMultiplier" label="Price multiplier" focus={focus} onFocus={focusRow}>
        <Slider
          min={25}
          max={400}
          step={5}
          value={Math.round(gp.priceMultiplier * 100)}
          valueLabel={`${gp.priceMultiplier.toFixed(2)}×`}
          onChange={(v) => applyGameplay({ priceMultiplier: v / 100 })}
        />
      </SettingRow>
      <SettingRow id="costs" label="Costs" focus={focus} onFocus={focusRow}>
        <Picker value="Configure" onClick={() => setCostsOpen(true)} />
      </SettingRow>
    </>
  );

  // What the AI earns; singleplayer and co-op only.
  const aiIncomeRow = (
    <SettingRow id="aiIncome" label="AI income" focus={focus} onFocus={focusRow} error={fieldErrors.aiIncomePercent}>
      <Slider
        min={AI_INCOME.min}
        max={AI_INCOME.max}
        step={AI_INCOME.step}
        value={settings.aiIncomePercent}
        valueLabel={incomeLabel(settings.aiIncomePercent)}
        onChange={(aiIncomePercent) => applyPatch({ aiIncomePercent })}
      />
    </SettingRow>
  );

  // A bot aim for each team.
  const botAimRows = (
    <>
      <SettingRow id="botAim" label={firstAimLabel} focus={focus} onFocus={focusRow} error={fieldErrors.botAim} tall>
        <BotAimSlider label={firstAimLabel} aim={settings.botAim} onChange={(botAim) => applyPatch({ botAim })} />
      </SettingRow>
      <SettingRow id="enemyBotAim" label={secondAimLabel} focus={focus} onFocus={focusRow} error={fieldErrors.enemyBotAim} tall>
        <BotAimSlider label={secondAimLabel} aim={settings.enemyBotAim} onChange={(enemyBotAim) => applyPatch({ enemyBotAim })} />
      </SettingRow>
    </>
  );

  // Multiplayer bot fill and how those bots play; co-op adds what its AI side earns.
  const teamBotRows = (
    <>
      <SettingRow id="botFill" label="Bot fill" focus={focus} onFocus={focusRow}>
        <Stepper
          value={BOT_FILL_OPTIONS[botFillIndex]!.label}
          prevDisabled={botFillIndex <= firstBotFill}
          nextDisabled={botFillIndex >= BOT_FILL_OPTIONS.length - 1}
          onPrev={() => stepBotFill(-1)}
          onNext={() => stepBotFill(1)}
        />
      </SettingRow>
      <CollapsibleRows open={botFillIndex !== 0}>
        <SettingRow id="allowAiReinforcements" label="Bots use reinforcements" focus={focus} onFocus={focusRow}>
          <Segment
            value={settings.allowAiReinforcements ? "on" : "off"}
            options={[
              { id: "off", label: "Off" },
              { id: "on", label: "On" },
            ]}
            onChange={(v) => applyPatch({ allowAiReinforcements: v === "on" })}
          />
        </SettingRow>
        {botAimRows}
      </CollapsibleRows>
      {isCoop ? aiIncomeRow : null}
    </>
  );

  // Multiplayer lobby size and, in PvP, where late joiners go (co-op has one team to join).
  const lobbyRows = (
    <>
      <SettingRow id="maxPlayers" label="Max players" focus={focus} onFocus={focusRow} error={fieldErrors.maxPlayers}>
        {playersSlider}
      </SettingRow>
      {isCoop ? null : (
        <SettingRow id="lateJoin" label="Late joiners" focus={focus} onFocus={focusRow}>
          <Segment
            value={settings.lateJoin}
            options={[
              { id: "auto-balance", label: "Auto balance" },
              { id: "player-chooses", label: "Player chooses" },
            ]}
            onChange={(v) => applyPatch({ lateJoin: v })}
          />
        </SettingRow>
      )}
    </>
  );

  // Sets a loadout patch for one side.
  function applyLoadout(side: "a" | "b", patch: Record<string, unknown>) {
    applyGameplay({ loadout: { [side]: patch } });
  }

  // Reads a file chosen for gameplay config import.
  async function importFile(file: File | undefined) {
    if (!file) return;
    const parsed = GameplayConfigService.instance.parseJson(await file.text());
    if (parsed.isErr) {
      setFileError(`${parsed.error[0]?.path}: ${parsed.error[0]?.message}`);
      return;
    }
    setFileError(undefined);
    applyPatch({ gameplay: parsed.value });
  }

  // Downloads the current gameplay config as JSON.
  function exportFile() {
    const blob = new Blob([GameplayConfigService.instance.stringify(gp)], {
      type: "application/json",
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "gameplay.json";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  // Validates and saves an imported .galaxy.json config and selects it.
  async function importGalaxyFile(file: File | undefined) {
    if (!file) return;
    const result = await ShippedCatalog.instance.importGalaxyJson(await file.text());
    if (!result.ok) {
      setGalaxyError(result.error);
      return;
    }
    setGalaxyError(undefined);
    const winCondition = mapper.gatedWinCondition(
      settings.winCondition,
      result.galaxy.supportsCapitals,
    );
    applyPatch(
      winCondition === settings.winCondition
        ? { galaxyId: result.galaxy.id }
        : { galaxyId: result.galaxy.id, winCondition },
    );
  }
  const modCount = mods.length;
  const crumbs = crumbsProp ?? (
    mode === "create"
      ? isSingleplayer
        ? ["Play", "Singleplayer", "New"]
        : ["Play", "Multiplayer", PLAY_LABELS[play], "New"]
      : ["Lobby"]
  );
  const displayName = localPlayer?.name ?? getPlayerDisplayName();

  // Focuses a row and plays the hover one-shot.
  function focusRow(id: string) {
    setFocus(id);
  }

  // Cycles a list left or right.
  function step<T>(list: readonly T[], index: number, dir: -1 | 1) {
    return (index + dir + list.length) % list.length;
  }

  type SettingsPatch = Partial<Omit<CampaignSettings, "gameplay" | "factions">> & {
    factions?: Partial<CampaignSettings["factions"]>;
    gameplay?: unknown;
  };

  // Applies a validated settings patch locally or via editSettings (allowing matchup inspection with inline coverage errors).
  function applyPatch(patch: SettingsPatch) {
    const flat: Record<string, unknown> = { ...patch };
    const errors = mapper.validatePatch(settings, flat, isSingleplayer);
    const { matchup: _coverage, ...blockingErrors } = errors;
    setFieldErrors(errors);
    if (Object.keys(blockingErrors).length > 0) return;
    if (live && session) {
      void session.commands.editSettings(flat);
      return;
    }
    LocalLobbyDraft.instance.patch(patch as Partial<LobbyDraftSnapshot>);
  }



  // Nested gameplay field patch used by the existing settings rows.
  function applyGameplay(patch: Record<string, unknown>) {
    applyPatch({ gameplay: patch });
  }

  // Updates host-only draft fields outside CampaignSettings.
  function applyDraftExtra(patch: { joinPassword?: string }) {
    LocalLobbyDraft.instance.patch(patch);
  }

  // Switches between EOS relay and Direct, keeping the last direct port.
  function applyConnection(choice: HostNetwork["mode"]) {
    if (draft.network.mode === "direct") lastDirect.current = draft.network;
    LocalLobbyDraft.instance.patch({
      network: choice === "eos" ? { mode: "eos" } : lastDirect.current,
    });
  }

  // Edits the direct port.
  function applyDirect(patch: { port: number }) {
    if (draft.network.mode !== "direct") return;
    LocalLobbyDraft.instance.patch({ network: { ...draft.network, ...patch } });
  }

  // Steps galaxy id through the loaded catalog.
  function stepGalaxy(dir: -1 | 1) {
    if (galaxies.length === 0) return;
    const idx = galaxies.findIndex((g) => g.id === settings.galaxyId);
    const next = galaxies[step(galaxies, idx < 0 ? 0 : idx, dir)];
    if (!next) return;
    const winCondition = mapper.gatedWinCondition(
      settings.winCondition,
      next.supportsCapitals,
    );
    applyPatch(
      winCondition === settings.winCondition
        ? { galaxyId: next.id }
        : { galaxyId: next.id, winCondition },
    );
  }

  // Steps through the presets this campaign may pick (same-era only with cross-era battles off).
  function stepPreset(dir: -1 | 1) {
    if (pickablePresets.length === 0) return;
    const active = ShippedCatalog.instance.findPresetForPair(
      settings.factions.a,
      settings.factions.b,
    );
    const idx = active ? pickablePresets.findIndex((p) => p.id === active.id) : -1;
    const next = pickablePresets[step(pickablePresets, idx < 0 ? 0 : idx, dir)];
    if (next) {
      applyPatch({
        factions: { a: next.factions.a.id, b: next.factions.b.id },
      });
    }
  }

  // Turns cross-era battles on or off; turning it off with a cross-era matchup moves to a same-era preset.
  function setExpandedMaps(on: boolean) {
    applyPatch(expandedMapsPatch(settings.factions, on));
  }

  const winOptions = mapper.winConditionOptions();
  const winIndex = winOptions.indexOf(settings.winCondition);
  // Steps win condition, skipping capital on maps that have none.
  function stepWin(dir: -1 | 1) {
    const options = supportsCapitals
      ? winOptions
      : winOptions.filter((id) => id !== "capital");
    const idx = options.indexOf(settings.winCondition);
    const next = options[step(options, idx < 0 ? 0 : idx, dir)];
    if (next && next !== settings.winCondition) applyPatch({ winCondition: next });
  }

  // Renders one tab pane for PaneTransit so outgoing tabs keep their content during slide-out.
  function renderGroup(pane: GroupId) {
    if (pane === "campaign") {
      if (hostingOnly) {
        return (
          <>
            <div className="cs-sec">Hosting</div>
            <SettingRow id="savedName" label="Campaign name" focus={focus} onFocus={focusRow}>
              <b className="cs-ctl cs-ro">{settings.name}</b>
            </SettingRow>
            <SettingRow id="password" label="Join password" focus={focus} onFocus={focusRow}>
              <label className="cs-tx">
                <input
                  type={showPassword ? "text" : "password"}
                  value={draft.joinPassword ?? ""}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => applyDraftExtra({ joinPassword: event.target.value })}
                  onFocus={() => focusRow("password")}
                />
                <button
                  type="button"
                  className="cs-eye"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    setShowPassword((on) => !on);
                  }}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </label>
            </SettingRow>
            <SettingRow id="connection" label="Connection" focus={focus} onFocus={focusRow}>
              <Segment
                value={draft.network.mode}
                options={[
                  { id: "eos", label: "EOS relay" },
                  { id: "direct", label: "Direct" },
                ]}
                onChange={applyConnection}
              />
            </SettingRow>
            <CollapsibleRows open={draft.network.mode === "eos"}>
              <SettingRow id="public" label="Public" focus={focus} onFocus={focusRow}>
                <Segment
                  value={draft.network.mode === "eos" && draft.network.public ? "on" : "off"}
                  options={[
                    { id: "off", label: "Off" },
                    { id: "on", label: "On" },
                  ]}
                  onChange={(choice) => LocalLobbyDraft.instance.patch({ network: { mode: "eos", public: choice === "on" } })}
                />
              </SettingRow>
            </CollapsibleRows>
            <CollapsibleRows open={direct !== null}>
              <SettingRow id="directPort" label="Port" focus={focus} onFocus={focusRow} error={directProblem ?? undefined}>
                <NumberField
                  value={direct?.port ?? DEFAULT_DIRECT_PORT}
                  onCommit={(port) => applyDirect({ port: Math.round(port) })}
                />
              </SettingRow>
            </CollapsibleRows>
          </>
        );
      }
      if (running) {
        return (
          <>
            <div className="cs-sec">General</div>
            {nameRow}
            <div className="cs-sec">Bots</div>
            {isSingleplayer ? (
              <>
                {botAimRows}
                {aiIncomeRow}
                {battleSizeRows}
              </>
            ) : (
              <>
                {teamBotRows}
                <div className="cs-sec">Lobby</div>
                {lobbyRows}
              </>
            )}
          </>
        );
      }
      return (
        <>
          <div className="cs-sec">General</div>
          {nameRow}
          <div className="cs-sec">Matchup</div>
          <SettingRow id="preset" label="Preset" focus={focus} onFocus={focusRow} error={matchupError}>
            <Stepper
              value={presetLabel}
              onPrev={() => stepPreset(-1)}
              onNext={() => stepPreset(1)}
            />
          </SettingRow>
          <SettingRow id="expandedMaps" label="Cross-era battles" focus={focus} onFocus={focusRow}>
            <Segment
              value={settings.expandedMaps ? "on" : "off"}
              options={[
                { id: "off", label: "Off" },
                { id: "on", label: "On" },
              ]}
              onChange={(v) => setExpandedMaps(v === "on")}
            />
          </SettingRow>
          <div className="cs-sec">Galaxy</div>
          <SettingRow id="galaxy" label="Galaxy" focus={focus} onFocus={focusRow} error={galaxyError ?? fieldErrors.galaxyId}>
            <div className="cs-galaxy-ctl">
              <Stepper
                value={galaxyLabel}
                onPrev={() => stepGalaxy(-1)}
                onNext={() => stepGalaxy(1)}
              />
              <button
                type="button"
                className="cs-row-ico"
                title="Import galaxy config (.galaxy.json)"
                aria-label="Import galaxy config"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  galaxyFileInput.current?.click();
                }}
              >
                <ImportIcon size={16} />
              </button>
              <input
                ref={galaxyFileInput}
                type="file"
                accept=".json,.galaxy.json,application/json"
                hidden
                onChange={(event) => {
                  void importGalaxyFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </div>
          </SettingRow>
          <SettingRow
            id="winCondition"
            label="Win condition"
            focus={focus}
            onFocus={focusRow}
            error={fieldErrors.winCondition}
            tall={!supportsCapitals}
          >
            <Stepper
              value={mapper.winConditionLabel(settings.winCondition)}
              prevDisabled={!supportsCapitals && winIndex <= 0}
              nextDisabled={!supportsCapitals}
              onPrev={() => stepWin(-1)}
              onNext={() => stepWin(1)}
            />
            {!supportsCapitals ? (
              <small className="cs-era-cap">Map has no capitals</small>
            ) : null}
          </SettingRow>
          <div className="cs-sec">Bots</div>
          {isSingleplayer ? (
            <>
              {botAimRows}
              {aiIncomeRow}
              {battleSizeRows}
            </>
          ) : (
            teamBotRows
          )}
          {!isSingleplayer ? <div className="cs-sec">Lobby</div> : null}
          {!isSingleplayer ? lobbyRows : null}
          {!isSingleplayer ? (
            <SettingRow id="password" label="Join password" focus={focus} onFocus={focusRow}>
              <label className="cs-tx">
                <input
                  type={showPassword ? "text" : "password"}
                  value={draft.joinPassword ?? ""}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) =>
                    applyDraftExtra({ joinPassword: event.target.value })
                  }
                  onFocus={() => focusRow("password")}
                />
                <button
                  type="button"
                  className="cs-eye"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    setShowPassword((on) => !on);
                  }}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </label>
            </SettingRow>
          ) : null}
          {!isSingleplayer && mode === "create" ? (
            <>
              <SettingRow id="connection" label="Connection" focus={focus} onFocus={focusRow}>
                <Segment
                  value={draft.network.mode}
                  options={[
                    { id: "eos", label: "EOS relay" },
                    { id: "direct", label: "Direct" },
                  ]}
                  onChange={applyConnection}
                />
              </SettingRow>
              <CollapsibleRows open={draft.network.mode === "eos"}>
                <SettingRow id="public" label="Public" focus={focus} onFocus={focusRow}>
                  <Segment
                    value={draft.network.mode === "eos" && draft.network.public ? "on" : "off"}
                    options={[
                      { id: "off", label: "Off" },
                      { id: "on", label: "On" },
                    ]}
                    onChange={(choice) => LocalLobbyDraft.instance.patch({ network: { mode: "eos", public: choice === "on" } })}
                  />
                </SettingRow>
              </CollapsibleRows>
              <CollapsibleRows open={direct !== null}>
                <SettingRow id="directPort" label="Port" focus={focus} onFocus={focusRow} error={directProblem ?? undefined}>
                  <NumberField
                    value={direct?.port ?? DEFAULT_DIRECT_PORT}
                    onCommit={(port) => applyDirect({ port: Math.round(port) })}
                  />
                </SettingRow>
              </CollapsibleRows>
            </>
          ) : null}
        </>
      );
    }
    if (pane === "economy") {
      return (
        <>
          <div className="cs-sec">Payouts</div>
          {running ? null : (
            <>
              <SettingRow id="startCredits" label="Starting credits" focus={focus} onFocus={focusRow} error={fieldErrors.startingCredits}>
                <Slider
                  min={0}
                  max={gp.scale * 5}
                  step={Math.max(1, Math.round(gp.scale / 20))}
                  value={Economy.instance.startingCredits(gp)}
                  valueLabel={formatCredits(Economy.instance.startingCredits(gp))}
                  onChange={(v) => applyGameplay({ startingUnits: v / gp.scale })}
                />
              </SettingRow>
            </>
          )}
          <SettingRow id="lossReward" label="Loss reward" focus={focus} onFocus={focusRow}>
            <Slider
              min={0}
              max={100}
              value={Math.round(gp.lossReward * 100)}
              onChange={(v) => applyGameplay({ lossReward: v / 100 })}
              suffix="% of capture"
            />
          </SettingRow>
          <SettingRow id="defendReward" label="Defence reward" focus={focus} onFocus={focusRow}>
            <Slider
              min={0}
              max={100}
              value={Math.round(gp.defendReward * 100)}
              onChange={(v) => applyGameplay({ defendReward: v / 100 })}
              suffix="% of capture"
            />
          </SettingRow>
          <SettingRow id="conquerPercent" label="Neutral capture" focus={focus} onFocus={focusRow}>
            <Slider
              min={0}
              max={100}
              value={Math.round(gp.conquerPercent)}
              onChange={(v) => applyGameplay({ conquerPercent: v })}
              suffix="% of capture"
            />
          </SettingRow>
          {pricingRows}
          {running ? null : (
            <>
              <div className="cs-sec">Shop</div>
              <SettingRow id="shopEnabled" label="Enabled" focus={focus} onFocus={focusRow}>
                <Segment
                  value={settings.shopEnabled ? "on" : "off"}
                  options={[
                    { id: "off", label: "Off" },
                    { id: "on", label: "On" },
                  ]}
                  onChange={(v) => applyPatch({ shopEnabled: v === "on" })}
                />
              </SettingRow>
            </>
          )}
        </>
      );
    }
    if (pane === "forces") {
      return (
        <>
          {running ? null : (
            <>
              <div className="cs-sec">Starting loadout</div>
              <SettingRow id="startingKit" label="Starting kit" focus={focus} onFocus={focusRow}>
                <Picker value="Configure" onClick={() => setStartingKitOpen(true)} />
              </SettingRow>
              <div className="cs-sec">Pack sizes</div>
              <SettingRow id="packSizes" label="Pack sizes by lobby size" focus={focus} onFocus={focusRow}>
                <Picker value="Configure" onClick={() => setPacksOpen(true)} />
              </SettingRow>
              <div className="cs-sec">Purchase modes</div>
              {(["reinforcement", "vehicle", "hero"] as const).map((cat) => (
                <SettingRow key={cat} id={`mode:${cat}`} label={CATEGORY_LABEL[cat]} focus={focus} onFocus={focusRow}>
                  <Segment
                    value={gp.modes[cat]}
                    options={[
                      { id: "count", label: "Shared stock" },
                      { id: "unlock", label: "Permanent unlock" },
                    ]}
                    onChange={(mode: SpawnMode) => applyGameplay({ modes: { [cat]: mode } })}
                  />
                </SettingRow>
              ))}
            </>
          )}
          <div className="cs-sec">Comeback</div>
          <SettingRow id="comebackAfterLosses" label="Comeback after" focus={focus} onFocus={focusRow}>
            <Stepper
              value={mapper.comebackLossesLabel(settings.comebackAfterLosses)}
              prevDisabled={settings.comebackAfterLosses <= 0}
              nextDisabled={settings.comebackAfterLosses >= COMEBACK_LOSSES_MAX}
              onPrev={() => applyPatch({ comebackAfterLosses: mapper.stepComebackLosses(settings.comebackAfterLosses, -1) })}
              onNext={() => applyPatch({ comebackAfterLosses: mapper.stepComebackLosses(settings.comebackAfterLosses, 1) })}
            />
          </SettingRow>
        </>
      );
    }
    if (pane === "turns") {
      return (
        <>
          <div className="cs-sec">{running ? "Turns" : "Turns & fleets"}</div>
          {running ? null : (
            <>
              <SettingRow id="maxShips" label="Max fleets per side" focus={focus} onFocus={focusRow} error={fieldErrors.maxShips}>
                <Stepper
                  value={String(gp.maxShips)}
                  prevDisabled={gp.maxShips <= mapper.maxShipsRange().min}
                  nextDisabled={gp.maxShips >= mapper.maxShipsRange().max}
                  onPrev={() => {
                    const next = mapper.stepMaxShips(gp.maxShips, -1);
                    if (next !== gp.maxShips) applyGameplay({ maxShips: next });
                  }}
                  onNext={() => {
                    const next = mapper.stepMaxShips(gp.maxShips, 1);
                    if (next !== gp.maxShips) applyGameplay({ maxShips: next });
                  }}
                />
              </SettingRow>
            </>
          )}
          <SettingRow id="respawnTurns" label="Respawn wait" focus={focus} onFocus={focusRow} error={fieldErrors.respawnTurns}>
            <Stepper
              value={mapper.respawnTurnsLabel(gp.respawnTurns)}
              prevDisabled={gp.respawnTurns <= mapper.respawnTurnsRange().min}
              nextDisabled={gp.respawnTurns >= mapper.respawnTurnsRange().max}
              onPrev={() => {
                const next = mapper.stepRespawnTurns(gp.respawnTurns, -1);
                if (next !== gp.respawnTurns) applyGameplay({ respawnTurns: next });
              }}
              onNext={() => {
                const next = mapper.stepRespawnTurns(gp.respawnTurns, 1);
                if (next !== gp.respawnTurns) applyGameplay({ respawnTurns: next });
              }}
            />
          </SettingRow>
          {!isSingleplayer ? (
            <SettingRow id="turnMinutes" label="Turn timer" focus={focus} onFocus={focusRow} error={fieldErrors.turnSeconds}>
              <Slider
                min={30}
                max={300}
                step={15}
                value={Math.min(300, Math.max(30, gp.turnSeconds))}
                valueLabel={formatTurnTimer(Math.min(300, Math.max(30, gp.turnSeconds)))}
                onChange={(v) => applyGameplay({ turnSeconds: v })}
              />
            </SettingRow>
          ) : null}
          {!isSingleplayer ? (
            <>
              <div className="cs-sec">Elections</div>
              <SettingRow id="immunityTurns" label="Commander immunity" focus={focus} onFocus={focusRow}>
                <Slider
                  min={0}
                  max={10}
                  value={gp.elections.immunityTurns}
                  valueLabel={`${gp.elections.immunityTurns} ${gp.elections.immunityTurns === 1 ? "turn" : "turns"}`}
                  onChange={(v) => applyGameplay({ elections: { immunityTurns: v } })}
                />
              </SettingRow>
              <SettingRow id="callCooldownTurns" label="Election cooldown" focus={focus} onFocus={focusRow}>
                <Slider
                  min={0}
                  max={10}
                  value={gp.elections.callCooldownTurns}
                  valueLabel={`${gp.elections.callCooldownTurns} ${gp.elections.callCooldownTurns === 1 ? "turn" : "turns"}`}
                  onChange={(v) => applyGameplay({ elections: { callCooldownTurns: v } })}
                />
              </SettingRow>
              <SettingRow id="ballotSeconds" label="Ballot length" focus={focus} onFocus={focusRow}>
                <Slider
                  min={10}
                  max={120}
                  step={5}
                  value={gp.elections.ballotSeconds}
                  valueLabel={`${gp.elections.ballotSeconds} s`}
                  onChange={(v) => applyGameplay({ elections: { ballotSeconds: v } })}
                />
              </SettingRow>
              <SettingRow id="quorumPercent" label="Quorum" focus={focus} onFocus={focusRow}>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={gp.elections.quorumPercent}
                  valueLabel={`${gp.elections.quorumPercent}%`}
                  onChange={(v) => applyGameplay({ elections: { quorumPercent: v } })}
                />
              </SettingRow>
            </>
          ) : null}
        </>
      );
    }
    return (
      <CatalogPicker
        catalogs={catalogs}
        mods={mods}
        pickedId={pickedId}
        isCosmetic={isCosmetic}
        installed={installedMods}
        editable={modsEditable}
        lockedReason={modsLockedReason}
        focusKey={focus}
        onFocusKey={focusRow}
        onApply={applyCatalog}
      />
    );
  }

  return (
    <div className="cs-frame" data-card-root="">
      <div className="menu-chrome">
      <div className="cs-prof menu-enter-fade">
        <span className="cs-av" aria-hidden="true">
          <UserRoundIcon size={20} />
        </span>
        <span className="cs-nm">{displayName}</span>
      </div>
      <div className="cs-crumb menu-enter-fade" style={{ animationDelay: "40ms" }}>
        Galactic Conquest
        {crumbs.map((part) => (
          <Fragment key={part}>
            <i>/</i>
            {part}
          </Fragment>
        ))}
        <i>/</i>
        <b>Campaign settings</b>
      </div>

      <div className="cs-side menu-enter-fade" style={{ animationDelay: "60ms" }}>
        <div className="cs-side-sec">
          <div className="cs-side-hd">{hostingOnly ? "Hosting" : "Campaign"}</div>
          <div className="cs-groups" role="tablist" aria-label="Campaign setup">
            {(hostingOnly ? [{ id: "campaign" as GroupId, label: "Hosting" }] : CAMPAIGN_GROUPS.filter((g) => !running || g.id !== "mods")).map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={g.id === group}
                className={`cs-g${g.id === group ? " is-on" : ""}`}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  setGroup(g.id);
                  setFocus(
                    hostingOnly
                      ? "connection"
                      : g.id === "mods"
                        ? catalogFocusForMods(mods, catalogs, pickedId, isCosmetic)
                        : focusOf[g.id],
                  );
                }}
              >
                {g.label}
                {g.id === "mods" && modCount > 0 ? <small>{modCount}</small> : null}
              </button>
            ))}
          </div>
        </div>
        {!hostingOnly ? (
        <div className="cs-side-sec">
          <div className="cs-side-hd-row">
            <span className="cs-side-hd">Gameplay</span>
            {running ? null : (
            <div className="cs-side-hd-acts">
              <button
                type="button"
                className="cs-side-ico"
                title="Import gameplay rules (JSON)"
                aria-label="Import gameplay rules"
                onMouseEnter={() => {
                  playHoverSound();
                  focusRow("gameplayImport");
                }}
                onFocus={() => focusRow("gameplayImport")}
                onClick={() => {
                  playClickSound("soft");
                  fileInput.current?.click();
                }}
              >
                <ImportIcon size={13} />
              </button>
              <button
                type="button"
                className="cs-side-ico"
                title="Export gameplay rules (JSON)"
                aria-label="Export gameplay rules"
                onMouseEnter={() => {
                  playHoverSound();
                  focusRow("gameplayExport");
                }}
                onFocus={() => focusRow("gameplayExport")}
                onClick={() => {
                  playClickSound("soft");
                  exportFile();
                }}
              >
                <ExportIcon size={13} />
              </button>
            </div>
            )}
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                void importFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>
          <div className="cs-groups" role="tablist" aria-label="Gameplay rules">
            {GAMEPLAY_GROUPS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={g.id === group}
                className={`cs-g${g.id === group ? " is-on" : ""}`}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  setGroup(g.id);
                  setFocus(focusOf[g.id]);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>
          {fileError ? <small className="cs-gp-err">{fileError}</small> : null}
        </div>
        ) : null}
      </div>

      <div className="cs-box menu-enter-fade" style={{ animationDelay: "120ms" }}>
        <div key={group} className="cs-box-scroll">
          {renderGroup(group)}
        </div>
      </div>

      <aside className="cs-help menu-enter-fade" style={{ animationDelay: "180ms" }}>
        <div className="cs-help-pane">
          {catalogFocused ? (
            <CatalogDetail
              catalogs={catalogs}
              mods={mods}
              focusKey={focus}
              syncSummary={modSyncSummary}
              isCosmetic={isCosmetic}
              installed={installedMods}
            />
          ) : (
            <>
              <div className="cs-aur">{help.title}</div>
              <h2>{help.title}</h2>
              {help.body ? <p>{help.body}</p> : null}
              {help.options && help.options.length > 0 ? (
                <div className="cs-help-opts">
                  {help.options.map(([name, desc]) => (
                    <div key={name} className="cs-help-opt">
                      <b>{name}:</b> {desc}
                    </div>
                  ))}
                </div>
              ) : null}
              {help.facts && help.facts.length > 0 ? (
                <div className="cs-hk">
                  {help.facts.map(([k, v]) => (
                    <div key={k}>
                      <span>{k}</span>
                      {v}
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      </aside>

      <div className="cs-acts">
        <button
          type="button"
          className="cs-btn"
          onMouseEnter={playHoverSound}
          onClick={() => backThen(onBack)}
        >
          Back
        </button>
        <button
          type="button"
          className="cs-btn"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            if (live) return;
            const unique = nextUniqueCampaignName(existingSaveNames);
            if (isSingleplayer) LocalLobbyDraft.instance.resetSingleplayer(unique);
            else LocalLobbyDraft.instance.reset(unique);
            // Defaults include the Mods page's default collection, as a new campaign gets.
            const preset = defaultCatalog();
            if (preset) applyCatalog(preset);
            setFieldErrors({});
            setGalaxyError(undefined);
          }}
        >
          Reset to defaults
        </button>
        {mode === "create" ? (
          <button
            type="button"
            className="cs-btn"
            disabled={matchupCoverageErrors.length > 0 || Boolean(nameUniqueError)}
            onMouseEnter={playHoverSound}
            onClick={() => {
              if (nameUniqueError) return;
              playClickSound("soft");
              onConfirm(trimmedName);
            }}
          >
            {isSingleplayer ? "Start" : "Host campaign"}
          </button>
        ) : null}
      </div>



      </div>

      {startingKitOpen ? (
        <StartingKitModal
          sides={sides}
          gp={gp}
          onApplyLoadout={applyLoadout}
          onClose={() => setStartingKitOpen(false)}
        />
      ) : null}
      {packsOpen ? (
        <PackSizesModal
          gp={gp}
          maxPlayers={settings.maxPlayers}
          onApplyGameplay={applyGameplay}
          onClose={() => setPacksOpen(false)}
        />
      ) : null}
      {costsOpen ? (
        <CostsModal
          sides={sides}
          gp={gp}
          onApplyGameplay={applyGameplay}
          onClose={() => setCostsOpen(false)}
        />
      ) : null}
    </div>
  );
}

type SettingRowProps = {
  id: string;
  label: string;
  focus: string;
  onFocus: (id: string) => void;
  error?: string;
  tall?: boolean;
  children: ReactNode;
};

// Smoothly expands or collapses conditional setting rows while keeping hidden rows non-interactive.
function CollapsibleRows({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={`cs-drop${open ? " is-open" : ""}`}
      aria-hidden={!open}
      ref={(el) => {
        if (el) el.inert = !open;
      }}
    >
      <div className="cs-drop-in">{children}</div>
    </div>
  );
}

// One options row; amber outline when focused.
export function SettingRow({ id, label, focus, onFocus, error, tall, children }: SettingRowProps) {
  const on = id === focus;
  return (
    <div
      className={`cs-st${on ? " is-foc" : ""}${tall ? " is-tall" : ""}`}
      onMouseEnter={() => {
        playHoverSound();
        onFocus(id);
      }}
      onClick={() => onFocus(id)}
    >
      <span>{label}</span>
      <div className="cs-st-ctl">
        {children}
        {error ? <small className="cs-err">{error}</small> : null}
      </div>
    </div>
  );
}

// Left/right value stepper.
export function Stepper({
  value,
  onPrev,
  onNext,
  prevDisabled = false,
  nextDisabled = false,
}: {
  value: string;
  onPrev: () => void;
  onNext: () => void;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
}) {
  return (
    <div className="cs-ctl cs-sp">
      <button
        type="button"
        aria-label="Previous"
        disabled={prevDisabled}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onPrev();
        }}
      />
      <b>{value}</b>
      <button
        type="button"
        aria-label="Next"
        disabled={nextDisabled}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onNext();
        }}
      />
    </div>
  );
}

// Chevron picker row.
function Picker({ value, onClick }: { value: string; onClick: () => void }) {
  return (
    <button type="button" className="cs-ctl cs-pk" onMouseEnter={playHoverSound} onClick={() => { playClickSound("soft"); onClick(); }}>
      {value}
      <span aria-hidden="true" />
    </button>
  );
}

/** The bot aim values named under its slider. */
const BOT_AIM_LANDMARKS: Record<number, string> = { [BOT_AIM.max]: "Bad", [BOT_AIM.default]: "Default", [BOT_AIM.min]: "Perfect" };

// An AI income percent as a multiple of a player's, such as 2.5x.
function incomeLabel(percent: number): string {
  return `${percent / 100}x`;
}

// Bot aim picker: a thumb that snaps along ticks, worst on the left and perfect on the right, the named ones labelled.
function BotAimSlider({ label, aim, onChange }: { label: string; aim: number; onChange: (aim: number) => void }) {
  const at = (value: number) => `${((BOT_AIM.max - value) / (BOT_AIM.max - BOT_AIM.min)) * 100}%`;
  return (
    <div className="cs-notches">
      <span className="cs-notch-rail" aria-hidden="true">
        {Array.from({ length: BOT_AIM.max - BOT_AIM.min + 1 }, (_, step) => {
          const value = BOT_AIM.max - step;
          return (
            <i key={value} style={{ left: at(value) }}>
              {BOT_AIM_LANDMARKS[value]}
            </i>
          );
        })}
        <b style={{ left: at(aim) }} />
      </span>
      <input
        type="range"
        aria-label={label}
        min={BOT_AIM.min}
        max={BOT_AIM.max}
        value={BOT_AIM.max - aim}
        onChange={(event) => onChange(BOT_AIM.max - Number(event.target.value))}
      />
    </div>
  );
}

// Numeric slider with a centered split-contrast value.
export function Slider({
  min,
  max,
  value,
  onChange,
  step = 1,
  suffix = "",
  valueLabel,
}: {
  min: number;
  max: number;
  value: number;
  onChange: (n: number) => void;
  step?: number;
  suffix?: string;
  valueLabel?: string;
}) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
    };
  }, [dragging]);

  const pct =
    max <= min ? 0 : Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));
  const label = valueLabel ?? `${value}${suffix}`;
  return (
    <label className={`cs-ctl cs-sl${dragging ? " is-drag" : ""}${pct <= 0 ? " is-empty" : ""}`}>
      <i style={{ width: `${pct}%` }} />
      <b className="cs-sl-val cs-sl-val--light" aria-hidden="true">
        {label}
      </b>
      <b
        className="cs-sl-val cs-sl-val--dark"
        style={{ clipPath: `inset(0 ${100 - pct}% 0 0)` }}
      >
        {label}
      </b>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={() => setDragging(true)}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

// Rows for the tiered upgrade ladders and each side's starting level.
export const TIER_ROWS = [
  { tier: "gun-tier", field: "gunTier", label: "Weapon tier" },
  { tier: "gun-attachments", field: "attachmentTier", label: "Weapon attachments" },
  { tier: "star-level", field: "starLevel", label: "Star card rarity" },
  { tier: "star-unlocks", field: "starUnlocks", label: "Star card unlocks" },
] as const;

export type TierRowDef = (typeof TIER_ROWS)[number];

// Segmented choice control.
export function Segment<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="cs-ctl cs-tg">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={option.id === value ? "is-on" : ""}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onChange(option.id);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// Decimal field that commits on blur or Enter.
export function NumberField({ value, onCommit }: { value: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const n = Number(text);
    if (Number.isFinite(n) && n >= 0) onCommit(n);
    setText(null);
  };
  return (
    <label className="cs-tx">
      <input
        inputMode="decimal"
        value={text ?? String(value)}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </label>
  );
}

/** What a blank IPv4 probe means, in the words the help column shows. */
const IPV4_PROBLEM_LABELS: Record<NonNullable<DirectReachProbe["ipv4Problem"]>, string> = {
  noIpv4: "None",
  noRouter: "No UPnP router",
  shared: "Shared by provider",
};

/** Looks up this PC's addresses once while Direct is chosen; undefined while looking, null when it cannot look. */
function useDirectReachProbe(active: boolean): DirectReachProbe | null | undefined {
  const [probe, setProbe] = useState<DirectReachProbe | null | undefined>(undefined);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void DirectReach.instance.probe().then((found) => {
      if (live) setProbe(found);
    });
    return () => {
      live = false;
    };
  }, [active]);
  return probe;
}

/** Help facts for the Connection row under Direct: the addresses the join code will hold. */
function reachFacts(probe: DirectReachProbe | null | undefined): [string, string][] | undefined {
  if (probe === undefined) return [["IPv6", "Checking"], ["IPv4", "Checking"]];
  if (probe === null) return undefined;
  const ipv4 = probe.ipv4 ?? (probe.ipv4Problem ? IPV4_PROBLEM_LABELS[probe.ipv4Problem] : "None");
  return [["IPv6", probe.ipv6 ?? "None"], ["IPv4", ipv4]];
}
