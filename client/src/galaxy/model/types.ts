// Plain data shapes for the galaxy HUD and 3D scene view models.
import type { Look as PlanetLook } from "../../net/wire/galaxy.js";
import type { PhaseName, Role as PlayerRole, Side } from "../../net/wire/primitives.js";
import type { CallBlock as ElectionCallBlockReason, HandOverBlock } from "../../net/wire/reject.js";
import type { WinCondition } from "../../net/wire/settings.js";
import type { ElectionView, HealthStatus as ConnectionHealthStatus } from "../../net/wire/view.js";

export type { ConnectionHealthStatus, PlanetLook, PlayerRole, Side };

/** Server phases plus `resolving`, which the map shows while a turn's moves still play. */
export type TurnPhase = PhaseName | "resolving";

export type Lane = [string, string];

export type RouteTier = "order" | "lean" | "open";

/** Optional per-planet shader and noise overrides stored in galaxy layout. */
export type PlanetTuning = {
  seed?: number;
  relief?: number;
  /** How much erosion channels and ridges tint the land color, 0 to 1. */
  erosionColor?: number;
  clouds?: number;
  lights?: number;
  tilt?: number;
};

export type GalaxyPlanetView = {
  id: string;
  name: string;
  /** Null while the site is neutral. */
  owner: Side | null;
  /** Client-only: the live owner while `owner` still shows the old one for a pending capture (set by `usePresentedGalaxy`). */
  ownerAfterCapture?: Side | null;
  /** False for hyperlane waypoints (no owner, battle, or capture). */
  capturable: boolean;
  /** World type; absent on a waypoint, which has none. */
  look?: PlanetLook;
  x: number;
  z: number;
  y: number;
  radius: number;
  battleReward: number;
  bonuses: PlanetBonusView[];
  /** Credits the viewer earns by capturing this world from its owner. */
  attackWinReward: number;
  /** Credits the viewer earns by losing an attack here. */
  attackLossReward: number;
  /** Credits the viewer earns by taking this world while it is neutral; 0 otherwise. */
  conquerReward: number;
  blurb: string;
  hero?: string;
  tuning?: PlanetTuning;
  isCapital: boolean;
  contested: boolean;
  inBattle: boolean;
  fleetsPresent: Side[];
};

/** Commander order on one fleet, without the server lock timestamp. */
export type FleetShipOrderView = { kind: "move"; to: string };

/** One player's advisory destination on a fleet. */
export type ShipVoteVoterView = {
  name: string;
  target: string;
};

/** Advisory votes aimed at one ship. */
export type ShipVotesView = {
  count: number;
  /** This viewer's target on this ship, or null. */
  myVote: string | null;
  voters: ShipVoteVoterView[];
};

/** The viewer's single fleet vote this turn. */
export type MyFleetVote = {
  fleetId: string;
  target: string;
};

/** One hull on a side. */
export type FleetShipView = {
  id: string;
  planetId: string | null;
  order: FleetShipOrderView | null;
  destroyed: boolean;
  purchasedTurn: number | null;
  regeneratedTurn: number | null;
  votes: ShipVotesView;
  /** Client-only: a lost hull the server already removed that `MotionGate` is still animating (set by `usePresentedGalaxy`). */
  ghost?: boolean;
};

/** Destruction event recorded on the server for explosion playback. */
export type ShipDestructionView = {
  seq: number;
  turn: number;
  side: Side;
  fleetId: string;
  planetId: string;
  fromPlanetId: string | null;
  /** Side whose move triggered the battle; orders playback against the other side's moves. */
  actorSide?: Side;
};

/** Planet-capture event recorded on the server for the color-transition playback. */
export type PlanetCaptureView = {
  seq: number;
  turn: number;
  planetId: string;
  /** Owner before the capture; null for a neutral world. */
  fromSide: Side | null;
  toSide: Side;
  /** Side whose move triggered the battle; orders playback against the other side's moves. */
  actorSide?: Side;
};

/** Why a planet cannot receive a newly bought ship. */
export type ShipBuildBlock =
  | "not-owned"
  | "no-yard"
  | "occupied"
  | "pending-move"
  | "at-max"
  | "funds";

/** Teammate hold (no move) votes this turn; the commander is not counted. */
export type HoldVotesView = {
  voted: number;
  voters: number;
  myVote: boolean;
};

/** A lost last ship waiting out its respawn turns: shown faded, and no part of the fleet's `ships`. */
export type WaitingShipView = {
  shipId: string;
  /** Null when no world was free. */
  planetId: string | null;
  /** Turns until it is back. */
  turns: number;
};

/** One side's ships, planning-done flag, and hold-vote tally. */
export type GalaxyFleetView = {
  id: Side;
  side: Side;
  name: string;
  ships: FleetShipView[];
  respawning: WaitingShipView | null;
  done: boolean;
  holdVotes: HoldVotesView;
  shipCost: number;
  maxShips: number;
};

export type SideTreasuryView = {
  credits: number;
};

/** One capturable-planet bonus shown on the planet card. */
export type PlanetBonusView =
  | { type: "battle-income"; percent: number; credits: number; factions?: string[] }
  | { type: "shipyard"; percent: number; factions?: string[] }
  | { type: "trade-hub"; credits: number; factions?: string[] }
  | { type: "recruitment-center"; itemId: string; itemName: string; amount: number; inPercent: boolean; factions?: string[] }
  | { type: "shop-discount"; itemId: string; percent: number; itemName: string; factions?: string[] }
  | { type: "unlock"; itemId: string; itemName: string; free: boolean; factions?: string[] }
  | { type: "grant"; itemId: string; itemName: string; qty: number; inPacks: boolean; factions?: string[] };

export type OwnershipCountsView = {
  a: number;
  b: number;
};

export type CommanderRowView = {
  connectionStatus: ConnectionHealthStatus;
  rttMs: number | null;
  losingSince: number | null;
  graceSecondsLeft: number | null;
  badConnection: boolean;
  side: Side;
  playerId: string | null;
  name: string | null;
  done: boolean;
};

export type CommanderSuccessionView = {
  /** Episode key (`${side}:${at}:${successorId}`) for dismiss tracking. */
  key: string;
  side: Side;
  previousName: string;
  successorId: string;
  successorName: string;
  isLocalSuccessor: boolean;
  reason: "disconnected" | "left" | "handover";
  turn: number;
};

/** The planning clock as the HUD counts it down against server time. */
export type TurnClockView = {
  /** Full turn length from the settings; 0 when planning has no time limit (always in singleplayer). */
  lengthSeconds: number;
  /** Running deadline in server ms, if any. */
  deadlineMs: number | null;
  /** Time left while paused. */
  pausedRemainingMs: number | null;
};

export type GalaxyViewState = {
  turn: number;
  phase: TurnPhase;
  /** Side that resolves fleet orders first this turn (alternates by turn number). */
  resolutionFirstMover: Side;
  /** Side currently resolving, when phase is resolving or battle mid-resolution. */
  resolutionActiveSide: Side | null;
  secondsLeft: number;
  /** Planning clock facts for the live countdown and the turn bar. */
  turnClock: TurnClockView;
  viewerSide: Side | null;
  viewerPlayerId: string | null;
  viewerRole?: PlayerRole | null;
  voters: number;
  treasury: SideTreasuryView;
  ownership: OwnershipCountsView;
  /** Initial camera zoom distance configured by the galaxy. */
  defaultZoom?: number;
  planets: GalaxyPlanetView[];
  lanes: Lane[];
  fleets: GalaxyFleetView[];
  commanders: CommanderRowView[];
  winner: Side | null;
  /** True when the connected player commands the viewer side. */
  isCommander: boolean;
  /** This player's only advisory vote, or null. */
  myVote: MyFleetVote | null;
  factions: Record<Side, { id: string; name: string; shipCost: number }>;
  destructions: ShipDestructionView[];
  captures: PlanetCaptureView[];
  /** The viewer side's treasury income, spending, and battle losses, numbered by arrival. */
  ledgerChanges: LedgerChangeView[];
  /** Server epoch ms when this turn's move/battle/destruction animations should be done; 0 = none pending. */
  motionUntil: number;
  battle: BattleStatusView;
  commanderSuccession: CommanderSuccessionView | null;
  /** Sides with no connected player; planning is paused while this is not empty. */
  waitingFor: Side[];
  /** The last turn whose clock ran out with no ship orders on either side. */
  lastInaction: number | null;
  /** Each side's comeback bonus while it lasts, with the ship the map announces it on. */
  comebacks: Record<Side, ComebackView | null>;
};

/** A side's comeback bonus and the ship the map announces it on. */
export type ComebackView = {
  /** Battles fought, counting the lost one that gave the bonus. */
  battle: number;
  /** Null while the side has no ship and waits for its respawn. */
  shipId: string | null;
  /** True when announced in the side's respawn banner. */
  onRespawn: boolean;
};

/**
 * The last finished battle's own result, independent of `BattleStatusView.kind`: the server may chain
 * straight into a new battle within the same turn, so by the time the client sees that, `kind` already
 * describes the NEW fight. This stays populated regardless, so the result card for the battle that just
 * ended can still show, keyed by `historyCount` advancing.
 */
export type BattleLastResultView = {
  outcome: "victory" | "defeat" | "spectator";
  winner: Side;
  winnerName: string;
  /** World the battle was fought at; its own destroy/capture events happen there. */
  planetId: string;
  label: string | null;
  eliminations: number | null;
  deaths: number | null;
};

/** Kyber handoff and the last battle result, for the map chips. */
export type BattleStatusView = {
  kind: "idle" | "starting" | "ready" | "ended" | "failed";
  stage: "orbit" | "ground" | null;
  planetId: string | null;
  planetName: string | null;
  label: string | null;
  viewerParticipates: boolean;
  outcome: "victory" | "defeat" | "spectator" | null;
  winner: Side | null;
  winnerName: string | null;
  eliminations: number | null;
  deaths: number | null;
  historyCount: number;
  kyberError: string | null;
  lastResult: BattleLastResultView | null;
  /** True while the live battle decides the campaign (picks the final-battle music). */
  finalBattle: boolean;
};

export type DestinationChoice = {
  planetId: string;
  votes: number;
  tier: RouteTier;
  yours: boolean;
};

export type ShopCategoryId = string;

export type ShopCategoryView = {
  id: ShopCategoryId;
  label: string;
};

/**
 * One line under the credits widget: turn income or spawns lost in battle (both revealed once the map has played
 * their move or battle), or a purchase (shown at once).
 */
export type LedgerChangeView = {
  seq: number;
  /** Plain-case line text, e.g. "Captured Kuat", "Rocket Trooper ×4" or "Rocket Trooper (Bots)". */
  label: string;
  /** World whose move or battle gave the line; absent for purchases and trade. */
  planetId?: string;
} & (
  | {
      kind: "income" | "spend";
      /** Signed credits: positive income, negative spending. */
      amount: number;
    }
  | {
      kind: "lost";
      /** Spawns taken from the players' stock or the bot quota. */
      count: number;
    }
);

export type ShopBuyEventView = {
  seq: number;
  itemId: string;
  itemName: string;
  tierLabel?: string;
  qty?: number;
  price: number;
  exhaustedForRound: boolean;
};

export type ShopCardView = {
  id: string;
  name: string;
  cost: number;
  owned: number;
  boughtThisRound: number;
  boughtSpendThisRound: number;
  votes: number;
  myVote: boolean;
  category: ShopCategoryId;
  /** Planet that must be owned before this row can be bought. */
  lockPlanet?: string;
  /** Category is a one-time side unlock rather than copy counts. */
  unlockMode?: boolean;
  /** Spawns granted per purchase for count-mode rows (heroes stay 1). */
  packSize?: number;
  /** The side's bot quota: count-mode reinforcements on a side with humans. */
  botOwned?: number;
  /** Bot spawns granted per purchase, alongside botOwned. */
  botPackSize?: number;
  /** Bot quota bought this turn, alongside botOwned. */
  botBoughtThisRound?: number;
  /** Unlock-mode row already unlocked (or granted while owned). */
  unlimited?: boolean;
  /** Spawns per battle the side's comeback bonus adds (never spent); 0 without it. */
  comeback?: number;
  /** True when the server says nothing more can be bought. */
  finished: boolean;
};

export type UpgradeTierView = {
  label: string;
  price: number;
  color?: string;
  unlockRank?: number;
};

export type TieredUpgradeView = {
  id: string;
  name: string;
  tiers: UpgradeTierView[];
  ownedIndex: number;
  boughtThisRound: number;
  boughtSpendThisRound: number;
  votes: number;
  myVote: boolean;
  labelPrefix?: string;
  category: ShopCategoryId;
  /** Planet that must be owned before this row can be bought. */
  lockPlanet?: string;
  /** The rung the side's comeback bonus lifts this upgrade to in battle. */
  comebackIndex?: number;
  /** True when every rung is reached. */
  finished: boolean;
};

export type ShopViewState = {
  side: Side;
  /** Faction catalog this shop was mapped from. */
  factionId: string;
  categories: ShopCategoryView[];
  cardsByCategory: Record<ShopCategoryId, ShopCardView[]>;
  upgradesByCategory: Partial<Record<ShopCategoryId, TieredUpgradeView[]>>;
  myVoteItemId: string | null;
  events: ShopBuyEventView[];
};

export type ElectionCandidateView = {
  id: string;
  name: string;
  eliminations: number;
  deaths: number;
  votesVisible: number | null;
  isIncumbent: boolean;
};

export type ElectionViewState = {
  side: Side;
  status: "idle" | "petition" | "ballot";
  standingCount: number;
  standingNeed: number;
  eligibleVoters: number;
  ballotSecondsLeft: number;
  ballotEndsAtMs: number;
  ballotTotalSeconds: number;
  commanderPlayerId: string | null;
  commanderName: string | null;
  candidates: ElectionCandidateView[];
  myBallotCandidateId: string | null;
  /** True when the viewer may still put their name on the running ballot. */
  canJoinBallot: boolean;
  petitionMinimum: number;
  teamPlayerCount: number;
  callBlockReason: ElectionCallBlockReason | null;
  immuneUntilTurn: number;
  cooldownUntilTurn: number;
  trigger: "manual";
  showLiveTallies: boolean;
  /** Seconds the turn clock must have left to call a petition; null without a turn limit. */
  callCutoffSeconds: number | null;
  lastResult: {
    winnerName: string | null;
    /** The winner's seat; compared instead of the name, which two players may share. */
    winnerPlayerId: string | null;
    quorumMet: boolean;
  } | null;
  /** Why the commander cannot hand over now. */
  handOverBlock: HandOverBlock | null;
  /** Teammates the viewer may hand the office to; empty unless they command the side. */
  successors: ElectionView["successors"];
};

export type CampaignStockRowView = {
  name: string;
  count: number;
};

export type CampaignStockGroupView = {
  title: string;
  total: string;
  icon: "users" | "crown" | "gem" | "truck" | "layers";
  rows: CampaignStockRowView[];
};

export type CampaignSettingsSummaryView = {
  campaignName: string;
  matchup: string;
  galaxyName: string;
  turnSeconds: number;
  maxPlayers: number;
  winCondition: WinCondition;
  maxShips: number;
};

export type PersonalRecordView = {
  gcRank: number | null;
  totalRanked: number;
  teamRank: number | null;
  teamSize: number;
  kills: number;
  assists: number;
  eliminations: number;
  deaths: number;
  kd: string;
  score: number;
  avgPlacement: number | null;
  battlesPlayed: number;
  battlesWon: number;
  battlesLost: number;
  timePlayed: string;
};

export type ScoreRowView = {
  id: string;
  name: string;
  side: Side;
  you?: boolean;
  kills: number;
  assists: number;
  eliminations: number;
  deaths: number;
  kd: string;
  score: number;
  gcRank: number | null;
  avgPlacement: number | null;
};

/** One player line on the in-match Tab scoreboard (observers have side null). */
export type MatchRosterRowView = {
  id: string;
  name: string;
  side: Side | null;
  you: boolean;
  commander: boolean;
  connected: boolean;
  connectionStatus: ConnectionHealthStatus;
  rttMs: number | null;
  badConnection: boolean;
  kills: number;
  assists: number;
  eliminations: number;
  deaths: number;
  kd: string;
  score: number;
  gcRank: number | null;
  avgPlacement: number | null;
};

/** One bonus the viewer's side currently benefits from (from an owned planet). */
export type ActiveBonusView = {
  key: string;
  label: string;
  source: string;
  value: string;
};

/** One side's per-turn standing for the Campaign tab's History graph; the open planning turn is last and live. */
export type SideTrendView = {
  /** Faction name, for viewers without a side. */
  factionName: string;
  turns: number[];
  credits: number[];
  troops: number[];
  /** Rungs owned across every upgrade. */
  upgrades: number[];
};

/** Both sides' trends and the viewer's side, which the team picker calls "Your team". */
export type CampaignTrendsView = {
  viewerSide: Side | null;
  sides: Record<Side, SideTrendView>;
};

export type CampaignViewState = {
  /** Bonuses on worlds the viewer's side owns. */
  activeBonuses: ActiveBonusView[];
  sideCredits: number;
  treasury: SideTreasuryView;
  planetsOwned: number;
  planetsTotal: number;
  commanderName: string | null;
  canCallElection: boolean;
  isCommander: boolean;
  stockGroups: CampaignStockGroupView[];
  settings: CampaignSettingsSummaryView;
  personalRecord: PersonalRecordView;
  scoreboard: ScoreRowView[];
  /** Every player (both sides plus observers) for the Tab scoreboard. */
  roster: MatchRosterRowView[];
  /** Both sides' per-turn credits, troops and total upgrades for the History subtab. */
  trends: CampaignTrendsView;
};

export type GalaxyAggregateView = {
  galaxy: GalaxyViewState;
  /** False when the host turned the shop off: the HUD has no Shop tab. */
  shopEnabled: boolean;
  shop: ShopViewState | null;
  election: ElectionViewState | null;
  campaign: CampaignViewState;
};
