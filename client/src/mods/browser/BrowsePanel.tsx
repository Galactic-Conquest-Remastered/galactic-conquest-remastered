// Browse tab: sends the player to the Battlefront II mods on Nexus Mods in their own browser.
import { BfButton } from "../../ui/BfDialog.js";
import { openNexusMods } from "../nexusMods.js";
import "./BrowsePanel.css";

// Title, one line on how mods get here, and the button that opens Nexus Mods.
export function BrowsePanel() {
  return (
    <div className="mbp-panel">
      <h2 className="mbp-title">Get mods from Nexus</h2>
      <p className="mbp-body">
        Download mods from Nexus Mods in your browser, then <b>Import</b> them on the Mods tab. Mods you download with{" "}
        <b>Kyber</b> show up here too.
      </p>
      <BfButton kind="hot" onClick={() => void openNexusMods()}>
        Open Nexus Mods
      </BfButton>
    </div>
  );
}
