// Shared menu ground: light bars, vignette, and dust. Lives outside remounting screens.
import { MenuDust } from "./MenuDust";
import "./MenuBackdrop.css";

const LIGHT_BARS: { left: number; opacity: number }[] = [
  { left: 560, opacity: 0.35 },
  { left: 860, opacity: 0.55 },
  { left: 1130, opacity: 0.8 },
  { left: 1330, opacity: 0.6 },
  { left: 1560, opacity: 0.5 },
];

// One backdrop for every front-end menu so transitions keep the same particles and bars.
export function MenuBackdrop() {
  return (
    <div className="menu-backdrop" aria-hidden="true">
      {LIGHT_BARS.map((bar) => (
        <div key={bar.left} className="menu-backdrop-bar" style={{ left: bar.left, opacity: bar.opacity }} />
      ))}
      <div className="menu-backdrop-vig" />
      <MenuDust />
    </div>
  );
}
