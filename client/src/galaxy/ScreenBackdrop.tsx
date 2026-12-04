// Full-stage opaque backdrop (sky, haze, light beams) for galaxy overlay screens.
import { MenuDust } from "../ui/MenuDust";
import "./ScreenBackdrop.css";
import { gameAsset } from "../ui/gameAssets";

const gcSky = gameAsset("gc-sky.jpg");

const VIEWPORT_BEAMS: { left: string; opacity?: number }[] = [
  { left: "37.5%", opacity: 0.45 },
  { left: "44.79%", opacity: 0.8 },
  { left: "52.08%" },
  { left: "59.38%", opacity: 0.7 },
];

// Window-filling sky layer so letterboxed sides hide the 3D map.
export function ScreenBackdropViewport() {
  return (
    <div className="gx-screen-backdrop gx-screen-backdrop--viewport" aria-hidden="true">
      <div className="gx-screen-backdrop__sky" style={{ backgroundImage: `url(${gcSky})` }} />
      <div className="gx-screen-backdrop__haze" />
      {VIEWPORT_BEAMS.map((beam, index) => (
        <div
          key={index}
          className="gx-screen-backdrop__beam"
          style={{ left: beam.left, opacity: beam.opacity ?? 1 }}
        />
      ))}
    </div>
  );
}

// Stage-aligned dust over shop, election, and campaign panels.
export function ScreenBackdrop() {
  return (
    <div className="gx-screen-backdrop gx-screen-backdrop--stage" aria-hidden="true">
      <MenuDust />
    </div>
  );
}
