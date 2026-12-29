// DEV-only Reset button of the `?movetest=1` mock.
import { BfButton } from "../ui/BfDialog.js";
import "./MockResetButton.css";

/** Puts the move test board back to its start; sits bottom-right of the map. */
export function MockResetButton({ onReset }: { onReset: () => void }) {
  return (
    <div className="mock-reset">
      <BfButton onClick={onReset}>Reset</BfButton>
    </div>
  );
}
