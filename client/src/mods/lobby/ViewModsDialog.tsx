// Host lobby dialog: a read-only list of the campaign's mods.
import type { ServerModEntry } from "../types.js";
import { BfButton, BfDialog } from "../../ui/BfDialog";
import "./SyncModsDialog.css";

type ViewModsDialogProps = {
  mods: readonly ServerModEntry[];
  onClose: () => void;
};

// Wide BF II dialog listing each campaign mod's name and version.
export function ViewModsDialog({ mods, onClose }: ViewModsDialogProps) {
  return (
    <BfDialog aur="Mods" title="Mods" size="wide" onCancel={onClose}>
      <div className="mcd-list">
        {mods.map((mod) => (
          <div key={`${mod.name}@${mod.version}`} className="mcd-row">
            <div className="mcd-name">
              {mod.name}
              <small>({mod.version})</small>
            </div>
          </div>
        ))}
      </div>
      <div className="bf-dlg-acts">
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}
