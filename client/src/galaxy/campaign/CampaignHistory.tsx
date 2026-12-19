// History subtab of the Campaign tab: one side's credits, troops or total upgrades per turn, with team and metric pickers.
import { useState } from "react";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import type { Side } from "../../net/wire/primitives.js";
import { Segment } from "../../screens/CampaignSettingsScreen.js";
import type { CampaignTrendsView, SideTrendView } from "../model/types.js";
import { TrendChart } from "./TrendChart.js";
import { valueAxis } from "./trendScale.js";
import "./CampaignHistory.css";

/** What the graph plots. */
type Metric = "credits" | "troops" | "upgrades";

const METRICS: readonly { id: Metric; label: string }[] = [
  { id: "credits", label: "Credits" },
  { id: "troops", label: "Troops" },
  { id: "upgrades", label: "Upgrades" },
];

/** Each metric's series, number text and whether its axis counts whole steps. */
const SERIES: Record<Metric, { values: (trend: SideTrendView) => number[]; format: (value: number) => string; whole: boolean }> = {
  credits: { values: (trend) => trend.credits, format: formatCredits, whole: false },
  troops: { values: (trend) => trend.troops, format: String, whole: true },
  upgrades: { values: (trend) => trend.upgrades, format: String, whole: true },
};

type CampaignHistoryProps = {
  trends: CampaignTrendsView;
  /** True when the campaign runs Battlefront+, which has no upgrades to graph. */
  battlefrontPlus?: boolean;
};

// Team and metric pickers over the chart of the picked side.
export function CampaignHistory({ trends, battlefrontPlus = false }: CampaignHistoryProps) {
  const own = trends.viewerSide;
  const [side, setSide] = useState<Side>(own ?? "a");
  const [metric, setMetric] = useState<Metric>("credits");
  const metrics = battlefrontPlus ? METRICS.filter((each) => each.id !== "upgrades") : METRICS;
  const activeMetric: Metric = battlefrontPlus && metric === "upgrades" ? "credits" : metric;
  const teams: readonly { id: Side; label: string }[] = own
    ? [
        { id: own, label: "Your team" },
        { id: own === "a" ? "b" : "a", label: "Enemy" },
      ]
    : [
        { id: "a", label: trends.sides.a.factionName },
        { id: "b", label: trends.sides.b.factionName },
      ];
  const trend = trends.sides[side];
  const teamLabel = teams.find((team) => team.id === side)?.label ?? "";
  const label = metrics.find((each) => each.id === activeMetric)?.label ?? "";
  const { format, whole } = SERIES[activeMetric];
  const values = SERIES[activeMetric].values(trend);
  const latest = values[values.length - 1] ?? 0;

  return (
    <div className="gx-camp-history">
      <div className="gx-graph-picks">
        <div className="gx-graph-pick gx-graph-pick--team">
          <Segment value={side} options={teams} onChange={setSide} />
        </div>
        <div className={`gx-graph-pick gx-graph-pick--metric${metrics.length === 2 ? " is-two" : ""}`}>
          <Segment value={activeMetric} options={metrics} onChange={setMetric} />
        </div>
      </div>
      {trend.turns.length === 0 ? (
        <div className="gx-graph-empty">No turns played yet</div>
      ) : (
        <>
          <div className="gx-graph-key">
            <span className="gx-graph-name">{label}</span>
            <b className="gx-graph-now">{format(latest)}</b>
          </div>
          <TrendChart
            turns={trend.turns}
            label={label}
            values={values}
            axis={valueAxis(Math.max(0, ...values), whole)}
            format={format}
            summary={`${teamLabel} ${label.toLowerCase()} over ${trend.turns.length} turns, now ${format(latest)}`}
          />
        </>
      )}
    </div>
  );
}
