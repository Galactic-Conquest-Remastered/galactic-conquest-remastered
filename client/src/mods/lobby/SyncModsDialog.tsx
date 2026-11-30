// Joiner lobby dialog: the server's mods, which ones are downloaded, and Import for the files the player got from Nexus.
import { useState } from "react";
import type { ImportOutcome } from "../ModServices.js";
import type { ImportProgress, LibraryMod, ServerModEntry, SyncState } from "../types.js";
import { BfButton, BfDialog } from "../../ui/BfDialog";
import { importNotes, syncDialogRows, type SyncDialogRow } from "./syncDialogRows.js";
import "./SyncModsDialog.css";

type SyncModsDialogProps = {
  mods: readonly ServerModEntry[];
  states: readonly SyncState[];
  /** Installed mods, so the import notes know which files are parts of a pack. */
  library: readonly LibraryMod[];
  /** The file an import is copying in; null when none runs. */
  importing: ImportProgress | null;
  /** Picks files and imports them; null when the player cancelled the picker. */
  onImport: () => Promise<ImportOutcome[] | null>;
  /** Opens the Battlefront II mods page on Nexus Mods in the player's browser. */
  onOpenNexus: () => void;
  onClose: () => void;
};

// Wide BF II dialog: the server mods with a Downloaded mark, notes from the last import, and the three actions.
export function SyncModsDialog({ mods, states, library, importing, onImport, onOpenNexus, onClose }: SyncModsDialogProps) {
  const [notes, setNotes] = useState<string[]>([]);
  const rows = syncDialogRows(mods, states);

  // Imports the picked files and keeps a line for each one that did not fill a row.
  async function importFiles(): Promise<void> {
    const outcomes = await onImport();
    if (outcomes) setNotes(importNotes(outcomes, mods, library));
  }

  return (
    <BfDialog aur="Sync mods" title="Sync mods" size="wide" onCancel={onClose}>
      <p>Download these mods from Nexus Mods, then import them.</p>
      <div className="mcd-list">
        {rows.map((row) => (
          <ModRow key={row.key} row={row} />
        ))}
      </div>
      {importing ? <p className="mcd-note">Importing {importing.file}</p> : null}
      {notes.map((note) => (
        <p key={note} className="mcd-note mcd-err">
          {note}
        </p>
      ))}
      <div className="bf-dlg-acts">
        <BfButton kind="hot" disabled={importing !== null} onClick={() => void importFiles()}>
          Import
        </BfButton>
        <BfButton onClick={onOpenNexus}>Nexus Mods</BfButton>
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}

// One server mod: name, version, and its size or Downloaded.
function ModRow({ row }: { row: SyncDialogRow }) {
  return (
    <div className={`mcd-row${row.downloaded ? " is-synced" : ""}`}>
      <div className="mcd-name">
        {row.mod.name}
        <small>({row.mod.version})</small>
      </div>
      <div className="mcd-stat" title={row.statusLabel}>
        {row.statusLabel}
      </div>
    </div>
  );
}
