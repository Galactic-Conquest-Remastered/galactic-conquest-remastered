// Maps the server's CampaignView and recent events into the galaxy scene and HUD view state.
import type { EventLog } from "../../net/EventLog.js";
import type { Galaxy, Planet } from "../../net/wire/galaxy.js";
import type { Side } from "../../net/wire/primitives.js";
import type { BonusView, CampaignView, Comeback, CommanderRow, FleetView, PlanetView } from "../../net/wire/view.js";
import { EffectFeed } from "./EffectFeed.js";
import { bonusCounts, shopRuns } from "./PlanetBonuses.js";
import { MAP_SPREAD } from "./presentation.js";
import { SidePresentation } from "./SidePresentation.js";
import type {
  BattleLastResultView,
  BattleStatusView,
  ComebackView,
  CommanderRowView,
  CommanderSuccessionView,
  GalaxyFleetView,
  GalaxyPlanetView,
  GalaxyViewState,
  MyFleetVote,
  PlanetBonusView,
} from "./types.js";

export type GalaxyViewContext = {
  view: CampaignView;
  events: EventLog;
  /** Server-clock now, for the live turn countdown. */
  nowMs?: number;
};

/** Builds galaxy map view data from one viewer's CampaignView. */
export class GalaxyViewMapper {
  private static _instance: GalaxyViewMapper | undefined;

  private constructor() {}

  /** Shared galaxy view mapper. */
  static get instance(): GalaxyViewMapper {
    GalaxyViewMapper._instance ??= new GalaxyViewMapper();
    return GalaxyViewMapper._instance;
  }

  /** Maps the view and the connected seat into GalaxyViewState. */
  map(context: GalaxyViewContext): GalaxyViewState {
    const { view, events } = context;
    const viewerSide = view.you?.side ?? null;
    const feed = EffectFeed.instance;
    const planetNames = new Map(view.galaxy.planets.map((planet) => [planet.id, planet.name]));
    return {
      turn: view.turn,
      phase: view.phase,
      resolutionFirstMover: view.firstMover,
      resolutionActiveSide: view.resolvingSide,
      secondsLeft: this.secondsLeft(view, context.nowMs ?? Date.now()),
      turnClock: {
        lengthSeconds: this.untimed(view) ? 0 : view.settings.gameplay.turnSeconds,
        deadlineMs: view.clock?.deadline ?? null,
        pausedRemainingMs: view.clock?.pausedRemainingMs ?? null,
      },
      viewerSide,
      viewerPlayerId: view.you?.id ?? null,
      viewerRole: view.you?.role ?? null,
      voters: view.election?.teamPlayerCount ?? 0,
      treasury: { credits: viewerSide ? (view.treasury[viewerSide] ?? 0) : 0 },
      ownership: view.ownership,
      defaultZoom: view.galaxy.cameraZoom,
      planets: this.planets(view),
      lanes: view.galaxy.lanes.map(([a, b]) => [a, b]),
      fleets: (["a", "b"] as const).map((side) => this.fleet(view, side, view.fleets[side])),
      commanders: (["a", "b"] as const).map((side) => this.commander(side, view.commanders[side])),
      winner: view.winner,
      isCommander: view.you?.isCommander ?? false,
      myVote: this.myVote(view),
      factions: view.factions,
      destructions: feed.destructions(events, view.turn),
      captures: feed.captures(events, view.turn),
      creditChanges: viewerSide ? feed.creditChanges(events, viewerSide, (id) => planetNames.get(id) ?? id) : [],
      motionUntil: events.playbackUntil,
      battle: this.battle(view),
      commanderSuccession: this.succession(view),
      waitingFor: view.waitingFor,
      lastInaction: view.lastInaction,
      comebacks: {
        a: this.comeback(view.comebacks.a),
        b: this.comeback(view.comebacks.b),
      },
    };
  }

  /** Galaxy layout joined with each planet's live marks. */
  private planets(view: CampaignView): GalaxyPlanetView[] {
    const live = new Map(view.planets.map((row) => [row.id, row]));
    return view.galaxy.planets.flatMap((def) => {
      const row = live.get(def.id);
      return row ? [this.planet(view.galaxy, def, row, shopRuns(view.settings))] : [];
    });
  }

  /** One planet for the scene and the planet card. */
  private planet(galaxy: Galaxy, def: Planet, row: PlanetView, hasShop: boolean): GalaxyPlanetView {
    const { layout } = def;
    const tuned = [layout.seed, layout.relief, layout.erosionColor, layout.clouds, layout.lights, layout.tilt].some((value) => value !== undefined);
    return {
      id: def.id,
      name: def.name,
      owner: row.owner,
      capturable: row.capturable,
      look: layout.look,
      x: layout.x * MAP_SPREAD,
      z: layout.z * MAP_SPREAD,
      y: layout.y ?? 0,
      radius: layout.radius * (galaxy.planetScale ?? 1),
      battleReward: row.attackWin,
      bonuses: row.bonuses.filter((bonus) => bonusCounts(bonus, hasShop)).map((bonus) => this.bonus(bonus)),
      attackWinReward: row.attackWin,
      attackLossReward: row.attackLoss,
      conquerReward: row.conquer,
      blurb: layout.blurb,
      hero: def.hero,
      tuning: tuned
        ? { seed: layout.seed, relief: layout.relief, erosionColor: layout.erosionColor, clouds: layout.clouds, lights: layout.lights, tilt: layout.tilt }
        : undefined,
      isCapital: row.isCapital,
      contested: row.contested,
      inBattle: row.inBattle,
      fleetsPresent: row.fleetsPresent,
    };
  }

  /** A bonus row without the wire's null faction scope. */
  private bonus(bonus: BonusView): PlanetBonusView {
    const { factions, ...rest } = bonus;
    return factions ? { ...rest, factions } : rest;
  }

  /** Seconds left on the planning clock, counted down live against the server clock. */
  private secondsLeft(view: CampaignView, nowMs: number): number {
    const clock = view.clock;
    if (!clock) return 0;
    if (clock.pausedRemainingMs !== null) return Math.ceil(clock.pausedRemainingMs / 1000);
    if (clock.deadline !== null) return Math.max(0, Math.ceil((clock.deadline - nowMs) / 1000));
    return clock.secondsLeft;
  }

  /** True when the planning clock runs with no time limit (singleplayer, or turnSeconds 0): neither a deadline nor a paused remainder. */
  private untimed(view: CampaignView): boolean {
    const clock = view.clock;
    return clock !== null && clock.deadline === null && clock.pausedRemainingMs === null;
  }

  /** One side's fleet; enemy orders and votes arrive already hidden. */
  private fleet(view: CampaignView, side: Side, fleet: FleetView): GalaxyFleetView {
    return {
      id: side,
      side,
      name: SidePresentation.instance.fleetLabel(view, side),
      ships: fleet.ships.map((ship) => ({
        id: ship.id,
        planetId: ship.planet,
        order: ship.order ? { kind: "move", to: ship.order } : null,
        destroyed: ship.destroyed,
        purchasedTurn: ship.purchasedTurn,
        regeneratedTurn: ship.regeneratedTurn,
        votes: ship.votes,
      })),
      respawning: fleet.respawning && { shipId: fleet.respawning.id, planetId: fleet.respawning.planet, turns: fleet.respawning.turns },
      done: fleet.done,
      holdVotes: fleet.holdVotes,
      shipCost: fleet.shipCost,
      maxShips: fleet.maxShips,
    };
  }

  /** A side's comeback bonus with the wire's ship id renamed. */
  private comeback(comeback: Comeback | null): ComebackView | null {
    return comeback ? { battle: comeback.battle, shipId: comeback.ship, onRespawn: comeback.onRespawn } : null;
  }

  /** One commander row. */
  private commander(side: Side, row: CommanderRow): CommanderRowView {
    return {
      side,
      playerId: row.player,
      name: row.name,
      done: row.done,
      connectionStatus: row.health.status,
      rttMs: row.health.rttMs,
      losingSince: row.health.losingSince,
      graceSecondsLeft: row.graceSecondsLeft,
      badConnection: row.badConnection,
    };
  }

  /** The viewer's one advisory move vote, if any. */
  private myVote(view: CampaignView): MyFleetVote | null {
    return view.myVote?.kind === "move" ? { fleetId: view.myVote.ship, target: view.myVote.to } : null;
  }

  /** The latest auto-succession notice on the viewer's side. */
  private succession(view: CampaignView): CommanderSuccessionView | null {
    const side = view.you?.side;
    const notice = view.succession;
    if (!side || !notice) return null;
    return {
      key: notice.key,
      side,
      previousName: notice.previousName,
      successorId: notice.successor,
      successorName: notice.successorName,
      isLocalSuccessor: notice.isYou,
      reason: notice.reason,
      turn: notice.turn,
    };
  }

  /** Battle chip state plus the last finished battle's own result. */
  private battle(view: CampaignView): BattleStatusView {
    const battle = view.battle;
    const viewerSide = view.you?.side ?? null;
    const planetName = battle.planet ? this.planetName(view, battle.planet) : null;
    const ended = battle.kind === "ended";
    return {
      kind: battle.kind,
      stage: battle.stage,
      planetId: battle.planet,
      planetName,
      label: battle.kind !== "idle" && planetName ? this.label(battle.stage, planetName) : null,
      viewerParticipates: battle.viewerParticipates,
      outcome: ended && battle.winner ? this.outcome(viewerSide, battle.winner) : null,
      winner: battle.winner,
      winnerName: battle.winner ? view.factions[battle.winner].name : null,
      eliminations: ended ? battle.eliminations : null,
      deaths: ended ? battle.deaths : null,
      historyCount: battle.historyCount,
      kyberError: battle.kyberError,
      lastResult: this.lastResult(view, viewerSide),
      finalBattle: battle.finalBattle,
    };
  }

  /** The newest history record as the result card shows it. */
  private lastResult(view: CampaignView, viewerSide: Side | null): BattleLastResultView | null {
    const record = view.history.at(-1);
    if (!record) return null;
    const me = view.you?.id;
    const mine = (bag: Record<string, number>) => (viewerSide && me && bag[me] !== undefined ? bag[me]! : null);
    return {
      outcome: this.outcome(viewerSide, record.winner),
      winner: record.winner,
      winnerName: view.factions[record.winner].name,
      planetId: record.fight.planet,
      label: this.label(record.fight.stage, this.planetName(view, record.fight.planet)),
      eliminations: mine(record.eliminations),
      deaths: mine(record.deaths),
    };
  }

  /** Victory, defeat, or spectator for the viewer. */
  private outcome(viewerSide: Side | null, winner: Side): "victory" | "defeat" | "spectator" {
    if (!viewerSide) return "spectator";
    return winner === viewerSide ? "victory" : "defeat";
  }

  /** "Orbit battle · Naboo". */
  private label(stage: "orbit" | "ground" | null, planetName: string): string {
    return `${stage === "orbit" ? "Orbit" : "Ground"} battle · ${planetName}`;
  }

  /** Display name of a planet id. */
  private planetName(view: CampaignView, id: string): string {
    return view.galaxy.planets.find((planet) => planet.id === id)?.name ?? id;
  }
}
