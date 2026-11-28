// Battlefront II hatched hairline slider control reused across Map Editor panels.
import { useState } from "react";

type MeSliderProps = {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (value: number) => void;
  ariaLabel?: string;
};

// Renders a split-tone bar with hatched outer glow while hovering or dragging.
export function MeSlider({
  value,
  min,
  max,
  step,
  label,
  onChange,
  ariaLabel,
}: MeSliderProps) {
  const [drag, setDrag] = useState(false);
  const span = Math.max(0.0001, max - min);
  const pct = Math.max(0, Math.min(100, ((value - min) / span) * 100));

  return (
    <div
      className={`me-sl${drag ? " is-drag" : ""}${pct <= 0 ? " is-empty" : ""}`}
      onMouseEnter={() => setDrag(true)}
      onMouseLeave={() => setDrag(false)}
    >
      <i style={{ width: `${pct}%` }} />
      <span className="me-sl-val me-sl-val--light" style={{ clipPath: `inset(0 0 0 ${pct}%)` }}>
        {label}
      </span>
      <span className="me-sl-val me-sl-val--dark" style={{ clipPath: `inset(0 ${100 - pct}% 0 0)` }}>
        {label}
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={ariaLabel ?? label}
        onPointerDown={() => setDrag(true)}
        onPointerUp={() => setDrag(false)}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </div>
  );
}
