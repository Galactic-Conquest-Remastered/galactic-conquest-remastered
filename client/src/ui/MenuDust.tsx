// Drifts a fake 3D dust field behind menus.
import { useEffect, useRef } from "react";
import "./MenuDust.css";

const W = 1920;
const H = 1080;
const COUNT = 160;
const FOCAL = 900;
const Z_MIN = 0.15;
const Z_MAX = 1;
const OFF_MARGIN = 40;

type Particle = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  twinklePhase: number;
};

// Builds the soft radial speck sprite used for every particle.
function createGlowSprite(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return c;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(215,232,240,1)");
  g.addColorStop(1, "rgba(215,232,240,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return c;
}

// Picks random world position and velocity for one speck.
function initParticle(p: Particle): void {
  p.x = Math.random() * 2.4 - 1.2;
  p.y = Math.random() * 2.4 - 1.2;
  p.z = Z_MIN + Math.random() * (Z_MAX - Z_MIN);
  p.vx = (Math.random() - 0.5) * 0.04;
  p.vy = (Math.random() - 0.5) * 0.04;
  p.vz = (Math.random() - 0.5) * 0.06;
  p.twinklePhase = Math.random() * Math.PI * 2;
}

// Re-enters a speck from the far or near end of the depth range.
function respawn(p: Particle, spawnFar: boolean): void {
  p.x = Math.random() * 2.4 - 1.2;
  p.y = Math.random() * 2.4 - 1.2;
  if (spawnFar) {
    p.z = 0.82 + Math.random() * (Z_MAX - 0.82);
  } else {
    p.z = Z_MIN + Math.random() * 0.12;
  }
  p.vx = (Math.random() - 0.5) * 0.04;
  p.vy = (Math.random() - 0.5) * 0.04;
  p.vz = (Math.random() - 0.5) * 0.06;
}

// Maps depth to screen position, radius, and base opacity.
function project(p: Particle, time: number) {
  const sx = 960 + (p.x / p.z) * FOCAL * 0.6;
  const sy = 540 + (p.y / p.z) * FOCAL * 0.6;
  const radius = Math.min(9, Math.max(1, 1.2 / p.z));
  const t = (p.z - Z_MIN) / (Z_MAX - Z_MIN);
  const depth = Math.sin(t * Math.PI) * 0.45;
  const twinkle = 1 + 0.2 * Math.sin(time * 1.7 + p.twinklePhase);
  const alpha = depth * twinkle;
  return { sx, sy, radius, alpha };
}

// Returns true when the speck should wrap to the opposite depth end.
function needsRespawn(p: Particle, sx: number, sy: number): boolean {
  if (p.z < Z_MIN || p.z > Z_MAX) return true;
  if (sx < -OFF_MARGIN || sx > W + OFF_MARGIN || sy < -OFF_MARGIN || sy > H + OFF_MARGIN) {
    return true;
  }
  return false;
}

// Picks respawn depth from how the speck left the volume.
function respawnFromExit(p: Particle): void {
  if (p.z < Z_MIN) {
    respawn(p, true);
    return;
  }
  if (p.z > Z_MAX) {
    respawn(p, false);
    return;
  }
  respawn(p, p.vz < 0);
}

// Renders one frame of the dust field.
function drawFrame(
  ctx: CanvasRenderingContext2D,
  scale: number,
  particles: Particle[],
  sprite: HTMLCanvasElement,
  time: number,
  dt: number,
): void {
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = "lighter";

  for (const p of particles) {
    if (dt > 0) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    const { sx, sy, radius, alpha } = project(p, time);
    if (needsRespawn(p, sx, sy)) {
      respawnFromExit(p);
      continue;
    }
    const size = 2 * radius * 3;
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, sx - size / 2, sy - size / 2, size, size);
  }

  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

// Canvas overlay of parallax menu dust.
export function MenuDust() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const k = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * k;
    canvas.height = H * k;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(k, 0, 0, k, 0, 0);

    const sprite = createGlowSprite();
    const particles: Particle[] = Array.from({ length: COUNT }, () => ({
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      twinklePhase: 0,
    }));
    particles.forEach(initParticle);

    if (reduced) {
      drawFrame(ctx, k, particles, sprite, 0, 0);
      return;
    }

    let raf = 0;
    let last = performance.now();
    let time = 0;
    let paused = document.hidden;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (paused) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      time += dt;
      drawFrame(ctx, k, particles, sprite, time, dt);
    };

    const onVisibility = () => {
      if (document.hidden) {
        paused = true;
      } else {
        paused = false;
        last = performance.now();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas className="menu-dust" ref={canvasRef} aria-hidden="true" />;
}
