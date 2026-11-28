// Joiner lobby dialog: a read-only list of the server's mods.
import { isNexusImage } from "../browser/nexusBanner.js";
import type { ServerModEntry } from "../types.js";
import { BfButton, BfDialog } from "../../ui/BfDialog";
import "./SyncModsDialog.css";

type ViewModsDialogProps = {
  mods: readonly ServerModEntry[];
  onClose: () => void;
};

// Wide BF II dialog listing each server mod's thumbnail, name, and version.
export function ViewModsDialog({ mods, onClose }: ViewModsDialogProps) {
  return (
    <BfDialog aur="Server mods" title="Server mods" size="wide" onCancel={onClose}>
      {mods.length === 0 ? <p>This server uses no mods.</p> : null}
      {mods.length > 0 ? (
        <div className="mcd-list">
          {mods.map((mod) => (
            <div key={`${mod.name}@${mod.version}`} className="mcd-row">
              <div className="mcd-thumb gc-thumb-ph">
                {isNexusImage(mod.pictureUrl) ? <img src={mod.pictureUrl} alt="" draggable={false} /> : null}
              </div>
              <div className="mcd-name">
                {mod.name}
                <small>({mod.version})</small>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="bf-dlg-acts">
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}
