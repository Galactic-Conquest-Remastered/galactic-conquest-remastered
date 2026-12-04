// Mounts the React root. `?view=overlay` is a galaxy-only preview; the live map is a phase of App.
import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installInputGuards } from "./ui/inputGuards";
import { installPageErrorLogging } from "./app/AppLog";
import { waitForFonts } from "./ui/fontGate";
import { showWindowAfterFirstPaint } from "./ui/showMainWindow";
import { applyGameAssetStyles } from "./ui/gameAssets";
import { loadMusicTracks } from "./ui/musicTracks";

installInputGuards();
installPageErrorLogging();
applyGameAssetStyles();

// Loaded only in the overlay so three.js stays out of the menu's startup bundle.
const GalaxyOverlayApp = lazy(() =>
  import("./galaxy/GalaxyOverlayApp").then((module) => ({ default: module.GalaxyOverlayApp })),
);

// DEV-only planet close-up for tuning baked planet recipes.
const PlanetLab = lazy(() =>
  import("./galaxy/planets/PlanetLab").then((module) => ({ default: module.PlanetLab })),
);

const view = new URLSearchParams(window.location.search).get("view");
const isOverlay = view === "overlay";
const isPlanetLab = import.meta.env.DEV && view === "planet-lab";

// The menu waits for fonts (bounded) so the loading screen never shows fallback text; other views draw at once.
// The music list is a small local file; reading it before the first render keeps the first track from being skipped.
await Promise.all([loadMusicTracks(), isOverlay || isPlanetLab ? null : waitForFonts()]);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isPlanetLab ? (
      <Suspense fallback={null}>
        <PlanetLab />
      </Suspense>
    ) : isOverlay ? (
      <Suspense fallback={null}>
        <GalaxyOverlayApp />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>,
);

if (!isOverlay && !isPlanetLab) showWindowAfterFirstPaint();

// After the menu is idle, compile planet shaders in the background so opening the map does not wait on them.
if (!isOverlay && !isPlanetLab) {
  window.requestIdleCallback(
    () => void import("./galaxy/planets/warmPlanetShaders").then((module) => module.warmPlanetShaders()),
    { timeout: 3000 },
  );
}
