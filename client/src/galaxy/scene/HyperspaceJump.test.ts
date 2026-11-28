// Checks the hyperspace jump timeline: parked ends, fades, hidden travel, one continuous path, and the bolt riding it.
import { describe, expect, it } from "vitest";
import { MOTION_MS_PER_MOVE } from "../../net/wire/playback.js";
import { HyperspaceJump, JUMP_PHASES } from "./HyperspaceJump.js";

const FROM = { x: 0, y: 1, z: 0, length: 1 };
const TO = { x: 10, y: 1.2, z: -4, length: 1.2 };
const PARK = Math.PI / 6;
const jump = HyperspaceJump.instance;

describe("HyperspaceJump", () => {
  it("starts and ends parked over each planet", () => {
    expect(jump.pose(0, FROM, TO, PARK)).toEqual(jump.parked(FROM, PARK));
    const end = jump.pose(1, FROM, TO, PARK);
    expect(end.x).toBe(TO.x);
    expect(end.z).toBe(TO.z);
    expect(end.yaw).toBeCloseTo(PARK);
    expect(end.stretch).toBe(1);
    expect(end.visible).toBe(true);
  });

  it("faces the destination before moving", () => {
    const turned = jump.pose(JUMP_PHASES.turn - 1e-6, FROM, TO, PARK);
    expect(turned.yaw).toBeCloseTo(jump.yawToward(TO.x - FROM.x, TO.z - FROM.z), 4);
    expect(turned.x).toBe(FROM.x);
  });

  it("keeps the entry flash at 874 ms for the jump sound and ends the exit before the move ends", () => {
    expect(JUMP_PHASES.entry * MOTION_MS_PER_MOVE).toBeCloseTo(874, 6);
    expect(JUMP_PHASES.exit).toBeLessThan(1);
  });

  it("hides the hull while it is in hyperspace", () => {
    const mid = (JUMP_PHASES.entry + JUMP_PHASES.travel) / 2;
    expect(jump.pose(mid, FROM, TO, PARK).visible).toBe(false);
  });

  it("joins phases without a pose jump", () => {
    for (const seam of [JUMP_PHASES.turn, JUMP_PHASES.exit]) {
      const a = jump.pose(seam - 1e-6, FROM, TO, PARK);
      const b = jump.pose(seam + 1e-6, FROM, TO, PARK);
      expect(b.x).toBeCloseTo(a.x, 3);
      expect(b.z).toBeCloseTo(a.z, 3);
      expect(b.yaw).toBeCloseTo(a.yaw, 3);
      expect(b.alpha ?? 1).toBeCloseTo(a.alpha ?? 1, 3);
    }
  });

  it("draws the bolt only while the ship is between planets", () => {
    expect(jump.fx(0.1, FROM, TO).bolt).toBeNull();
    expect(jump.fx(0.95, FROM, TO).bolt).toBeNull();
    const bolt = jump.fx((JUMP_PHASES.entry + JUMP_PHASES.travel) / 2, FROM, TO).bolt;
    expect(bolt).not.toBeNull();
    expect(bolt!.head).toBeGreaterThan(bolt!.tail);
  });

  it("moves the hull and the bolt head as one point that never stops or backs up", () => {
    const path = jump.path(FROM, TO);
    const along = (p: { x: number; z: number }) => (p.x - FROM.x) * path.ux + (p.z - FROM.z) * path.uz;
    let last = -1;
    for (let k = 1; k < 400; k++) {
      const t = JUMP_PHASES.turn + ((JUMP_PHASES.exit - JUMP_PHASES.turn) * k) / 400;
      const u = jump.along(t, path);
      expect(u).toBeGreaterThan(last);
      last = u;
      const bolt = jump.fx(t, FROM, TO).bolt;
      if (bolt) expect(bolt.head * path.dist).toBeCloseTo(u, 6);
      const pose = jump.pose(t, FROM, TO, PARK);
      expect(along(pose)).toBeCloseTo(u, 6);
    }
    // The hull fades out where the bolt starts and fades back in where it ends.
    expect(jump.pose(JUMP_PHASES.entry - 1e-6, FROM, TO, PARK).alpha).toBeLessThan(0.01);
    expect(jump.pose(JUMP_PHASES.turn + 1e-6, FROM, TO, PARK).alpha).toBeCloseTo(1, 3);
    expect(jump.pose(JUMP_PHASES.exit - 1e-6, FROM, TO, PARK).alpha).toBeCloseTo(1, 3);
    const end = jump.fx(JUMP_PHASES.travel - 1e-9, FROM, TO).bolt!;
    expect(end.tail).toBeCloseTo(end.head, 6);
  });

  it("flashes at the departure, then at the arrival", () => {
    const mid = (JUMP_PHASES.entry + JUMP_PHASES.travel) / 2;
    expect(jump.fx(JUMP_PHASES.entry, FROM, TO).flashFrom).toBeGreaterThan(0);
    expect(jump.fx(JUMP_PHASES.travel + 0.02, FROM, TO).flashTo).toBeGreaterThan(0);
    expect(jump.fx(mid, FROM, TO).flashFrom + jump.fx(mid, FROM, TO).flashTo).toBe(0);
  });

  it("picks the yaw closest to the current heading", () => {
    expect(jump.closestYaw(0, [])).toBe(0);
    expect(jump.closestYaw(0.1, [Math.PI, 0.2, -1])).toBeCloseTo(0.2);
    const wrap = jump.closestYaw(0.05, [Math.PI * 2 - 0.1, 1]);
    expect(wrap).toBeCloseTo(Math.PI * 2 - 0.1);
  });

  it("faces the neighbor lane closest to the arrival heading", () => {
    const from = { x: 0, z: 0 };
    const back = { x: -10, z: 0 };
    const ahead = { x: 8, z: 2 };
    const side = { x: 0, z: 10 };
    const travel = jump.yawToward(10, 0);
    const yaw = jump.laneYaw(from, [back, ahead, side], travel);
    expect(yaw).toBeCloseTo(jump.yawToward(ahead.x, ahead.z));
  });

  it("slows the ball into the exit so the hull reappears at the same speed, with no sudden drop", () => {
    const path = jump.path(FROM, TO);
    const h = 1e-5;
    const before = (jump.along(JUMP_PHASES.travel - h, path) - jump.along(JUMP_PHASES.travel - 2 * h, path)) / h;
    const after = (jump.along(JUMP_PHASES.travel + 2 * h, path) - jump.along(JUMP_PHASES.travel + h, path)) / h;
    expect(after).toBeCloseTo(before, 0);
    const cruise = (jump.along(JUMP_PHASES.entry + 0.05, path) - jump.along(JUMP_PHASES.entry + 0.05 - h, path)) / h;
    expect(cruise).toBeGreaterThan(before);
  });

  it("keeps most of a short lane as bolt and gives long lanes the full run-up and run-out", () => {
    for (const dist of [0.5, 1, 2, 4]) {
      const path = jump.path(FROM, { ...TO, x: dist, z: 0 });
      expect(path.runUp + path.runOut).toBeLessThanOrEqual(dist * 0.3 + 1e-9);
    }
    const far = jump.path(FROM, { ...TO, x: 100, z: 0 });
    expect(far.runUp).toBeCloseTo(0.9 * FROM.length);
    expect(far.runOut).toBeCloseTo(1.3 * TO.length);
  });
});
