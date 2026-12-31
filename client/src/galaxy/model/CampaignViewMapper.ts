// Maps the view's stock, standings, settings, and owned bonuses into the Campaign tab and scoreboards.
import type { Side } from "../../net/wire/primitives.js";
import type { BonusView, CampaignView, PlayerRow, Score } from "../../net/wire/view.js";
import type {
  ActiveBonusView,
  CampaignSettingsSummaryView,
  CampaignStockGroupView,
  CampaignTrendsView,
  CampaignViewState,
  MatchRosterRowView,
  PersonalRecordView,
  ScoreRowView,
} from "./types.js";
import { bonusCounts, shopRuns } from "./PlanetBonuses.js";
import { packCount } from "@shared/galaxy/bonuses.js";

const GROUP_ICON: Record<string, CampaignStockGroupView["icon"]> = {
  reinforcements: "users",
  heroes: "crown",
  vehicles: "truck",
  upgrades: "layers",
  "star-cards": "layers",
  guns: "layers",
};

/** Builds Campaign tab and scoreboard rows. */
export class CampaignViewMapper {
  private static _instance: CampaignViewMapper | undefined;

  private constructor() {}

  /** Shared campaign view mapper. */
  static get instance(): CampaignViewMapper {
    CampaignViewMapper._instance ??= new CampaignViewMapper();
    return CampaignViewMapper._instance;
  }

  /** Maps campaign panel and scoreboard data for the viewer. */
  map(view: CampaignView): CampaignViewState {
    const side = view.you?.side ?? null;
    const credits = side ? (view.treasury[side] ?? 0) : 0;
    return {
      activeBonuses: side ? this.activeBonuses(view, side) : [],
      sideCredits: credits,
      treasury: { credits },
      planetsOwned: side ? view.ownership[side] : 0,
      planetsTotal: view.planets.filter((planet) => planet.capturable).length,
      commanderName: side ? view.commanders[side].name : null,
      canCallElection: view.election !== null && view.election.callBlock === null && !(view.you?.isCommander ?? false),
      isCommander: view.you?.isCommander ?? false,
      stockGroups: side ? this.stockGroups(view, side) : [],
      settings: this.settingsSummary(view),
      personalRecord: this.personalRecord(view),
      scoreboard: this.scoreboard(view),
      roster: this.roster(view),
      trends: this.trends(view),
    };
  }

  /** Both sides' trends as the server sent them; empty series when an older server sent none. */
  private trends(view: CampaignView): CampaignTrendsView {
    const side = (each: Side) => {
      const trend = view.trends?.[each];
      return {
        factionName: view.factions[each].name,
        turns: trend?.turns ?? [],
        credits: trend?.credits ?? [],
        troops: trend?.troops ?? [],
        upgrades: trend?.upgrades ?? [],
      };
    };
    return { viewerSide: view.you?.side ?? null, sides: { a: side("a"), b: side("b") } };
  }

  /** One row per bonus on worlds the side owns whose faction scope includes it. */
  private activeBonuses(view: CampaignView, side: Side): ActiveBonusView[] {
    const faction = view.factions[side].id;
    const names = new Map(view.galaxy.planets.map((planet) => [planet.id, planet.name]));
    return view.planets
      .filter((planet) => planet.capturable && planet.owner === side)
      .flatMap((planet) =>
        planet.bonuses
          .filter((bonus) => bonusCounts(bonus, shopRuns(view.settings)) && (bonus.factions === null || bonus.factions.includes(faction)))
          .map((bonus, i) => this.bonusRow(bonus, `${planet.id}:${i}`, names.get(planet.id) ?? planet.id)),
      );
  }

  /** Label and value of one active bonus. */
  private bonusRow(bonus: BonusView, key: string, source: string): ActiveBonusView {
    switch (bonus.type) {
      case "shop-discount":
        return { key, label: `${bonus.itemName} discount`, source, value: `-${bonus.percent}%` };
      case "unlock":
        return { key, label: `${bonus.itemName} unlock`, source, value: bonus.free ? "Free" : "Shop" };
      case "grant":
        return { key, label: `${bonus.itemName} grant`, source, value: `+${bonus.inPacks ? packCount(bonus.qty) : bonus.qty}` };
      case "battle-income":
        return { key, label: "Battle income", source, value: `+${bonus.percent}%` };
      case "shipyard":
        return { key, label: "Shipyard", source, value: bonus.percent > 0 ? `Ships -${bonus.percent}%` : "" };
      case "trade-hub":
        return { key, label: "Trade hub", source, value: `+${bonus.credits.toLocaleString("en-US")} / turn` };
      case "recruitment-center":
        return { key, label: `${bonus.itemName} recruits`, source, value: `+${bonus.amount}${bonus.inPercent ? "%" : ""} per pack` };
    }
  }

  /** The side's team stock grouped by shop category. */
  private stockGroups(view: CampaignView, side: Side): CampaignStockGroupView[] {
    const rows = new Map((view.shop?.items ?? []).map((item) => [item.id, item]));
    const groups = new Map<string, CampaignStockGroupView>();
    for (const [id, count] of view.stock[side]?.pool ?? []) {
      const item = rows.get(id);
      if (!item || count <= 0) continue;
      const group = groups.get(item.category) ?? {
        title: titleCase(item.category),
        total: "0",
        icon: GROUP_ICON[item.category] ?? "users",
        rows: [],
      };
      group.rows.push({ name: item.name, count });
      groups.set(item.category, group);
    }
    for (const group of groups.values()) {
      group.rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      group.total = String(group.rows.reduce((sum, row) => sum + row.count, 0));
    }
    return [...groups.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  /** Campaign settings headline. */
  private settingsSummary(view: CampaignView): CampaignSettingsSummaryView {
    const settings = view.settings;
    return {
      campaignName: settings.name,
      matchup: `${view.factions.a.name} vs ${view.factions.b.name}`,
      galaxyName: view.galaxy.name,
      turnSeconds: settings.gameplay.turnSeconds,
      maxPlayers: settings.maxPlayers,
      winCondition: settings.winCondition,
      maxShips: settings.gameplay.maxShips,
    };
  }

  /** The viewer's own record. */
  private personalRecord(view: CampaignView): PersonalRecordView {
    const row = view.players.find((player) => player.id === view.you?.id);
    const score = row?.score ?? EMPTY_SCORE;
    const totalSeconds = view.history.reduce((sum, record) => sum + (record.durationSeconds ?? 0), 0);
    return {
      gcRank: row?.standing?.rank ?? null,
      totalRanked: row?.standing?.total ?? view.players.filter((player) => player.standing).length,
      teamRank: row?.standing?.teamRank ?? null,
      teamSize: row?.standing?.teamSize ?? 0,
      ...this.stats(score),
      battlesPlayed: score.battlesPlayed,
      battlesWon: score.battlesWon,
      battlesLost: score.battlesLost,
      timePlayed: formatPlayTime(totalSeconds),
    };
  }

  /** Sided players by campaign rank. */
  private scoreboard(view: CampaignView): ScoreRowView[] {
    return view.players
      .filter((player): player is PlayerRow & { side: Side } => player.side !== null)
      .map((player) => ({
        id: player.id,
        name: player.name,
        side: player.side,
        you: player.id === view.you?.id,
        ...this.stats(player.score),
        gcRank: player.standing?.rank ?? null,
      }))
      .sort((a, b) => rankOrder(a.gcRank) - rankOrder(b.gcRank));
  }

  /** Connected seats for the Tab scoreboard (offline seats are out of the game); observers last. */
  private roster(view: CampaignView): MatchRosterRowView[] {
    return view.players
      .filter((player) => player.connected)
      .map((player) => ({
        id: player.id,
        name: player.name,
        side: player.role === "observer" ? null : player.side,
        you: player.id === view.you?.id,
        commander: player.isCommander,
        connected: player.connected,
        connectionStatus: player.health.status,
        rttMs: player.health.rttMs,
        badConnection: player.isCommander && view.commanders[player.side ?? "a"].badConnection,
        ...this.stats(player.score),
        gcRank: player.standing?.rank ?? null,
      }))
      .sort((a, b) => {
        if ((a.side === null) !== (b.side === null)) return a.side === null ? 1 : -1;
        return rankOrder(a.gcRank) - rankOrder(b.gcRank);
      });
  }

  /** Totals with K/D and average place formatted for display. */
  private stats(score: Score) {
    return {
      kills: score.kills,
      assists: score.assists,
      eliminations: score.eliminations,
      deaths: score.deaths,
      kd: (score.deaths <= 0 ? score.eliminations : score.eliminations / score.deaths).toFixed(2),
      score: score.score,
      avgPlacement: score.battlesPlayed > 0 && score.placementSum > 0 ? score.placementSum / score.battlesPlayed : null,
    };
  }
}

const EMPTY_SCORE: Score = {
  kills: 0,
  assists: 0,
  eliminations: 0,
  deaths: 0,
  score: 0,
  battlesPlayed: 0,
  battlesWon: 0,
  battlesLost: 0,
  placementSum: 0,
  placements: [],
};

/** Sort key for a rank; unranked rows go last. */
function rankOrder(rank: number | null): number {
  return rank ?? Number.MAX_SAFE_INTEGER;
}

/** `star-cards` to `Star Cards`. */
function titleCase(slug: string): string {
  return slug
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Play time with units: "42s", "14m 05s", "3h 14m", or "2d 3h 14m"; leading zero units are dropped. */
export function formatPlayTime(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}
