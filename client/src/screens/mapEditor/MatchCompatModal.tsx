// EraLock compatibility of one match across every faction matchup, plus its native-maps (IOI) compatibility.
import { BfButton, BfDialog, useDialogClose } from "../../ui/BfDialog";
import type { MatchupCompatibility } from "./eraLockCompat";

type MatchCompatModalProps = {
  map: string;
  gamemode: string;
  rows: readonly MatchupCompatibility[];
  nativeMaps: boolean;
  onClose: () => void;
};

// Lists each faction matchup, then native maps, with Compatible or Incompatible for the match; Back or Escape closes.
export function MatchCompatModal({ map, gamemode, rows, nativeMaps, onClose }: MatchCompatModalProps) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog
      aur={`${map} ${gamemode}`}
      title={
        <>
          {map} <span className="me-compat-mode">{gamemode}</span>
        </>
      }
      closing={closing}
      onCancel={dismiss}
    >
      <div className="me-compat">
        <div className="bf-dlg-th">
          <span className="bf-c1">Matchup</span>
          <span className="me-compat-st">EraLock</span>
        </div>
        {rows.map((row) => (
          <CompatRow key={`${row.a.id}@${row.b.id}`} label={`${row.a.name} vs ${row.b.name}`} compatible={row.compatible} />
        ))}
        <CompatRow label="Native maps (Instant Online Improvements)" compatible={nativeMaps} />
      </div>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={dismiss}>
          Back
        </BfButton>
      </div>
    </BfDialog>
  );
}

// One table row: a label and its Compatible or Incompatible status.
function CompatRow({ label, compatible }: { label: string; compatible: boolean }) {
  return (
    <div className="bf-dlg-rw">
      <span className="bf-c1">{label}</span>
      <span className={`me-compat-st${compatible ? "" : " is-bad"}`}>{compatible ? "Compatible" : "Incompatible"}</span>
    </div>
  );
}
