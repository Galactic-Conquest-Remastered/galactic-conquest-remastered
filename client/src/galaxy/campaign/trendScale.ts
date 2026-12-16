// Scale and path math for the Campaign tab's History graph: nice axis tops, tick lists, line paths.

/** The plot rectangle inside the SVG, in stage px. */
export type PlotBox = { left: number; top: number; width: number; height: number };

/** A y axis from 0 to `max` with its labelled gridline values. */
export type YAxis = { max: number; ticks: number[] };

/** Gridlines a value axis aims for. */
const TARGET_Y_TICKS = 4;
/** Turn labels the x axis shows at most. */
const MAX_X_TICKS = 10;

/** A value axis from 0 to a 1-2-5 step multiple covering `peak`; `whole` steps are integers (troops, upgrades). */
export function valueAxis(peak: number, whole: boolean): YAxis {
  const top = Math.max(peak, whole ? 1 : 10);
  const raw = top / TARGET_Y_TICKS;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(whole ? 1 : 0, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power);
  const max = Math.ceil(top / step) * step;
  const ticks: number[] = [];
  for (let value = 0; value <= max; value += step) ticks.push(value);
  return { max, ticks };
}

/** Indexes of the turns that get an x label: every turn when few, else an even spread that keeps the last. */
export function turnTickIndexes(count: number): number[] {
  if (count <= MAX_X_TICKS) return Array.from({ length: count }, (_, index) => index);
  const step = Math.ceil((count - 1) / (MAX_X_TICKS - 1));
  const indexes: number[] = [];
  for (let index = 0; index < count - 1; index += step) indexes.push(index);
  if (count - 1 - indexes[indexes.length - 1]! < step / 2) indexes.pop();
  indexes.push(count - 1);
  return indexes;
}

/** X of the `index`-th of `count` turns; a lone turn sits in the middle. */
export function xAt(index: number, count: number, box: PlotBox): number {
  if (count <= 1) return box.left + box.width / 2;
  return box.left + (index / (count - 1)) * box.width;
}

/** Y of `value` on an axis topping out at `max`. */
export function yAt(value: number, max: number, box: PlotBox): number {
  return box.top + box.height - (Math.min(value, max) / max) * box.height;
}

/** SVG path straight through the points. */
export function linePath(values: number[], max: number, box: PlotBox): string {
  return values
    .map((value, index) => `${index === 0 ? "M" : "L"}${xAt(index, values.length, box)},${yAt(value, max, box)}`)
    .join("");
}

/** The index of the turn nearest `x` in the plot. */
export function nearestIndex(x: number, count: number, box: PlotBox): number {
  if (count <= 1) return 0;
  const share = (x - box.left) / box.width;
  return Math.min(count - 1, Math.max(0, Math.round(share * (count - 1))));
}
