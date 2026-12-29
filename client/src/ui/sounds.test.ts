// Checks that the effects engine writes what it played, and what failed, to the app log.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logLines = vi.hoisted(() => [] as { level: string; area: string; message: string }[]);

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => path,
  invoke: (_command: string, line: { level: string; area: string; message: string }) => {
    logLines.push(line);
    return Promise.resolve();
  },
}));
vi.unmock("./sounds");

// Minimal Web Audio context: every node connects and starts, and the state can be changed by the test.
class FakeAudioContext extends EventTarget {
  static last: FakeAudioContext;
  state = "running";
  sampleRate = 48000;
  currentTime = 1.5;
  destination = {};

  constructor() {
    super();
    FakeAudioContext.last = this;
  }

  resume(): Promise<void> {
    return Promise.resolve();
  }

  decodeAudioData(): Promise<{ duration: number }> {
    return Promise.resolve({ duration: 2 });
  }

  createGain() {
    return { gain: { value: 1 }, connect: () => {} };
  }

  createBufferSource() {
    return { connect: () => {}, start: () => {}, stop: () => {} };
  }
}

// Answers every clip request with the given status.
function serveClips(status: number): void {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(new ArrayBuffer(8), { status })));
}

// Lines the engine wrote that mention the text.
const written = (text: string) => logLines.filter((line) => line.message.includes(text));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("effects logging", () => {
  beforeEach(() => {
    vi.resetModules();
    logLines.length = 0;
    vi.stubGlobal("AudioContext", FakeAudioContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("logs a clip that cannot load once, however often it is asked for", async () => {
    serveClips(404);
    const sounds = await import("./sounds");
    await settle();
    sounds.playHoverSound();
    sounds.playHoverSound();
    await settle();
    expect(written("hover failed: Error: HTTP 404")).toHaveLength(1);
    expect(written("hyperEnter failed: Error: HTTP 404")).toHaveLength(1);
    expect(written("played")).toHaveLength(0);
  });

  it("logs the first play of a clip with the context state and sliders", async () => {
    serveClips(200);
    const sounds = await import("./sounds");
    sounds.playHyperspaceEnterSound();
    await settle();
    sounds.playHyperspaceEnterSound();
    await settle();
    expect(written("hyperEnter played")).toEqual([
      { level: "info", area: "sound", message: "hyperEnter played: context running at 1.5 s, effects 100, master 100" },
    ]);
  });

  it("logs each change of the audio context state", async () => {
    serveClips(200);
    await import("./sounds");
    FakeAudioContext.last.state = "interrupted";
    FakeAudioContext.last.dispatchEvent(new Event("statechange"));
    expect(written("audio context interrupted")).toHaveLength(1);
  });
});
