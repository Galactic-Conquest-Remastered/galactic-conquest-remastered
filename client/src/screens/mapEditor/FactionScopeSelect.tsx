// Compact faction-scope picker for a bonus: one select box that opens a checklist menu (All factions plus each faction).
import { useEffect, useRef, useState } from "react";
import { LockIcon } from "../../ui/icons";
import { playClickSound, playHoverSound } from "../../ui/sounds";

type FactionScopeSelectProps = {
  factions: readonly { id: string; name: string }[];
  /** Factions the bonus is limited to; empty or missing means all factions. */
  selected: readonly string[] | undefined;
  /** True when the item's own faction fixes the scope, so the menu cannot change it. */
  locked: boolean;
  onToggle: (factionId: string) => void;
  onClear: () => void;
};

// Text shown in the closed select box.
function scopeLabel(factions: FactionScopeSelectProps["factions"], selected: readonly string[] | undefined, locked: boolean): string {
  if (!selected?.length) return "All factions";
  if (selected.length === 1) return factions.find((f) => f.id === selected[0])?.name ?? "1 faction";
  return locked ? "Auto-scoped" : `${selected.length} factions`;
}

// Select box with a checkbox context menu; closes on outside click or Escape.
export function FactionScopeSelect({ factions, selected, locked, onToggle, onClear }: FactionScopeSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const none = !selected?.length;
  return (
    <div className="me-scope" ref={rootRef}>
      <span className="me-scope-label">Faction scope</span>
      <button
        type="button"
        className="me-select me-scope-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Faction scope"
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          setOpen((v) => !v);
        }}
      >
        <span className="me-scope-value">
          {locked ? <LockIcon size={11} /> : null}
          {scopeLabel(factions, selected, locked)}
        </span>
        <span className="me-scope-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="me-scope-menu" role="menu">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={none}
            className={`me-scope-item${none ? " is-on" : ""}`}
            disabled={locked}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onClear();
            }}
          >
            <i aria-hidden="true" />
            All factions
          </button>
          {factions.map((f) => {
            const on = Boolean(selected?.includes(f.id));
            return (
              <button
                key={f.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                className={`me-scope-item${on ? " is-on" : ""}`}
                disabled={locked}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  onToggle(f.id);
                }}
              >
                <i aria-hidden="true" />
                {f.name}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
