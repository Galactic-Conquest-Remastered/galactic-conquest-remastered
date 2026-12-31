// Command tab on the galaxy map: the Elections and Handoff subtabs of the commander office.
import { useEffect } from "react";
import { ElectionPanel } from "./ElectionPanel";
import { HandoffPanel } from "./HandoffPanel";
import { HudSubtabs } from "./HudSubtabs";
import type { ElectionViewState } from "./model/types.js";
import { ScreenBackdrop } from "./ScreenBackdrop";
import "./ElectionPanel.css";

export type CommandSubtab = "elections" | "handoff";

type CommandPanelProps = {
  election: ElectionViewState;
  subtab: CommandSubtab;
  onSubtab: (subtab: CommandSubtab) => void;
  /** A battle is on: only Handoff works. */
  electionsLocked: boolean;
  /** The campaign is won; the office no longer changes. */
  campaignOver: boolean;
  canCallElection: boolean;
  isCommander: boolean;
  turn: number;
  turnSecondsLeft: number;
  /** Optional: Escape leaves the tab. No Back button is rendered. */
  onBack?: () => void;
};

// Subtab strip over the elections card or the hand-over card.
export function CommandPanel({ subtab, onSubtab, electionsLocked, campaignOver, onBack, ...election }: CommandPanelProps) {
  const shown = electionsLocked ? "handoff" : subtab;
  const subtabs = [
    { id: "elections", label: "Elections", disabled: electionsLocked },
    { id: "handoff", label: "Handoff" },
  ] as const;

  // Escape returns to Move fleet; HUD tabs also leave.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onBack?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  return (
    <section className={`gx-elec${electionsLocked ? " gx-elec--battle" : ""}`} aria-label="Command">
      <ScreenBackdrop />
      <div className="gx-elec-subtabs">
        <HudSubtabs items={subtabs} selected={shown} onSelect={onSubtab} />
      </div>
      <div className="gx-elec-stage">
        {shown === "elections" ? (
          <ElectionPanel {...election} />
        ) : (
          <HandoffPanel election={election.election} isCommander={election.isCommander} campaignOver={campaignOver} />
        )}
      </div>
    </section>
  );
}
