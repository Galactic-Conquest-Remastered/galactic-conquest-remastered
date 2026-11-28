// Left-edge announcement when a commander is automatically replaced by top scoreboard rank.
import { useEffect, useState } from "react";
import type { CommanderSuccessionView } from "./model/types.js";
import "./ElectionCallNotice.css";

type CommanderSuccessionNoticeProps = {
  succession: CommanderSuccessionView;
  onDismiss: () => void;
  /** Sliding out; set by `NoticeSlot`. */
  leaving?: boolean;
};

/** Announces the new commander promoted automatically after disconnect or departure. */
export function CommanderSuccessionNotice({
  succession,
  onDismiss,
  leaving,
}: CommanderSuccessionNoticeProps) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(id);
  }, [succession.key]);

  const title = succession.isLocalSuccessor
    ? "You were selected as commander"
    : `${succession.successorName} selected as commander`;
  const reasonText =
    succession.reason === "disconnected"
      ? "lost connection"
      : "left the campaign";

  return (
    <aside
      className={`gx-ecn gx-ecn--succession gx-hit${shown ? " is-in" : ""}${leaving ? " is-leaving" : ""}`}
      aria-label="Commander succession notice"
    >
      <button type="button" className="gx-ecn-x" aria-label="Dismiss" onClick={onDismiss}>
        ×
      </button>
      <div className="gx-ecn-kicker">
        <span className="gx-ecn-pip" aria-hidden="true" />
        Command transferred
      </div>
      <div className="gx-ecn-title">{title}</div>
      <p className="gx-ecn-sub">
        {succession.previousName} {reasonText}. Highest-ranked player promoted.
      </p>
    </aside>
  );
}
