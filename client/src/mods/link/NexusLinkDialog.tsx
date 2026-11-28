// Dialog that asks for a server mod's Nexus Mods link and checks it against Nexus before saving.
import { useState } from "react";
import { BfButton, BfDialog, DialogField } from "../../ui/BfDialog";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { applyNexusLink, checkNexusLink } from "../catalog/nexusLink.js";
import { formatBytes } from "../lobby/ModSyncLobbyViewMapper.js";
import { ModServices } from "../ModServices.js";
import type { NexusFile } from "../types.js";
import "./NexusLinkDialog.css";

type LinkTarget = { name: string; version: string };

type NexusLinkDialogProps = {
  mod: LinkTarget;
  /** Called after the link was saved or the dialog was cancelled. */
  onDone: () => void;
};

type Choice = { modId: number; files: NexusFile[]; pictureUrl?: string };

// Paste a link; Save checks it, and several files of this version ask which one.
function NexusLinkDialog({ mod, onDone }: NexusLinkDialogProps) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);

  // Checks the pasted link and saves it, or lists the files to choose from.
  async function save(): Promise<void> {
    setBusy(true);
    setError(null);
    setChoice(null);
    const outcome = await checkNexusLink(ModServices.instance.nexus, link, mod);
    setBusy(false);
    if (outcome.kind === "error") setError(outcome.message);
    else if (outcome.kind === "choose") setChoice(outcome);
    else finish(outcome);
  }

  // Saves the picked Nexus file and closes.
  function finish(picked: { modId: number; fileId: number; pictureUrl?: string }): void {
    applyNexusLink(mod, picked);
    onDone();
  }

  return (
    <BfDialog aur="Nexus link" title="Nexus link" onCancel={onDone}>
      <p>Server mods need their Nexus Mods page so other players can download them.</p>
      <div className="nld-mod">
        {mod.name}
        <small>{mod.version}</small>
      </div>
      <div className="nld-field">
        <DialogField label="Nexus Mods link" value={link} onChange={setLink} />
      </div>
      {error ? <p className="nld-err">{error}</p> : null}
      {choice ? (
        <div className="nld-files" role="list" aria-label="Files of this version">
          {choice.files.map((file) => (
            <button
              key={file.fileId}
              type="button"
              role="listitem"
              className="nld-file"
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                finish({ modId: choice.modId, fileId: file.fileId, pictureUrl: choice.pictureUrl });
              }}
            >
              <span className="nld-file-nm">{file.name}</span>
              <span className="nld-file-sz">{formatBytes(file.sizeBytes)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="bf-dlg-acts">
        <BfButton kind="hot" disabled={busy || link.trim() === ""} onClick={() => void save()}>
          {busy ? "Checking" : "Save"}
        </BfButton>
        <BfButton onClick={onDone}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

type NexusLinkButtonProps = { mod: LinkTarget; className?: string };

// Row button that opens the link dialog for one mod.
export function NexusLinkButton({ mod, className }: NexusLinkButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`nld-btn${className ? ` ${className}` : ""}`}
        onMouseEnter={playHoverSound}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          playClickSound("soft");
          setOpen(true);
        }}
      >
        Add link
      </button>
      {open ? <NexusLinkDialog mod={mod} onDone={() => setOpen(false)} /> : null}
    </>
  );
}
