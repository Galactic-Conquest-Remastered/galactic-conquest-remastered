// Checks inertial turns: rate builds from rest, stays capped, brakes onto the target, keeps momentum on retarget, and banks into the turn.
import { describe, expect, it } from "vitest";
import { ShipTurn, TURN_ACCEL_RAD, TURN_SPEED_RAD } from "./ShipTurn.js";

const DT = 1 / 60;

/** Steps `key` toward `target` until settled or `limit` seconds pass; returns the per-frame yaw rates and total time. */
function run(turns: ShipTurn, key: string, target: number, limit = 10) {
  const rates: number[] = [];
  let prev = turns.current(key) ?? 0;
  let total = 0;
  let step = turns.step(key, target, DT);
  while (step.turning && total < limit) {
    rates.push((step.yaw - prev) / DT);
    prev = step.yaw;
    total += DT;
    step = turns.step(key, target, DT);
  }
  return { rates, total, step };
}

describe("ShipTurn", () => {
  it("spins up from rest, never exceeds top rate, and brakes onto the target", () => {
    const turns = new ShipTurn();
    turns.snap("a:1", 0);
    const { rates, total, step } = run(turns, "a:1", Math.PI / 2);
    expect(step.turning).toBe(false);
    expect(step.yaw).toBeCloseTo(Math.PI / 2, 4);
    // First frame moves at most one frame of acceleration.
    expect(rates[0]!).toBeLessThanOrEqual(TURN_ACCEL_RAD * DT + 1e-6);
    expect(Math.max(...rates)).toBeLessThanOrEqual(TURN_SPEED_RAD + 1e-6);
    // Ends slow: the last frames are well under top rate.
    expect(rates[rates.length - 1]!).toBeLessThan(TURN_SPEED_RAD * 0.4);
    // Quarter turn takes accel + cruise + brake, about 1.35s.
    expect(total).toBeGreaterThan(1.1);
    expect(total).toBeLessThan(1.85);
  });

  it("never changes yaw rate faster than its acceleration, even when retargeted mid-turn", () => {
    const turns = new ShipTurn();
    turns.snap("a:1", 0);
    let prev = 0;
    let lastRate = 0;
    for (let i = 0; i < 60; i += 1) {
      const s = turns.step("a:1", Math.PI, DT);
      const rate = (s.yaw - prev) / DT;
      expect(Math.abs(rate - lastRate)).toBeLessThanOrEqual(TURN_ACCEL_RAD * DT + 1e-6);
      lastRate = rate;
      prev = s.yaw;
    }
    // Reverse the order: the hull brakes through zero instead of flipping direction at once.
    const s = turns.step("a:1", -Math.PI / 2, DT);
    const rate = (s.yaw - prev) / DT;
    expect(Math.abs(rate - lastRate)).toBeLessThanOrEqual(TURN_ACCEL_RAD * DT + 1e-6);
    expect(rate).toBeGreaterThan(0);
  });

  it("is settled immediately when already on target", () => {
    const turns = new ShipTurn();
    const s = turns.step("a:1", 1, 0, 1);
    expect(s).toEqual({ yaw: 1, turning: false });
  });

  it("banks into a turn and levels out after it", () => {
    const turns = new ShipTurn();
    turns.snap("a:1", 0);
    turns.bank("a:1", 0, DT);
    let roll = 0;
    let deepest = 0;
    let step = turns.step("a:1", Math.PI / 2, DT);
    while (step.turning) {
      roll = turns.bank("a:1", step.yaw, DT);
      deepest = Math.min(deepest, roll);
      step = turns.step("a:1", Math.PI / 2, DT);
    }
    // Positive yaw turns left, so the hull rolls left (negative) and stays within ~12 degrees.
    expect(deepest).toBeLessThan(-0.1);
    expect(deepest).toBeGreaterThanOrEqual(-0.22);
    for (let i = 0; i < 240; i += 1) roll = turns.bank("a:1", step.yaw, DT);
    expect(Math.abs(roll)).toBeLessThan(0.01);
  });
});
