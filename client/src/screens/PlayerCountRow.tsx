// Side card player row: rolls the count up or down and shows the signed change on a join, leave, or side switch.
import { useState } from "react";
import "./PlayerCountRow.css";

type PlayerCountRowProps = {
  /** Null until the live view arrives, so the first number does not animate. */
  count: number | null;
};

// Remembers the value a live count last moved from, until the animation has played.
function useCountChange(count: number | null) {
  const [seen, setSeen] = useState({ count, from: null as number | null, run: 0 });
  if (seen.count !== count) {
    setSeen({ count, from: count === null ? null : seen.count, run: seen.run + 1 });
  }
  const settle = () => setSeen((last) => ({ ...last, from: null }));
  return { from: seen.from, run: seen.run, settle };
}

// The "Players N" line of a side card.
export function PlayerCountRow({ count }: PlayerCountRowProps) {
  const { from, run, settle } = useCountChange(count);
  const shown = count ?? 0;
  const delta = from === null ? 0 : shown - from;
  const moved = delta !== 0;
  const direction = delta > 0 ? "up" : "down";

  return (
    <div className={`lb-rule pc-row${moved ? ` pc-row--${direction}` : ""}`}>
      {moved ? <i key={run} className="pc-flash" aria-hidden="true" onAnimationEnd={settle} /> : null}
      <span>Players</span>
      <span className="pc-value">
        {moved ? (
          <em key={run} className="pc-delta" aria-hidden="true">
            {delta > 0 ? `+${delta}` : `−${-delta}`}
          </em>
        ) : null}
        <span className="pc-window">
          {moved ? (
            <span key={`from-${run}`} className="pc-old" aria-hidden="true">
              {from}
            </span>
          ) : null}
          <span key={run} className={moved ? "pc-new" : undefined}>
            {shown}
          </span>
        </span>
      </span>
    </div>
  );
}
