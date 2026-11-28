// Left-edge notice announcing a commander ballot result, in the election call notice chrome.
import { useEffect, useRef, useState } from "react";
import type { BallotOutcome } from "./model/electionNotices.js";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "./ElectionCallNotice.css";

/** Idle lifetime, the same as the other left-edge notifications. */
const NOTICE_TTL_MS = 5000;

type ElectionResultNoticeProps = {
  outcome: BallotOutcome;
  onDismiss: () => void;
  /** Sliding out; set by `NoticeSlot`. */
  leaving?: boolean;
};

/** The title and sub line for a ballot outcome. */
function resultText(outcome: BallotOutcome): { title: string; sub: string } {
  const name = outcome.name ?? "No commander";
  if (!outcome.quorumMet) return { title: "Commander retained", sub: `Too few ballots cast. ${name} keeps command.` };
  if (outcome.keepsOffice) return { title: `${name} re-elected`, sub: "Keeps command." };
  return { title: `${name} elected`, sub: "Takes command next turn." };
}

/** Slides in along the left edge when a commander ballot closes. */
export function ElectionResultNotice({ outcome, onDismiss, leaving }: ElectionResultNoticeProps) {
  const [shown, setShown] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => dismissRef.current(), NOTICE_TTL_MS);
    return () => window.clearTimeout(id);
  }, [outcome]);

  const { title, sub } = resultText(outcome);
  return (
    <aside className={`gx-ecn gx-ecn--result gx-hit${shown ? " is-in" : ""}${leaving ? " is-leaving" : ""}`} aria-label="Election result">
      <button
        type="button"
        className="gx-ecn-x"
        aria-label="Dismiss"
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onDismiss();
        }}
      >
        ×
      </button>
      <div className="gx-ecn-kicker">Election result</div>
      <div className="gx-ecn-title">{title}</div>
      <p className="gx-ecn-sub">{sub}</p>
    </aside>
  );
}
