// Host lobby dialog: a read-only list of the campaign's server mods and the host's own client mods.
import type { ModIdentity, ServerModEntry } from "../types.js";
import { BfButton, BfDialog } from "../../ui/BfDialog";
import "./SyncModsDialog.css";

type ViewModsDialogProps = {
  mods: readonly ServerModEntry[];
  /** Mods only this PC loads. */
  clientMods: readonly ModIdentity[];
  onClose: () => void;
};

// Wide BF II dialog listing each mod's name, version, and whether it is a server or a client mod.
export function ViewModsDialog({ mods, clientMods, onClose }: ViewModsDialogProps) {
  const rows = [
    ...mods.map((mod) => ({ ...mod, kind: "Server" })),
    ...clientMods.map((mod) => ({ ...mod, kind: "Client" })),
  ];
  return (
    <BfDialog aur="Mods" title="Mods" size="wide" onCancel={onClose}>
      <div className="mcd-list">
        {rows.map((mod) => (
          <div key={`${mod.kind}:${mod.name}@${mod.version}`} className="mcd-row">
            <div className="mcd-name">
              {mod.name}
              <small>({mod.version})</small>
            </div>
            <span className="mcd-stat">{mod.kind}</span>
          </div>
        ))}
      </div>
      <div className="bf-dlg-acts">
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}
