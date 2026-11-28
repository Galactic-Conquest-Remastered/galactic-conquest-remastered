// Soft white radial glow shared by lane orbs and hyperspace flashes.
import { CanvasTexture, LinearFilter, type Texture } from "three";

/** Lazily drawn radial falloff texture. */
export class GlowTexture {
  private static _texture: Texture | undefined;

  /** Shared 128px glow; white core fading to clear. */
  static get texture(): Texture {
    if (GlowTexture._texture) return GlowTexture._texture;
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255, 255, 255, 1)");
    g.addColorStop(0.22, "rgba(255, 255, 255, 0.55)");
    g.addColorStop(0.55, "rgba(255, 255, 255, 0.12)");
    g.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const map = new CanvasTexture(canvas);
    map.minFilter = LinearFilter;
    map.magFilter = LinearFilter;
    GlowTexture._texture = map;
    return map;
  }
}
