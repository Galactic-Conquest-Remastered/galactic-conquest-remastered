// What one viewer may see of the campaign, with the rule-derived values already computed (mirrors gc-domain view/).
import { z } from "zod";
import { PlaySchema } from "@shared/game/play.js";
import { RecordSchema, StageSchema, SuccessionReasonSchema } from "./events.js";
import { GalaxySchema } from "./galaxy.js";
import {
  CountSchema,
  CreditsSchema,
  MillisSchema,
  PhaseNameSchema,
  PlanetIdSchema,
  PlayerIdSchema,
  RoleSchema,
  ShipIdSchema,
  SideSchema,
  SlugSchema,
  perSide,
} from "./primitives.js";
import { CallBlockSchema, HandOverBlockSchema } from "./reject.js";
import { SettingsSchema } from "./settings.js";

/** How healthy a seat's link is. */
export const HealthStatusSchema = z.enum(["good", "degraded", "losing", "disconnected"]);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

/** Server-tracked connection health of one seat. */
export const HealthSchema = z.object({
  status: HealthStatusSchema,
  rttMs: CountSchema.nullable(),
  lastSeen: MillisSchema.nullable(),
  losingSince: MillisSchema.nullable(),
});
export type Health = z.infer<typeof HealthSchema>;

/** A seat's own mod download progress. */
export const ModSyncSchema = z.object({
  synced: CountSchema,
  total: CountSchema,
  status: z.enum(["synced", "missing", "downloading", "failed"]),
});
export type ModSync = z.infer<typeof ModSyncSchema>;

/** The viewer's own seat. */
export const YouViewSchema = z.object({
  id: PlayerIdSchema,
  name: z.string(),
  side: SideSchema.nullable(),
  role: RoleSchema,
  isHost: z.boolean(),
  isCommander: z.boolean(),
});
export type YouView = z.infer<typeof YouViewSchema>;

/** The planning clock, counted down against `serverTime`. */
export const ClockViewSchema = z.object({
  startedAt: MillisSchema,
  deadline: MillisSchema.nullable(),
  pausedRemainingMs: CountSchema.nullable(),
  secondsLeft: CountSchema,
});
export type ClockView = z.infer<typeof ClockViewSchema>;

/** Battle chip state. */
export const BattleKindSchema = z.enum(["idle", "starting", "ready", "failed", "ended"]);

/** The battle server and last result, for the map chips. */
export const BattleViewSchema = z.object({
  kind: BattleKindSchema,
  stage: StageSchema.nullable(),
  planet: PlanetIdSchema.nullable(),
  map: z.string().nullable(),
  mode: z.string().nullable(),
  attacker: SideSchema.nullable(),
  defender: SideSchema.nullable(),
  viewerParticipates: z.boolean(),
  kyberError: z.string().nullable(),
  winner: SideSchema.nullable(),
  eliminations: CountSchema.nullable(),
  deaths: CountSchema.nullable(),
  historyCount: CountSchema,
  finalBattle: z.boolean(),
});
export type BattleView = z.infer<typeof BattleViewSchema>;

/** Campaign totals for one seat. */
export const ScoreSchema = z.object({
  kills: CountSchema,
  assists: CountSchema,
  eliminations: CountSchema,
  deaths: CountSchema,
  score: CountSchema,
  battlesPlayed: CountSchema,
  battlesWon: CountSchema,
  battlesLost: CountSchema,
  placementSum: CountSchema,
  placements: z.array(CountSchema),
});
export type Score = z.infer<typeof ScoreSchema>;

/** A sided player's place in the standings. */
export const StandingSchema = z.object({
  rank: CountSchema,
  total: CountSchema,
  teamRank: CountSchema,
  teamSize: CountSchema,
});

/** One seat on the roster. */
export const PlayerRowSchema = z.object({
  id: PlayerIdSchema,
  name: z.string(),
  side: SideSchema.nullable(),
  role: RoleSchema,
  connected: z.boolean(),
  health: HealthSchema,
  modSync: ModSyncSchema.nullable(),
  isCommander: z.boolean(),
  isHost: z.boolean(),
  score: ScoreSchema,
  standing: StandingSchema.nullable(),
});
export type PlayerRow = z.infer<typeof PlayerRowSchema>;

const ScopeSchema = { factions: z.array(SlugSchema).nullable() };

/** One bonus row with its credit amount or item name. */
export const BonusViewSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("battle-income"), percent: CountSchema, credits: CreditsSchema, ...ScopeSchema }),
  z.object({ type: z.literal("shipyard"), percent: CountSchema, ...ScopeSchema }),
  z.object({ type: z.literal("trade-hub"), credits: CreditsSchema, ...ScopeSchema }),
  z.object({
    type: z.literal("recruitment-center"),
    itemId: SlugSchema,
    itemName: z.string(),
    amount: CountSchema,
    inPercent: z.boolean(),
    ...ScopeSchema,
  }),
  z.object({
    type: z.literal("shop-discount"),
    itemId: SlugSchema,
    itemName: z.string(),
    percent: CountSchema,
    ...ScopeSchema,
  }),
  z.object({ type: z.literal("unlock"), itemId: SlugSchema, itemName: z.string(), free: z.boolean(), ...ScopeSchema }),
  z.object({ type: z.literal("grant"), itemId: SlugSchema, itemName: z.string(), qty: CountSchema, inPacks: z.boolean(), ...ScopeSchema }),
]);
export type BonusView = z.infer<typeof BonusViewSchema>;

/** One planet with ownership, derived marks, and the viewer side's payouts. */
export const PlanetViewSchema = z.object({
  id: PlanetIdSchema,
  owner: SideSchema.nullable(),
  capturable: z.boolean(),
  isCapital: z.boolean(),
  contested: z.boolean(),
  inBattle: z.boolean(),
  fleetsPresent: z.array(SideSchema),
  bonuses: z.array(BonusViewSchema),
  attackWin: CreditsSchema,
  attackLoss: CreditsSchema,
  defend: CreditsSchema,
  conquer: CreditsSchema,
});
export type PlanetView = z.infer<typeof PlanetViewSchema>;

/** Advisory votes on one of the viewer's ships. */
export const ShipVotesSchema = z.object({
  count: CountSchema,
  myVote: PlanetIdSchema.nullable(),
  voters: z.array(z.object({ name: z.string(), target: PlanetIdSchema })),
});

/** One ship as the viewer sees it. */
export const ShipViewSchema = z.object({
  id: ShipIdSchema,
  planet: PlanetIdSchema.nullable(),
  order: PlanetIdSchema.nullable(),
  destroyed: z.boolean(),
  purchasedTurn: CountSchema.nullable(),
  regeneratedTurn: CountSchema.nullable(),
  votes: ShipVotesSchema,
});
export type ShipView = z.infer<typeof ShipViewSchema>;

/** A lost last ship waiting to respawn. */
export const WaitingShipSchema = z.object({
  id: ShipIdSchema,
  /** Where it waits; null when no world was free. */
  planet: PlanetIdSchema.nullable(),
  /** Turns until it is back. */
  turns: CountSchema,
});

/** One side's fleet. */
export const FleetViewSchema = z.object({
  ships: z.array(ShipViewSchema),
  /** The ship waiting to respawn; it is not one of `ships` and counts against `maxShips`. */
  respawning: WaitingShipSchema.nullable(),
  done: z.boolean(),
  holdVotes: z.object({ voted: CountSchema, voters: CountSchema, myVote: z.boolean() }),
  shipCost: CreditsSchema,
  maxShips: CountSchema,
  /** First turn the side may buy a ship again while a high-income AI's ship cooldown runs (own side only). */
  nextShipTurn: CountSchema.nullable(),
});
export type FleetView = z.infer<typeof FleetViewSchema>;

/** The viewer's single turn vote. */
export const MyVoteSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), ship: ShipIdSchema, to: PlanetIdSchema }),
  z.object({ kind: z.literal("hold") }),
]);

/** One side's commander row. */
export const CommanderRowSchema = z.object({
  player: PlayerIdSchema.nullable(),
  name: z.string().nullable(),
  done: z.boolean(),
  health: HealthSchema,
  graceSecondsLeft: CountSchema.nullable(),
  badConnection: z.boolean(),
});
export type CommanderRow = z.infer<typeof CommanderRowSchema>;

/** The latest automatic hand-over on the viewer's side. */
export const SuccessionViewSchema = z.object({
  key: z.string(),
  previousName: z.string(),
  successor: PlayerIdSchema,
  successorName: z.string(),
  isYou: z.boolean(),
  reason: SuccessionReasonSchema,
  turn: CountSchema,
});

/** One upgrade rung with its live price. */
export const RungViewSchema = z.object({
  label: z.string(),
  price: CreditsSchema,
  color: z.string().nullable(),
  unlockRank: CountSchema.nullable(),
});

const ShopRowSchema = {
  id: SlugSchema,
  name: z.string(),
  category: z.string(),
  boughtThisRound: CountSchema,
  spentThisRound: CreditsSchema,
  votes: CountSchema,
  myVote: z.boolean(),
  lockPlanet: z.string().nullable(),
  finished: z.boolean(),
};

/** One shop row. */
export const ShopItemViewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("unit"),
    ...ShopRowSchema,
    cost: CreditsSchema,
    owned: CountSchema,
    unlockMode: z.boolean(),
    packSize: CountSchema,
    /** The side's bot quota, for count-mode reinforcements on a side with humans. */
    botOwned: CountSchema.optional(),
    /** Bot spawns per purchase, alongside botOwned. */
    botPackSize: CountSchema.optional(),
    /** Bot quota bought this turn, alongside botOwned. */
    botBoughtThisRound: CountSchema.optional(),
    unlimited: z.boolean(),
    /** Spawns per battle the comeback bonus adds while it lasts (never spent); 0 without it. */
    comeback: CountSchema,
  }),
  z.object({
    kind: z.literal("upgrade"),
    ...ShopRowSchema,
    tiers: z.array(RungViewSchema),
    ownedIndex: CountSchema,
    labelPrefix: z.string().nullable(),
    /** The rung the comeback bonus lifts this upgrade to in battle while it lasts. */
    comebackIndex: CountSchema.nullable(),
  }),
]);
export type ShopItemView = z.infer<typeof ShopItemViewSchema>;

/** The viewer side's shop. */
export const ShopViewSchema = z.object({
  side: SideSchema,
  factionId: SlugSchema,
  categories: z.array(z.tuple([z.string(), z.string()])),
  items: z.array(ShopItemViewSchema),
  myVote: SlugSchema.nullable(),
  /** True while the side holds the comeback bonus. */
  comeback: z.boolean(),
});
export type ShopView = z.infer<typeof ShopViewSchema>;

/** The viewer side's election. */
export const ElectionViewSchema = z.object({
  status: z.enum(["idle", "petition", "ballot"]),
  standingCount: CountSchema,
  standingNeed: CountSchema,
  eligibleVoters: CountSchema,
  quorum: CountSchema,
  ballotEndsAt: MillisSchema.nullable(),
  ballotTotalSeconds: CountSchema,
  commander: PlayerIdSchema.nullable(),
  commanderName: z.string().nullable(),
  candidates: z.array(
    z.object({
      id: PlayerIdSchema,
      name: z.string(),
      eliminations: CountSchema,
      deaths: CountSchema,
      votesVisible: CountSchema.nullable(),
      isIncumbent: z.boolean(),
    }),
  ),
  myBallot: PlayerIdSchema.nullable(),
  /** True when the viewer may still put their name on the running ballot. */
  canJoinBallot: z.boolean(),
  petitionMinimum: CountSchema,
  teamPlayerCount: CountSchema,
  callBlock: CallBlockSchema.nullable(),
  immuneUntilTurn: CountSchema,
  cooldownUntilTurn: CountSchema,
  showLiveTallies: z.boolean(),
  /** Seconds the turn clock must have left to call a petition; null without a turn limit. */
  callCutoffSeconds: CountSchema.nullable(),
  lastResult: z.tuple([z.string().nullable(), z.boolean()]).nullable(),
  /** The last result's winner seat. */
  lastWinner: PlayerIdSchema.nullable(),
  /** Why the commander cannot hand over now. */
  handOverBlock: HandOverBlockSchema.nullable(),
  /** Who the viewer may hand the office to; empty unless they command the side. */
  successors: z.array(z.object({ id: PlayerIdSchema, name: z.string(), eliminations: CountSchema, deaths: CountSchema })),
});
export type ElectionView = z.infer<typeof ElectionViewSchema>;

/** A side's count-mode stock and unlocks. */
export const StockViewSchema = z.object({
  pool: z.array(z.tuple([SlugSchema, CountSchema])),
  unlocks: z.array(SlugSchema),
});

/** A side's comeback bonus while it lasts, and the ship the map announces it on. */
export const ComebackSchema = z.object({
  /** Battles fought, counting the lost one that gave the bonus. */
  battle: CountSchema,
  /** Null while the side has no ship and waits for its respawn. */
  ship: ShipIdSchema.nullable(),
  /** True when announced in the side's respawn banner. */
  onRespawn: z.boolean(),
});
export type Comeback = z.infer<typeof ComebackSchema>;

/** Faction card per side. */
export const FactionCardSchema = z.object({ id: SlugSchema, name: z.string(), shipCost: CreditsSchema });
export type FactionCard = z.infer<typeof FactionCardSchema>;

/** One side's standing per turn in columns: index `i` of every list belongs to `turns[i]`; the open planning turn is last and live. */
export const TrendViewSchema = z.object({
  turns: z.array(CountSchema),
  credits: z.array(CreditsSchema),
  troops: z.array(CountSchema),
  /** Rungs owned across every upgrade, one line on the graph. */
  upgrades: z.array(CountSchema),
});
export type TrendView = z.infer<typeof TrendViewSchema>;

/** Everything one viewer may see. */
export const CampaignViewSchema = z.object({
  serverTime: MillisSchema,
  turn: CountSchema,
  phase: PhaseNameSchema,
  firstMover: SideSchema,
  resolvingSide: SideSchema.nullable(),
  clock: ClockViewSchema.nullable(),
  waitingFor: z.array(SideSchema),
  lastInaction: CountSchema.nullable(),
  winner: SideSchema.nullable(),
  you: YouViewSchema.nullable(),
  settings: SettingsSchema,
  hosting: z.object({ modsEditable: z.boolean(), play: PlaySchema }),
  /** The side a co-op team plays; the AI plays the other. Null in the other modes. */
  coopSide: SideSchema.nullable(),
  host: z.tuple([PlayerIdSchema, z.string()]).nullable(),
  ended: z.object({ by: z.string() }).nullable(),
  galaxy: GalaxySchema,
  factions: perSide(FactionCardSchema),
  planets: z.array(PlanetViewSchema),
  ownership: perSide(CountSchema),
  fleets: perSide(FleetViewSchema),
  comebacks: perSide(ComebackSchema.nullable()),
  myVote: MyVoteSchema.nullable(),
  commanders: perSide(CommanderRowSchema),
  succession: SuccessionViewSchema.nullable(),
  /** Only the viewer's own side is filled; the enemy's treasury is hidden. */
  treasury: perSide(CreditsSchema.nullable()),
  shop: ShopViewSchema.nullable(),
  election: ElectionViewSchema.nullable(),
  /** Only the viewer's own side is filled; the enemy's stock is hidden. */
  stock: perSide(StockViewSchema.nullable()),
  battle: BattleViewSchema,
  history: z.array(RecordSchema),
  /** Both sides' per-turn trends, live; older servers lack it. */
  trends: perSide(TrendViewSchema).optional(),
  players: z.array(PlayerRowSchema),
  unsynced: z.array(PlayerIdSchema),
});
export type CampaignView = z.infer<typeof CampaignViewSchema>;
