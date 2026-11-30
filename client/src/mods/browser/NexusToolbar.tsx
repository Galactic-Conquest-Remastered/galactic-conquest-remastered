// Toolbar strip over the in-app Nexus page: back and forward, the sign-in check, and the latest Nexus download's progress.
import { useEffect, useState } from "react";
import { DotRing } from "../../ui/DotRing";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { TauriNexus } from "../ports/NexusPort";
import type { NexusDownloadProgress } from "../types";
import { toolbarDownloadView } from "./nexusToolbarView";
import type { NexusPort } from "../ports/NexusPort";
import "../../theme.css";
import "./NexusToolbar.css";

// The strip itself; lives in its own webview above the Nexus page.
export function NexusToolbar() {
  const nexus = TauriNexus.instance;
  const [latest, setLatest] = useState<NexusDownloadProgress | null>(null);
  const [names, setNames] = useState<ReadonlyMap<number, string>>(new Map());

  const checking = useSessionCheck(nexus);

  useEffect(() => nexus.onProgress(setLatest), [nexus]);

  // Looks up the mod name once per mod so the status reads by name, not id.
  const modId = latest?.modId ?? 0;
  useEffect(() => {
    if (modId <= 0 || names.has(modId)) return;
    let cancelled = false;
    void nexus.mod(modId).then((detail) => {
      if (cancelled || detail.isErr) return;
      setNames((prev) => new Map(prev).set(modId, detail.value.name));
    });
    return () => {
      cancelled = true;
    };
  }, [modId, names, nexus]);

  const view = latest ? toolbarDownloadView(latest, names.get(latest.modId)) : null;

  return (
    <div className="ntb">
      <div className="ntb-nav">
        <NavButton label="Back" onPick={() => void nexus.browserHistory(false)}>
          <ChevronLeftIcon />
        </NavButton>
        <NavButton label="Forward" onPick={() => void nexus.browserHistory(true)}>
          <ChevronRightIcon />
        </NavButton>
      </div>
      {checking ? (
        <div className="ntb-check" role="status">
          <DotRing />
          <span>Checking if you're signed in</span>
        </div>
      ) : null}
      {view ? (
        <div className={`ntb-dl is-${view.tone}`} aria-live="polite">
          <span className="ntb-dl-name">{view.name}</span>
          <span className="ntb-dl-bar" aria-hidden="true">
            <i style={{ width: `${Math.round(view.progress * 100)}%` }} />
          </span>
          <span className="ntb-dl-state">{view.label}</span>
        </div>
      ) : null}
    </div>
  );
}

// Whether the app is asking Nexus about its sign-in; reads the current state first, since a check can start before this strip loads.
function useSessionCheck(nexus: NexusPort): boolean {
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let live = true;
    const off = nexus.onSessionCheck((next) => {
      live = false;
      setChecking(next);
    });
    void nexus.sessionChecking().then((now) => {
      if (live) setChecking(now);
    });
    return off;
  }, [nexus]);
  return checking;
}

type NavButtonProps = { label: string; onPick: () => void; children: React.ReactNode };

// One square history button.
function NavButton({ label, onPick, children }: NavButtonProps) {
  return (
    <button
      type="button"
      className="ntb-btn"
      aria-label={label}
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onPick();
      }}
    >
      {children}
    </button>
  );
}
