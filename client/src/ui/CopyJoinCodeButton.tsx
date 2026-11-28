// Copy-only join code button: the code is too long to show, so a click copies it and reads "Copied" briefly.
// The host's first copy of a code that holds their IP address asks first.
import { useEffect, useRef, useState } from "react";
import { useIsHost } from "../app/AppSession";
import { JoinCodes } from "../net/JoinCodes";
import { BfButton, BfDialog, useDialogClose } from "./BfDialog";
import { playClickSound, playHoverSound } from "./sounds";

/** How long the button reads "Copied" after a click. */
const COPIED_MS = 1500;

/** Dev preview (`&ipwarning`): act as the host who has not seen the warning yet. */
const PREVIEW_WARNING = import.meta.env.DEV && new URLSearchParams(window.location.search).has("ipwarning");

/** Local storage prefix marking a join code whose IP warning the host already accepted. */
const WARNED_KEY = "gc.ip-warning-seen:";

type CopyJoinCodeButtonProps = {
  /** The code to copy; null disables the button. */
  joinCode: string | null;
  /** The screen's own button classes (each screen keeps its button look). */
  className: string;
};

// Copies the join code without showing it; reads "Copied" briefly so the click has an answer.
export function CopyJoinCodeButton({ joinCode, className }: CopyJoinCodeButtonProps) {
  const isHost = useIsHost() || PREVIEW_WARNING;
  const [copied, setCopied] = useState(false);
  const [warning, setWarning] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Writes the code to the clipboard and shows "Copied".
  function copy(code: string) {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
  }

  return (
    <>
      <button
        type="button"
        className={className}
        disabled={joinCode === null}
        onMouseEnter={playHoverSound}
        onClick={() => {
          if (joinCode === null) return;
          playClickSound("soft");
          if (isHost && JoinCodes.instance.revealsAddress(joinCode) && (PREVIEW_WARNING || !warned(joinCode))) {
            setWarning(true);
            return;
          }
          copy(joinCode);
        }}
      >
        {copied ? "Copied" : "Copy join code"}
      </button>
      {warning && joinCode !== null ? (
        <IpWarningDialog
          onCopy={() => {
            markWarned(joinCode);
            copy(joinCode);
            setWarning(false);
          }}
          onCancel={() => setWarning(false)}
        />
      ) : null}
    </>
  );
}

// Warns that a Direct join code carries the host's IP address before it is copied.
function IpWarningDialog({ onCopy, onCancel }: { onCopy: () => void; onCancel: () => void }) {
  const [closing, dismiss] = useDialogClose(onCancel);
  return (
    <BfDialog aur="Warning" title="Warning" size="narrow" closing={closing} onCancel={dismiss}>
      <p>This join code has your IP address in it because the campaign uses Direct connection.</p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onCopy}>
          Copy
        </BfButton>
        <BfButton onClick={dismiss}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

/** True when the host already accepted the warning for this code on this PC. */
function warned(code: string): boolean {
  try {
    return window.localStorage.getItem(WARNED_KEY + code) !== null;
  } catch {
    return false;
  }
}

/** Remembers that the host accepted the warning for this code. */
function markWarned(code: string): void {
  try {
    window.localStorage.setItem(WARNED_KEY + code, "1");
  } catch {
    // Storage off: the warning shows again next time, which is safe.
  }
}
