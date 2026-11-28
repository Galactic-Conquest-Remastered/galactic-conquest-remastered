// DEV-only close-up of one baked planet at map lighting: ?view=planet-lab&look=forest&seed=0.42&dist=4.
import { useEffect, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { MathUtils } from "three";
import type { PlanetLook } from "../model/types.js";
import { sharedUniforms } from "../sceneShared";
import { Starfield } from "../Starfield";
import { BakedPlanet } from "./BakedPlanet";
import { recipeForLook } from "./recipes";

const PARAMS = new URLSearchParams(window.location.search);
const LOOK = (PARAMS.get("look") ?? "forest") as PlanetLook;
const SEED = Number(PARAMS.get("seed") ?? "0.42");
const START_DIST = Number(PARAMS.get("dist") ?? "4");
const DEBUG_LAYER = Number(PARAMS.get("debug") ?? "0");
const MAP_PITCH = MathUtils.degToRad(55);

// Advances the shared shader clock.
function LabClock() {
  useFrame((_, dt) => {
    sharedUniforms.uTime.value += Math.min(dt, 1 / 30);
  });
  return null;
}

// Drag to orbit, wheel to zoom, starting at the map camera's pitch.
function LabOrbit() {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const rig = useRef({ yaw: 0, pitch: MAP_PITCH, dist: START_DIST, drag: false, x: 0, y: 0 });

  useEffect(() => {
    const el = gl.domElement;
    const r = rig.current;
    // Starts an orbit drag.
    const down = (e: PointerEvent) => {
      r.drag = true;
      r.x = e.clientX;
      r.y = e.clientY;
    };
    // Orbits while dragging.
    const move = (e: PointerEvent) => {
      if (!r.drag) return;
      r.yaw -= (e.clientX - r.x) * 0.005;
      r.pitch = MathUtils.clamp(r.pitch + (e.clientY - r.y) * 0.005, -1.4, 1.4);
      r.x = e.clientX;
      r.y = e.clientY;
    };
    // Ends the drag.
    const up = () => {
      r.drag = false;
    };
    // Zooms in or out.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      r.dist = MathUtils.clamp(r.dist * Math.exp(e.deltaY * 0.001), 1.5, 30);
    };
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("wheel", wheel);
    };
  }, [gl]);

  useFrame(() => {
    const r = rig.current;
    const c = Math.cos(r.pitch);
    camera.position.set(Math.sin(r.yaw) * c * r.dist, Math.sin(r.pitch) * r.dist, Math.cos(r.yaw) * c * r.dist);
    camera.lookAt(0, 0, 0);
  });
  return null;
}

// Full-window planet preview.
export function PlanetLab() {
  const recipe = recipeForLook(LOOK);
  return (
    <div style={{ position: "fixed", inset: 0, background: "#000" }}>
      <Canvas dpr={[1, 2]} gl={{ antialias: true }} flat camera={{ fov: 40, near: 0.05, far: 4000 }}>
        <color attach="background" args={["#000000"]} />
        <LabClock />
        <Starfield />
        {recipe ? <BakedPlanet recipe={recipe} seed={SEED} debugLayer={DEBUG_LAYER} /> : null}
        <LabOrbit />
      </Canvas>
    </div>
  );
}
