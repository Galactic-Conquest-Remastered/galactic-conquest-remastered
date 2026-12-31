// Handoff subtab: the commander picks a connected teammate and passes them the office after one confirm.
import { useState } from "react";
import { useCommandError } from "../net/hooks/useCommandError.js";
import { useCommands } from "../net/hooks/useCommands.js";
import { ConfirmDialog } from "../ui/BfDialog";
import { playClickSound, playHoverSound } from "../ui/sounds";
import type { ElectionViewState } from "./model/types.js";
import "../ui/menuMotion.css";
import "./ElectionPanel.css";

type HandoffPanelProps = {
  election: ElectionViewState;
  isCommander: boolean;
  campaignOver: boolean;
};

// Why the viewer cannot hand over right now, or null when they can.
function lockedReason({ election, isCommander, campaignOver }: HandoffPanelProps): string | null {
  if (campaignOver) return "The campaign is over";
  if (!isCommander) return "Only the commander can hand over command";
  if (election.handOverBlock === "election") return "Not while an election is running";
  if (election.handOverBlock === "winner-waiting") return "The ballot winner takes office next turn";
  return election.successors.length === 0 ? "No connected teammates" : null;
}

// The hand-over card: a locked note, or the teammate list with the hand-over action.
export function HandoffPanel(props: HandoffPanelProps) {
  const commands = useCommands();
  const [error, report] = useCommandError();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const { successors } = props.election;
  const selected = successors.find((row) => row.id === selectedId) ?? null;
  const reason = lockedReason(props);

  return (
    <>
      {error ? <div className="gx-elec-err gx-hit">{error}</div> : null}
      {reason ? (
        <LockedCard reason={reason} />
      ) : (
        <div className="gx-elec-box gx-elec-box--ballot gx-hit menu-enter-fade">
          <CardHeader />
          <div className="gx-elec-ballot-body">
            <div className="gx-elec-left">
              <div className="gx-elec-k">New commander</div>
              <div className="gx-elec-sel">{selected?.name ?? "—"}</div>
              <div className="gx-elec-acts">
                <button
                  type="button"
                  className="gx-elec-act"
                  disabled={!selected}
                  onMouseEnter={selected ? playHoverSound : undefined}
                  onClick={() => {
                    playClickSound("soft");
                    setConfirming(true);
                  }}
                >
                  Hand over command
                </button>
              </div>
            </div>
            <div className="gx-elec-right">
              <div className="gx-elec-list" role="listbox" aria-label="Teammates">
                <div className="gx-elec-cols gx-elec-cols--team gx-elec-cols--head">
                  <span>Player</span>
                  <span>Elims</span>
                  <span>Deaths</span>
                </div>
                {successors.map((row, index) => (
                  <button
                    key={row.id}
                    type="button"
                    role="option"
                    aria-selected={row.id === selectedId}
                    className={`gx-elec-cols gx-elec-cols--team gx-elec-row menu-enter-fade${row.id === selectedId ? " is-on" : ""}`}
                    style={{ animationDelay: `${120 + Math.min(index, 12) * 35}ms` }}
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      setSelectedId(row.id);
                    }}
                  >
                    <span className="gx-elec-nm">{row.name}</span>
                    <span className="gx-elec-s">{row.eliminations}</span>
                    <span className="gx-elec-s">{row.deaths}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {confirming && selected && !reason ? (
        <ConfirmDialog
          aur="Commander"
          title={`Hand command to ${selected.name}?`}
          confirm="Hand over"
          onConfirm={() => {
            setConfirming(false);
            report(commands.handOver(selected.id));
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}

// Card title shared by the locked and open states.
function CardHeader() {
  return (
    <header className="gx-elec-hd">
      <div>
        <div className="gx-elec-aur">Commander office</div>
        <h2>Hand over command</h2>
      </div>
    </header>
  );
}

// The resting card when a hand-over is not possible: why, and the dimmed action.
function LockedCard({ reason }: { reason: string }) {
  return (
    <div className="gx-elec-box gx-elec-box--call gx-hit menu-enter-fade">
      <CardHeader />
      <div className="gx-elec-call-body">
        <div className="gx-elec-foot gx-elec-foot--flush">
          <div className="gx-elec-note is-blocked">{reason}</div>
          <button type="button" className="gx-elec-act" disabled>
            Hand over command
          </button>
        </div>
      </div>
    </div>
  );
}
