// Zod schema for the full boardgame.io G state object.
import { z } from "zod";
import { ShopCatalogDataSchema } from "../faction/schema.js";
import { NormalizedGalaxySchema } from "../galaxy/schema.js";
import { CampaignSettingsSchema } from "./settings.js";

export const SideSchema = z.enum(["a", "b"]);
export type Side = z.infer<typeof SideSchema>;

export const TurnPhaseSchema = z.enum([
  "lobby",
  "planning",
  "resolving",
  "battle",
  "aftermath",
  "gameover",
]);
export type TurnPhase = z.infer<typeof TurnPhaseSchema>;

export const PlayerRoleSchema = z.enum(["player", "observer"]);
export type PlayerRole = z.infer<typeof PlayerRoleSchema>;

export const FleetVoteTargetSchema = z.string().min(1);

/** An advisory vote to move one ship to a lane-adjacent planet this turn. */
export const FleetMoveVoteSchema = z.object({
  fleetId: z.string().min(1),
  target: FleetVoteTargetSchema,
});

export type FleetMoveVote = z.infer<typeof FleetMoveVoteSchema>;

/** An advisory vote for the side to make no move this turn. */
export const HoldVoteSchema = z.object({
  hold: z.literal(true),
});

export type HoldVote = z.infer<typeof HoldVoteSchema>;

/** One player's single advisory turn vote: one ship move, or hold. */
export const FleetVoteRecordSchema = z.union([FleetMoveVoteSchema, HoldVoteSchema]);

export type FleetVoteRecord = z.infer<typeof FleetVoteRecordSchema>;

export const CampaignBlockSchema = z.object({
  settings: CampaignSettingsSchema,
  bannedPlayerIds: z.array(z.string()).default([]),
  /** Display name of the OPAQUE host seat for lobby UI (not secret). */
  hostDisplayName: z.string().min(1).optional(),
  /** boardgame.io player id of the host seat when hostDisplayName is set. */
  hostPlayerId: z.string().min(1).optional(),
  /** Set when the local host left and shut down the campaign server. */
  endedReason: z.enum(["host-left"]).optional(),
  /** Display name of the host who ended the campaign. */
  endedByName: z.string().min(1).optional(),
});

export const PlayerStateSchema = z.object({
  name: z.string(),
  side: SideSchema.nullable(),
  role: PlayerRoleSchema,
  connected: z.boolean(),
  kyberUserId: z.string().min(1).optional(),
  personaName: z.string().min(1).optional(),
});

/** Live planet row: capturable is fixed from the file; owner changes. */
export const PlanetStateSchema = z.object({
  capturable: z.boolean(),
  owner: SideSchema.nullable(),
});

export type PlanetState = z.infer<typeof PlanetStateSchema>;

const MoveFleetOrderSchema = z.object({
  kind: z.literal("move"),
  to: z.string().min(1),
  lockedAt: z.number(),
});

/** Fleet move order. A bare `{ to, lockedAt }` from older saves parses as a move. */
export const FleetOrderSchema = z.preprocess((input) => {
  if (
    typeof input === "object" &&
    input !== null &&
    !("kind" in input) &&
    "to" in input
  ) {
    return { kind: "move", ...input };
  }
  return input;
}, MoveFleetOrderSchema);

export type FleetOrder = z.infer<typeof FleetOrderSchema>;

export const FleetShipSchema = z.object({
  id: z.string().min(1),
  planetId: z.string().min(1).nullable(),
  order: FleetOrderSchema.nullable(),
  destroyedThisTurn: z.boolean(),
  purchasedTurn: z.number().int().min(1).nullable().optional(),
  regeneratedTurn: z.number().int().min(1).nullable().optional(),
});

export type FleetShip = z.infer<typeof FleetShipSchema>;

/** One side's ships and planning-done flag. */
export const SideFleetsStateSchema = z.object({
  ships: z.array(FleetShipSchema),
  done: z.boolean(),
  nextSeq: z.number().int().min(1).optional(),
});

export type SideFleetsState = z.infer<typeof SideFleetsStateSchema>;

/** Single shared team treasury per side. */
export const TreasurySideSchema = z.object({
  credits: z.number().int().min(0),
});

/** Shop item permanent and per-round purchase progress. */
export const ShopItemProgressSchema = z.object({
  boughtQty: z.number().int().min(0),
  boughtSpend: z.number().int().min(0),
  boughtThisRound: z.number().int().min(0).default(0),
  boughtSpendThisRound: z.number().int().min(0).default(0),
});

/** Recorded commander purchase event within the current planning window. */
export const ShopBuyEventSchema = z.object({
  seq: z.number().int().min(1),
  itemId: z.string().min(1),
  itemName: z.string().min(1),
  tierLabel: z.string().min(1).optional(),
  qty: z.number().int().min(1).optional(),
  price: z.number().int().min(0),
  exhaustedForRound: z.boolean(),
});

export type ShopBuyEvent = z.infer<typeof ShopBuyEventSchema>;

export const HoldingsSchema = z.object({
  counts: z.record(z.string(), z.number().int().min(0)),
});

export const SideFactionSnapshotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  shipCost: z.number().int().nonnegative(),
});

export const ActiveSideTurnSchema = z.object({
  done: z.boolean(),
});

export const TurnStateSchema = z.object({
  number: z.number().int().min(0),
  phase: TurnPhaseSchema,
  startedAt: z.number(),
  deadline: z.number().nullable(),
  remainingMs: z.number().nullable(),
  /** Frozen effective players per side for this turn's shop pack scaling. */
  packPlayersPerSide: z.number().int().min(1).optional(),
  activeSides: z.object({
    a: ActiveSideTurnSchema,
    b: ActiveSideTurnSchema,
  }),
});

export const CommanderOfficeSchema = z.object({
  playerId: z.string().nullable(),
  seatedTurn: z.number().int().nullable(),
});

export const ElectionStatusSchema = z.enum(["idle", "petition", "ballot"]);

export const ElectionLastResultSchema = z.object({
  winnerId: z.string().nullable(),
  tallies: z.record(z.string(), z.number().int().min(0)),
  quorumMet: z.boolean(),
  reason: z.enum([
    "plurality",
    "quorum_failed",
    "tie_incumbent",
    "tie_earliest",
  ]),
});

export const ElectionTriggerSchema = z.enum(["manual"]);
export type ElectionTrigger = z.infer<typeof ElectionTriggerSchema>;

export const CommanderSuccessionReasonSchema = z.enum(["disconnected", "left", "handover"]);
export type CommanderSuccessionReason = z.infer<
  typeof CommanderSuccessionReasonSchema
>;

export const CommanderSuccessionSchema = z.object({
  side: SideSchema,
  previousId: z.string().nullable(),
  previousName: z.string(),
  successorId: z.string(),
  successorName: z.string(),
  reason: CommanderSuccessionReasonSchema,
  turn: z.number().int(),
  at: z.number(),
});
export type CommanderSuccession = z.infer<typeof CommanderSuccessionSchema>;

export const SideElectionSchema = z.object({
  status: ElectionStatusSchema,
  standing: z.array(z.string()),
  calledAtTurn: z.number().int(),
  opensAt: z.number(),
  ballotEndsAt: z.number(),
  candidates: z.array(z.string()),
  ballots: z.record(z.string(), z.string()),
  cooldownUntilTurn: z.number().int(),
  immuneUntilTurn: z.number().int(),
  caller: z.string().nullable(),
  pendingCommanderId: z.string().nullable(),
  autoBallot: z.boolean(),
  trigger: ElectionTriggerSchema.optional(),
  lastResult: ElectionLastResultSchema.nullable(),
});

export const BattleStageSchema = z.enum(["orbit", "ground"]);

export type BattleStage = z.infer<typeof BattleStageSchema>;

export const PlanetBattleItemSchema = z.preprocess(
  (input) => {
    if (
      typeof input === "object" &&
      input !== null &&
      !("attackerFleetId" in input) &&
      "attackerSide" in input
    ) {
      return { ...input, attackerFleetId: "1" };
    }
    return input;
  },
  z.object({
    kind: z.literal("planet"),
    planetId: z.string().min(1),
    attackerSide: SideSchema,
    attackerFleetId: z.string().min(1),
    defenderSide: SideSchema,
    stage: BattleStageSchema,
    map: z.string().min(1),
    mode: z.string().min(1),
  }),
);

export const BattleItemSchema = PlanetBattleItemSchema;

export type BattleItem = z.infer<typeof BattleItemSchema>;

export const ResultSummarySchema = z.object({
  battleItem: BattleItemSchema,
  winnerSide: SideSchema,
  kills: z.record(z.string(), z.number().int().min(0)).optional(),
  assists: z.record(z.string(), z.number().int().min(0)).optional(),
  eliminations: z.record(z.string(), z.number().int().min(0)),
  deaths: z.record(z.string(), z.number().int().min(0)),
  score: z.record(z.string(), z.number().int().min(0)).optional(),
  placements: z.record(z.string(), z.number().int().min(1)).optional(),
  durationSeconds: z.number().nonnegative().optional(),
});

export const ShipDestructionEventSchema = z.object({
  seq: z.number().int().min(1),
  turn: z.number().int().min(0),
  side: SideSchema,
  fleetId: z.string().min(1),
  planetId: z.string().min(1),
  fromPlanetId: z.string().min(1).nullable().optional(),
  /** Side whose move triggered the battle (resolution order for playback). */
  actorSide: SideSchema.optional(),
});

export type ShipDestructionEvent = z.infer<typeof ShipDestructionEventSchema>;

export const PlanetCaptureEventSchema = z.object({
  seq: z.number().int().min(1),
  turn: z.number().int().min(0),
  planetId: z.string().min(1),
  /** Owner before the capture; null for a neutral world. */
  fromSide: SideSchema.nullable(),
  toSide: SideSchema,
  /** Side whose move triggered the battle (resolution order for playback). */
  actorSide: SideSchema.optional(),
});

export type PlanetCaptureEvent = z.infer<typeof PlanetCaptureEventSchema>;

export const BattleStateSchema = z.object({
  queue: z.array(BattleItemSchema),
  current: BattleItemSchema.nullable(),
  kyberServerId: z.string().nullable(),
  /** Why the dedicated server did not become ready. Null while starting or in a match. */
  kyberError: z.string().min(1).nullable().optional(),
  /** Wall-clock ms when client move animations may finish; 0 = none. */
  motionUntil: z.number().default(0),
  history: z.array(ResultSummarySchema),
  /** Monotonic ship destruction events for client explosion playback. */
  destructions: z.array(ShipDestructionEventSchema).default([]),
  /** Monotonic planet-capture events for client color-transition playback. */
  captures: z.array(PlanetCaptureEventSchema).default([]),
});

/** Cursor for sequential fleet-order resolution within a turn. */
export const ResolutionStateSchema = z.object({
  /** Side that moved first this turn (alternates by turn number). */
  firstMover: SideSchema,
  /** Sides still waiting to resolve, in order (first mover then opponent). */
  remainingSides: z.array(SideSchema),
  /** True while a planet battle paused resolution for the head side. */
  pausedForBattle: z.boolean(),
  /** Waiting sides whose ship was destroyed before their resolution step started. */
  destroyedBeforeMove: z.array(SideSchema).default([]),
});

export type ResolutionState = z.infer<typeof ResolutionStateSchema>;

export const ModSyncStatusSchema = z.enum([
  "synced",
  "missing",
  "downloading",
  "failed",
]);
export type ModSyncStatus = z.infer<typeof ModSyncStatusSchema>;

/** One player's self-reported mod sync progress against settings.mods. */
export const ModSyncEntrySchema = z.object({
  synced: z.number().int().min(0),
  total: z.number().int().min(0),
  status: ModSyncStatusSchema,
});
export type ModSyncEntry = z.infer<typeof ModSyncEntrySchema>;

export const ScoreEntrySchema = z.object({
  kills: z.number().int().min(0).default(0),
  assists: z.number().int().min(0).default(0),
  eliminations: z.number().int().min(0),
  deaths: z.number().int().min(0),
  score: z.number().int().min(0).default(0),
  battlesPlayed: z.number().int().min(0).default(0),
  battlesWon: z.number().int().min(0).default(0),
  battlesLost: z.number().int().min(0).default(0),
  /** Sum of per-match scoreboard placements across battles played. */
  placementSum: z.number().int().min(0).default(0),
  /** Chronological per-match scoreboard placements. */
  placements: z.array(z.number().int().min(1)).default([]),
});
export type ScoreEntry = z.infer<typeof ScoreEntrySchema>;

export const ConnectionHealthStatusSchema = z.enum([
  "good",
  "degraded",
  "losing",
  "disconnected",
]);
export type ConnectionHealthStatus = z.infer<
  typeof ConnectionHealthStatusSchema
>;

/** Live server-tracked connection health and ping telemetry for one seat. */
export const PlayerConnectionHealthSchema = z.object({
  status: ConnectionHealthStatusSchema.default("good"),
  rttMs: z.number().int().min(0).nullable().default(null),
  lastSeenAt: z.number().int().min(0).nullable().default(null),
  losingSince: z.number().int().min(0).nullable().default(null),
});
export type PlayerConnectionHealth = z.infer<
  typeof PlayerConnectionHealthSchema
>;

export const GameStateSchema = z.object({
  campaign: CampaignBlockSchema,
  galaxy: NormalizedGalaxySchema,
  factions: z.record(SideSchema, SideFactionSnapshotSchema),
  shopCatalog: z.record(SideSchema, ShopCatalogDataSchema),
  players: z.record(z.string(), PlayerStateSchema),
  planets: z.record(z.string(), PlanetStateSchema),
  fleets: z.record(SideSchema, SideFleetsStateSchema),
  treasury: z.record(SideSchema, TreasurySideSchema),
  shop: z.record(SideSchema, z.record(z.string(), ShopItemProgressSchema)),
  holdings: z.record(z.string(), HoldingsSchema),
  /** Team-shared count-mode stock; applyConsumed debits this before player holdings. */
  sidePool: z.record(SideSchema, z.record(z.string(), z.number().int().min(0))).default({
    a: {},
    b: {},
  }),
  /** Side-wide unlock-mode items; omitted from the Kyber budget (unlimited). */
  sideUnlocks: z.record(SideSchema, z.array(z.string())).default({ a: [], b: [] }),
  /** Advisory shop votes per side (playerID -> itemId, max 1 per non-commander player). */
  shopVotes: z.record(SideSchema, z.record(z.string(), z.string())).default({ a: {}, b: {} }),
  /** Commander shop purchase events this turn for non-commander notifications. */
  shopEvents: z.record(SideSchema, z.array(ShopBuyEventSchema)).default({ a: [], b: [] }),
  turn: TurnStateSchema,
  commanders: z.record(SideSchema, CommanderOfficeSchema),
  /** Advisory turn votes per side (playerID -> one ship move or hold). */
  votes: z.record(SideSchema, z.record(z.string(), FleetVoteRecordSchema)),
  election: z.record(SideSchema, SideElectionSchema),
  battle: BattleStateSchema,
  resolution: ResolutionStateSchema.nullable(),
  score: z.record(z.string(), ScoreEntrySchema),
  winner: SideSchema.nullable(),
  /** Lobby mod sync reports by player id; cleared when mods change. */
  modSync: z.record(z.string(), ModSyncEntrySchema).default({}),
  /** Per-player ping and connection health tracked by the master server. */
  connectionHealth: z.record(z.string(), PlayerConnectionHealthSchema).default({}),
  commanderSuccession: z
    .object({
      a: CommanderSuccessionSchema.nullable(),
      b: CommanderSuccessionSchema.nullable(),
    })
    .optional(),
});

export type GameState = z.infer<typeof GameStateSchema>;

export type SideElection = z.infer<typeof SideElectionSchema>;
export type ShopItemProgress = z.infer<typeof ShopItemProgressSchema>;

/** Default rows for election and shop fields in initial GameState. */
export class GameStateDefaults {
  private static _instance: GameStateDefaults | undefined;

  private constructor() {}

  /** Shared default GameState fragment builder. */
  static get instance(): GameStateDefaults {
    GameStateDefaults._instance ??= new GameStateDefaults();
    return GameStateDefaults._instance;
  }

  /** Default election machine state for one side. */
  emptySideElection(): SideElection {
    return {
      status: "idle",
      standing: [],
      calledAtTurn: 0,
      opensAt: 0,
      ballotEndsAt: 0,
      candidates: [],
      ballots: {},
      cooldownUntilTurn: 0,
      immuneUntilTurn: 0,
      caller: null,
      pendingCommanderId: null,
      autoBallot: false,
      lastResult: null,
    };
  }

  /** Empty shop progress row for one catalog item. */
  emptyShopItemProgress(): ShopItemProgress {
    return {
      boughtQty: 0,
      boughtSpend: 0,
      boughtThisRound: 0,
      boughtSpendThisRound: 0,
    };
  }
}
