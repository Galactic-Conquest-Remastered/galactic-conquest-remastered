// Joiner lobby dialog for picking which of your collections adds client mods on this PC.
import { BfButton, BfDialog } from "../../ui/BfDialog";
import { CollectionTab } from "./CollectionTab.js";
import "./CollectionDialog.css";

type CollectionDialogProps = { onClose: () => void };

// Wide BF II dialog around the existing collection picker.
export function CollectionDialog({ onClose }: CollectionDialogProps) {
  return (
    <BfDialog aur="Your collection" title="Your collection" size="wide" onCancel={onClose}>
      <div className="cld-list">
        <CollectionTab />
      </div>
      <div className="bf-dlg-acts">
        <BfButton onClick={onClose}>Close</BfButton>
      </div>
    </BfDialog>
  );
}
