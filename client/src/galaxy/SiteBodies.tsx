// Lane-junction marker for waypoint sites (non-capturable); real worlds use BakedPlanet.
import { AdditiveBlending, CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SpriteMaterial, type Texture } from "three";
import { GlowTexture } from "./scene/GlowTexture.js";
import { RING_RENDER_ORDER, noRaycast } from "./sceneShared";

const WAYPOINT_COLOR = "#d7e7f2";
// Same 0.16 radius as the old sphere; drawn as a disc sprite so its edge is smooth without scene MSAA.
const BALL_SIZE = 0.32;
const GLOW_SIZE = 0.9;
const GLOW_OPACITY = 0.28;
// Above the rings, so lane ends meet under the ball as they did under the sphere.
const BALL_RENDER_ORDER = RING_RENDER_ORDER + 2;

let discTexture: Texture | undefined;
let materials: { ball: SpriteMaterial; glow: SpriteMaterial } | undefined;

// White disc with a one-pixel feathered rim, mipmapped so it stays round at any zoom.
function smoothDisc(): Texture {
  if (discTexture) return discTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const edge = ctx.createRadialGradient(size / 2, size / 2, size / 2 - 3, size / 2, size / 2, size / 2 - 1);
  edge.addColorStop(0, "rgba(255, 255, 255, 1)");
  edge.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, size, size);
  discTexture = new CanvasTexture(canvas);
  discTexture.minFilter = LinearMipmapLinearFilter;
  discTexture.magFilter = LinearFilter;
  return discTexture;
}

// Shared ball and glow materials, built on first use so importing this file needs no canvas.
function waypointMaterials(): { ball: SpriteMaterial; glow: SpriteMaterial } {
  if (materials) return materials;
  materials = {
    ball: new SpriteMaterial({ map: smoothDisc(), color: WAYPOINT_COLOR, transparent: true, depthWrite: false }),
    glow: new SpriteMaterial({
      map: GlowTexture.texture,
      color: WAYPOINT_COLOR,
      transparent: true,
      opacity: GLOW_OPACITY,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  };
  return materials;
}

// A small smooth ball where lanes meet, with a faint glow around it.
export function WaypointBody() {
  const { ball, glow } = waypointMaterials();
  return (
    <group>
      <sprite material={glow} scale={GLOW_SIZE} renderOrder={BALL_RENDER_ORDER} raycast={noRaycast} />
      <sprite material={ball} scale={BALL_SIZE} renderOrder={BALL_RENDER_ORDER + 1} raycast={noRaycast} />
    </group>
  );
}
