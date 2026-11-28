// Map editor number box: free text while focused, parsed and clamped only on blur or Enter.
import { useState } from "react";
import { commitNumber, type NumberRule } from "./numberRule";

type MeNumberFieldProps = {
  value: number;
  rule: NumberRule;
  onCommit: (value: number) => void;
  className?: string;
  ariaLabel?: string;
};

// Holds the typed text until commit; Escape drops the edit.
export function MeNumberField({ value, rule, onCommit, className = "me-input", ariaLabel }: MeNumberFieldProps) {
  const [text, setText] = useState<string | null>(null);

  // Parses the pending text and reports a changed value.
  function commit() {
    if (text === null) return;
    const next = commitNumber(text, value, rule);
    if (next !== value) onCommit(next);
    setText(null);
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      spellCheck={false}
      className={className}
      aria-label={ariaLabel}
      value={text ?? String(value)}
      onChange={(event) => setText(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setText(null);
      }}
    />
  );
}
