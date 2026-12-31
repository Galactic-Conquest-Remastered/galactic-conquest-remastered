// What changed, in order, for animation and notices (mirrors gc-domain event.rs and the battle records).
import { z } from "zod";
import {
  CountSchema,
  CreditsSchema,
  PlanetIdSchema,
  PlayerIdSchema,
  ShipIdSchema,
  SideSchema,
  SlugSchema,
} from "./primitives.js";

/** Orbit or ground. */
export const StageSchema = z.enum(["orbit", "ground"]);
export type Stage = z.infer<typeof StageSchema>;

/** A battle declared by a ship's arrival. */
export const FightSchema = z.object({
  planet: PlanetIdSchema,
  attacker: SideSchema,
  attackerShip: ShipIdSchema,
  defender: SideSchema,
  stage: StageSchema,
  map: z.string(),
  mode: z.string(),
});
export type Fight = z.infer<typeof FightSchema>;

const PerPlayerSchema = z.record(PlayerIdSchema, CountSchema);

/** One finished battle in the campaign history. */
export const RecordSchema = z.object({
  fight: FightSchema,
  winner: SideSchema,
  kills: PerPlayerSchema,
  assists: PerPlayerSchema,
  eliminations: PerPlayerSchema,
  deaths: PerPlayerSchema,
  score: PerPlayerSchema,
  placements: PerPlayerSchema,
  durationSeconds: z.number().optional(),
});
export type BattleRecord = z.infer<typeof RecordSchema>;

/** A shop purchase: what, for how much, and whether the row is done for the round. */
export const PurchaseSchema = z.object({
  item: SlugSchema,
  name: z.string(),
  tierLabel: z.string().optional(),
  qty: CountSchema.optional(),
  botQty: CountSchema.optional(),
  price: CreditsSchema,
  exhausted: z.boolean(),
});
export type Purchase = z.infer<typeof PurchaseSchema>;

/** Why a side's treasury grew. */
export const IncomeSourceSchema = z.enum(["conquered", "captured", "attackLost", "defended", "trade"]);
export type IncomeSource = z.infer<typeof IncomeSourceSchema>;

/** Which stock of a side a battle loss came out of: its players' team stock or the bot quota. */
export const StockOwnerSchema = z.enum(["players", "bots"]);

/** A closed ballot. */
export const BallotResultSchema = z.object({
  winner: PlayerIdSchema.nullable(),
  tallies: PerPlayerSchema,
  quorumMet: z.boolean(),
  decision: z.enum(["plurality", "quorum_failed", "tie_incumbent", "tie_earliest"]),
});

/** Why the office changed hands without a ballot. */
export const SuccessionReasonSchema = z.enum(["disconnected", "left", "handover"]);

/** One change worth showing. */
export const CampaignEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("playerJoined"), player: PlayerIdSchema }),
  z.object({ type: z.literal("playerLeft"), player: PlayerIdSchema }),
  z.object({ type: z.literal("campaignStarted") }),
  z.object({ type: z.literal("turnStarted"), turn: CountSchema }),
  z.object({
    type: z.literal("shipMoved"),
    side: SideSchema,
    ship: ShipIdSchema,
    from: PlanetIdSchema,
    to: PlanetIdSchema,
  }),
  z.object({
    type: z.literal("shipBuilt"),
    side: SideSchema,
    ship: ShipIdSchema,
    planet: PlanetIdSchema,
    price: CreditsSchema,
  }),
  z.object({ type: z.literal("shipDestroyed"), side: SideSchema, ship: ShipIdSchema, planet: PlanetIdSchema }),
  z.object({
    type: z.literal("shipRespawned"),
    side: SideSchema,
    ship: ShipIdSchema,
    planet: PlanetIdSchema.nullable(),
    /** True when the side's new comeback bonus is announced on this ship. */
    comeback: z.boolean(),
  }),
  z.object({
    type: z.literal("shipRespawning"),
    side: SideSchema,
    ship: ShipIdSchema,
    planet: PlanetIdSchema.nullable(),
    /** Turns until the ship is back. */
    turns: CountSchema,
  }),
  z.object({ type: z.literal("comebackGained"), side: SideSchema, ship: ShipIdSchema.nullable() }),
  z.object({
    type: z.literal("planetCaptured"),
    planet: PlanetIdSchema,
    from: SideSchema.nullable(),
    to: SideSchema,
  }),
  z.object({ type: z.literal("itemBought"), side: SideSchema, purchase: PurchaseSchema }),
  z.object({
    type: z.literal("creditsEarned"),
    side: SideSchema,
    amount: CreditsSchema,
    source: IncomeSourceSchema,
    planet: PlanetIdSchema.nullable(),
  }),
  z.object({
    type: z.literal("stockLost"),
    side: SideSchema,
    owner: StockOwnerSchema,
    item: SlugSchema,
    name: z.string(),
    /** Spawns the battle took. */
    count: CountSchema,
  }),
  z.object({ type: z.literal("battleDeclared"), fight: FightSchema }),
  z.object({ type: z.literal("battleEnded"), fight: FightSchema, winner: SideSchema }),
  z.object({ type: z.literal("ballotClosed"), side: SideSchema, result: BallotResultSchema }),
  z.object({ type: z.literal("commanderSeated"), side: SideSchema, player: PlayerIdSchema }),
  z.object({
    type: z.literal("commanderReplaced"),
    side: SideSchema,
    previous: PlayerIdSchema,
    successor: PlayerIdSchema,
    reason: SuccessionReasonSchema,
  }),
  z.object({ type: z.literal("campaignWon"), winner: SideSchema }),
  z.object({ type: z.literal("campaignEnded") }),
  /** The host loaded a save: the campaign went back to it, so nothing that happened since still holds. */
  z.object({ type: z.literal("saveLoaded"), name: z.string() }),
]);
export type CampaignEvent = z.infer<typeof CampaignEventSchema>;
export type CampaignEventType = CampaignEvent["type"];
