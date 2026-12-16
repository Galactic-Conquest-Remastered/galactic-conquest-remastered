// SVG line chart of one value per turn: recessive grid, a thin glowing amber line, and a crosshair tooltip on hover.
import { useState } from "react";
import { linePath, nearestIndex, turnTickIndexes, xAt, yAt, type PlotBox, type YAxis } from "./trendScale.js";

type TrendChartProps = {
  turns: number[];
  /** The metric's name, for the tooltip row. */
  label: string;
  /** One value per entry of `turns`. */
  values: number[];
  axis: YAxis;
  /** Text of one value (credits get separators). */
  format: (value: number) => string;
  /** Spoken summary for screen readers. */
  summary: string;
};

/** Chart size in stage px. */
const WIDTH = 1096;
const HEIGHT = 384;
/** Plot inside the chart: room for y labels on the left, the end marker on the right, turn labels below. */
const BOX: PlotBox = { left: 56, top: 14, width: WIDTH - 56 - 24, height: HEIGHT - 14 - 40 };

// Draws the line over the gridlines and shows the hovered turn's value in a tooltip.
export function TrendChart({ turns, label, values, axis, format, summary }: TrendChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const count = turns.length;
  const hoverX = hover !== null ? xAt(hover, count, BOX) : 0;
  const tipLeft = hover !== null && hoverX > BOX.left + BOX.width / 2;

  return (
    <div className="gx-trend">
      <svg
        className="gx-trend-svg"
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={summary}
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - rect.left) / rect.width) * WIDTH;
          setHover(count > 0 ? nearestIndex(x, count, BOX) : null);
        }}
        onMouseLeave={() => setHover(null)}
      >
        {axis.ticks.map((tick) => {
          const y = yAt(tick, axis.max, BOX);
          return (
            <g key={tick}>
              <line className={tick === 0 ? "gx-trend-base" : "gx-trend-grid"} x1={BOX.left} x2={BOX.left + BOX.width} y1={y} y2={y} />
              <text className="gx-trend-ytick" x={BOX.left - 12} y={y + 4}>
                {format(tick)}
              </text>
            </g>
          );
        })}
        {turnTickIndexes(count).map((index) => {
          const x = xAt(index, count, BOX);
          return (
            <g key={turns[index]}>
              <line className="gx-trend-xmark" x1={x} x2={x} y1={BOX.top + BOX.height} y2={BOX.top + BOX.height + 5} />
              <text className="gx-trend-xtick" x={x} y={BOX.top + BOX.height + 22}>
                {turns[index]}
              </text>
            </g>
          );
        })}
        <text className="gx-trend-xname" x={BOX.left + BOX.width} y={HEIGHT - 2}>
          Turn
        </text>
        {hover !== null ? <line className="gx-trend-cross" x1={hoverX} x2={hoverX} y1={BOX.top} y2={BOX.top + BOX.height} /> : null}
        <g className="gx-trend-line">
          {count > 1 ? <path d={linePath(values, axis.max, BOX)} /> : null}
          <circle cx={xAt(count - 1, count, BOX)} cy={yAt(values[count - 1] ?? 0, axis.max, BOX)} r={4} />
          {hover !== null ? <circle className="gx-trend-hot" cx={hoverX} cy={yAt(values[hover] ?? 0, axis.max, BOX)} r={4} /> : null}
        </g>
      </svg>
      {hover !== null ? (
        <div
          className="gx-trend-tip"
          style={{ left: tipLeft ? undefined : hoverX + 14, right: tipLeft ? WIDTH - hoverX + 14 : undefined }}
        >
          <div className="gx-trend-tip-hd">Turn {turns[hover]}</div>
          <div className="gx-trend-tip-row">
            <span>{label}</span>
            <b>{format(values[hover] ?? 0)}</b>
          </div>
        </div>
      ) : null}
    </div>
  );
}
