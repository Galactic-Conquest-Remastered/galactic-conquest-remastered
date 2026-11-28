// Joiner lobby dialog: the server's mods to download from Nexus, one Download button per missing mod.
import { useState } from "react";
import type { Result } from "true-myth";
import { isNexusImage } from "../browser/nexusBanner.js";
import type { NexusAccount, ServerModEntry, SyncState } from "../types.js";
import { BfButton, BfDialog } from "../../ui/BfDialog";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { syncDialogRows, type SyncDialogRow } from "./syncDialogRows.js";
import "./SyncModsDialog.css";

type SyncModsDialogProps = {
  mods: readonly ServerModEntry[];
  states: readonly SyncState[];
  /** False until the saved Nexus account was read. */
  accountChecked: boolean;
  signedIn: boolean;
  /** Opens the Nexus window on its sign-in page; resolves once signed in or the window closed. */
  onSignIn: () => Promise<Result<NexusAccount | null, Error>>;
  /** Opens the mod's file in the Nexus window; resolves with an error message, or null. */
  onDownload: (mod: ServerModEntry) => Promise<string | null>;
  onClose: () => void;
};

// Wide BF II dialog: a sign-in step when signed out, then the server mods with their download state.
export function SyncModsDialog({
  mods,
  states,
  accountChecked,
  signedIn,
  onSignIn,
  onDownload,
  onClose,
}: SyncModsDialogProps) {
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rows = syncDialogRows(mods, states);

  // One sign-in attempt; the account store flips the dialog to the mod list.
  async function signIn(): Promise<void> {
    setSigningIn(true);
    setError(null);
    const result = await onSignIn();
    setSigningIn(false);
    if (result.isErr) setError(result.error.message);
  }

  // Opens one mod's Nexus file and shows why when that fails.
  async function download(mod: ServerModEntry): Promise<void> {
    setError(null);
    const failed = await onDownload(mod);
    if (failed) setError(failed);
  }

  const askSignIn = accountChecked && !signedIn;

  return (
    <BfDialog aur="Sync mods" title="Sync mods" size="wide" onCancel={onClose}>
      <p>This server uses mods. Download each one from Nexus Mods to play.</p>
      {askSignIn ? <p>Sign in to Nexus Mods to download them.</p> : null}
      {error ? <p className="mcd-err">{error}</p> : null}
      {signedIn ? (
        <div className="mcd-list">
          {rows.map((row) => (
            <ModRow key={row.key} row={row} onDownload={() => void download(row.mod)} />
          ))}
        </div>
      ) : null}
      <div className="bf-dlg-acts">
        {askSignIn ? (
          <BfButton kind="hot" disabled={signingIn} onClick={() => void signIn()}>
            {signingIn ? "Signing in" : "Sign in"}
          </BfButton>
        ) : null}
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}

type ModRowProps = { row: SyncDialogRow; onDownload: () => void };

// One server mod: thumbnail, name, state, and Download while it is still missing.
function ModRow({ row, onDownload }: ModRowProps) {
  return (
    <div className={`mcd-row is-${row.status}`}>
      <div className="mcd-thumb gc-thumb-ph">
        {isNexusImage(row.mod.pictureUrl) ? <img src={row.mod.pictureUrl} alt="" draggable={false} /> : null}
      </div>
      <div className="mcd-name">
        {row.mod.name}
        <small>({row.mod.version})</small>
      </div>
      <div className="mcd-stat" title={row.statusLabel}>
        {row.statusLabel}
      </div>
      {row.canDownload ? (
        <button
          type="button"
          className="mcd-dl"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onDownload();
          }}
        >
          Download
        </button>
      ) : (
        <span className="mcd-dl-gap" aria-hidden="true" />
      )}
    </div>
  );
}
