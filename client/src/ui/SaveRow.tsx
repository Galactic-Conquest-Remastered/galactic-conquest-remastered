// One save in a list of saves: its name over the turn, date and time, and the selected row's own actions.
import type { ReactNode } from "react";
import { formatSaveDate, formatSaveTime } from "../app/saveFormat";
import { playClickSound, playHoverSound } from "./sounds";
import "./SaveRow.css";

type SaveRowProps = {
  name: string;
  turn: number;
  savedAt: number;
  selected: boolean;
  onSelect: () => void;
  /** Buttons shown on the right of the selected row. */
  children?: ReactNode;
};

// The row is picked by its own button, so the action buttons beside it never nest inside one.
export function SaveRow({ name, turn, savedAt, selected, onSelect, children }: SaveRowProps) {
  return (
    <div className={`sv-row${selected ? " is-on" : ""}`}>
      <button
        type="button"
        className="sv-pick"
        aria-pressed={selected}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onSelect();
        }}
      >
        <span className="sv-name">{name}</span>
        <span className="sv-facts">
          <span>Turn {turn}</span>
          <span>{formatSaveDate(savedAt)}</span>
          <span>{formatSaveTime(savedAt)}</span>
        </span>
      </button>
      {selected && children ? <div className="sv-acts">{children}</div> : null}
    </div>
  );
}
