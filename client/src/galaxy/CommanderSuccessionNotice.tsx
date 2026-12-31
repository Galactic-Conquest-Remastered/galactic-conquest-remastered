// Left-edge announcement when the office changes hands without a ballot: a hand-over, a departure, or a drop.
import { useEffect, useState } from "react";
import type { CommanderSuccessionView } from "./model/types.js";
import "./ElectionCallNotice.css";

type CommanderSuccessionNoticeProps = {
  succession: CommanderSuccessionView;
  onDismiss: () => void;
  /** Sliding out; set by `NoticeSlot`. */
  leaving?: boolean;
};

/** Announces the new commander and how the previous one gave up the office. */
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
  const detail = {
    handover: "handed over command.",
    disconnected: "lost connection. Highest-ranked player promoted.",
    left: "left the campaign. Highest-ranked player promoted.",
  }[succession.reason];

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
        {succession.previousName} {detail}
      </p>
    </aside>
  );
}
