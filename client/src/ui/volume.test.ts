// Volume sliders: clamping, listeners, and the master slider scaling both channels.
import { afterEach, describe, expect, it } from "vitest";
import { channelGain, effectsVolume, masterVolume, musicVolume } from "./volume.js";

describe("volume sliders", () => {
  afterEach(() => {
    for (const setting of [masterVolume, musicVolume, effectsVolume]) setting.set(setting.defaultValue);
  });

  it("clamps to 0-100 and tells listeners", () => {
    let calls = 0;
    const unsubscribe = effectsVolume.subscribe(() => (calls += 1));
    effectsVolume.set(140);
    expect(effectsVolume.get()).toBe(100);
    effectsVolume.set(-5);
    expect(effectsVolume.get()).toBe(0);
    unsubscribe();
    effectsVolume.set(50);
    expect(calls).toBe(2);
  });

  it("scales music and effects by the master slider", () => {
    expect(channelGain(effectsVolume)).toBe(1);
    expect(channelGain(musicVolume)).toBe(1);
    musicVolume.set(60);
    expect(channelGain(musicVolume)).toBeCloseTo(0.36);
    masterVolume.set(50);
    expect(channelGain(effectsVolume)).toBeCloseTo(0.25);
    expect(channelGain(musicVolume)).toBeCloseTo(0.09);
    masterVolume.set(0);
    expect(channelGain(effectsVolume)).toBe(0);
  });
});
