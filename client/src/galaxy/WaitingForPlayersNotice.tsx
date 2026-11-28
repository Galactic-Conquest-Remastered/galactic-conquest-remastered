// Left-edge notice while planning is paused because a side has no connected player.
import { useEffect, useState } from "react";
import "./ElectionCallNotice.css";

type WaitingForPlayersNoticeProps = {
  /** Faction names of the sides with nobody connected. */
  names: string[];
  /** Sliding out; set by `NoticeSlot`. */
  leaving?: boolean;
};

/** Says the campaign is paused until the named sides have a player again. */
export function WaitingForPlayersNotice({ names, leaving }: WaitingForPlayersNoticeProps) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  return (
    <aside className={`gx-ecn gx-hit${shown ? " is-in" : ""}${leaving ? " is-leaving" : ""}`} aria-label="Campaign paused" role="status">
      <div className="gx-ecn-kicker">
        <span className="gx-ecn-pip" aria-hidden="true" />
        Campaign paused
      </div>
      <div className="gx-ecn-title">Waiting for players</div>
      <p className="gx-ecn-sub">{pausedLine(names)}</p>
    </aside>
  );
}

/** "Everything is paused until the Galactic Empire has a player.", or "... each have a player." for both sides. */
export function pausedLine(names: readonly string[]): string {
  const sides = names.map((name) => `the ${name}`).join(" and ");
  return `Everything is paused until ${sides} ${names.length > 1 ? "each have" : "has"} a player.`;
}
