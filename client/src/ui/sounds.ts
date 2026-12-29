// Plays BF2 Collection hover and click one-shots ripped from Frostbite XAS chunks.
import { appLog, appLogOnce, describeError } from "../app/AppLog";
import { channelGain, effectsVolume, masterVolume } from "./volume";
import { gameAsset } from "./gameAssets";

const hoverUrl = gameAsset("sfx/hover.wav");
const clickSoftUrl = gameAsset("sfx/click-soft.wav");
const clickHardUrl = gameAsset("sfx/click-hard.wav");
const victoryUrl = gameAsset("sfx/victory.wav");
const defeatUrl = gameAsset("sfx/defeat.wav");
const conquerUrl = gameAsset("sfx/planet-conquer.wav");
const hyperEnterUrl = gameAsset("sfx/hyperspace-enter.wav");
const hyperInsideUrl = gameAsset("sfx/hyperspace-inside.wav");
const hyperExitUrl = gameAsset("sfx/hyperspace-exit.wav");
const explosionUrl = gameAsset("sfx/ship-explosion.wav");

export type ClickKind = "soft" | "hard";

const CLIP_URL = {
  hover: hoverUrl,
  soft: clickSoftUrl,
  hard: clickHardUrl,
  victory: victoryUrl,
  defeat: defeatUrl,
  conquer: conquerUrl,
  hyperEnter: hyperEnterUrl,
  hyperInside: hyperInsideUrl,
  hyperExit: hyperExitUrl,
  explosion: explosionUrl,
} as const;

type ClipKind = keyof typeof CLIP_URL;

// SamplerNodeConfigData.Amplitude from each SoundPatchConfigurationAsset.
const CLIP_GAIN: Record<ClipKind, number> = {
  hover: 0.016,
  // -17.5 dB (10^(-17.5/20) ≈ 0.1334) instead of the raw 0.2 (-14 dB) patch amplitude.
  hard: 0.1334,
  soft: 0.1,
  victory: 0.6,
  defeat: 0.6,
  // The file peaks at -0.3 dB, so it plays at -6 dB.
  conquer: 0.5,
  // Estimated from the file peaks (enter 0.56, inside 1.0, exit 0.95), not by ear: tune by listening.
  hyperEnter: 0.6,
  hyperInside: 0.255,
  hyperExit: 0.425,
  // Dense clip: -9 dB puts its loudest 400 ms level with planet conquer and hyperspace exit (user 2026-12-09). Not tuned by ear.
  explosion: 0.35,
};

let ctx: AudioContext | null = null;
const buffers = new Map<ClipKind, AudioBuffer>();
const playing = new Map<ClipKind, AudioBufferSourceNode>();
const playingGain = new Map<ClipKind, GainNode>();

// Writes a clip that could not load or play to the app log.
function logFailure(kind: ClipKind, err: unknown): void {
  // Keyed without the stack, which differs between a preload and a play of the same broken clip.
  appLogOnce("warn", "sound", `${kind} failed: ${describeError(err)}`, `${kind} failed: ${String(err)}`);
}

// Writes that a clip was sent to the output, once per clip and context state, with what could mute it.
function logPlay(kind: ClipKind, ac: AudioContext): void {
  appLogOnce(
    "info",
    "sound",
    `${kind} played: context ${ac.state} at ${ac.currentTime.toFixed(1)} s, effects ${effectsVolume.get()}, master ${masterVolume.get()}`,
    `${kind} ${ac.state}`,
  );
}

// Logs a new context's state, each change of it, and an output device or renderer error.
function watchContext(ac: AudioContext): AudioContext {
  appLog("info", "sound", `audio context created: ${ac.state}, ${ac.sampleRate} Hz`);
  ac.addEventListener("statechange", () => appLog("info", "sound", `audio context ${ac.state}`));
  ac.addEventListener("error", () => appLog("error", "sound", "audio context error from the output device or renderer"));
  return ac;
}

// Returns the shared AudioContext, creating and resuming it if needed.
function audio(): AudioContext {
  if (!ctx) ctx = watchContext(new AudioContext());
  if (ctx.state === "suspended") {
    ctx.resume().catch((err: unknown) => appLogOnce("warn", "sound", `audio context resume failed: ${describeError(err)}`));
  }
  return ctx;
}

let bus: GainNode | null = null;

// The node every effect plays through, scaled by the sound effects and master sliders.
function output(): GainNode {
  if (!bus) {
    bus = audio().createGain();
    bus.gain.value = channelGain(effectsVolume);
    bus.connect(audio().destination);
  }
  return bus;
}

// Applies a slider change to effects already playing.
function applyEffectsVolume(): void {
  if (bus) bus.gain.value = channelGain(effectsVolume);
}

effectsVolume.subscribe(applyEffectsVolume);
masterVolume.subscribe(applyEffectsVolume);

// Decodes a clip once and keeps the buffer.
async function load(kind: ClipKind): Promise<AudioBuffer> {
  const hit = buffers.get(kind);
  if (hit) return hit;
  const res = await fetch(CLIP_URL[kind]);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const raw = await res.arrayBuffer();
  const buf = await audio().decodeAudioData(raw.slice(0));
  buffers.set(kind, buf);
  return buf;
}

// Starts a one-shot from offsetS into the clip, cutting a still-playing copy of the same clip.
function play(kind: ClipKind, offsetS = 0): void {
  void (async () => {
    try {
      const ac = audio();
      const buf = await load(kind);
      if (offsetS >= buf.duration) return;
      const prev = playing.get(kind);
      if (prev) {
        try {
          prev.stop();
        } catch {
          /* already ended */
        }
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      const gain = ac.createGain();
      gain.gain.value = CLIP_GAIN[kind];
      src.connect(gain);
      gain.connect(output());
      src.onended = () => {
        if (playing.get(kind) === src) {
          playing.delete(kind);
          playingGain.delete(kind);
        }
      };
      playing.set(kind, src);
      playingGain.set(kind, gain);
      src.start(0, Math.min(Math.max(0, offsetS), Math.max(0, buf.duration - 0.01)));
      logPlay(kind, ac);
    } catch (err) {
      logFailure(kind, err);
    }
  })();
}

// Decodes every clip ahead of its first play.
for (const kind of Object.keys(CLIP_URL) as ClipKind[]) void load(kind).catch((err: unknown) => logFailure(kind, err));

// Routes a named UI one-shot to hover, hard click, or soft click.
export function playUiSound(kind: string): void {
  if (kind === "hover") play("hover");
  else if (kind === "hard") play("hard");
  else if (kind === "victory") play("victory");
  else if (kind === "defeat") play("defeat");
  else play("soft");
}

// Navigation highlight (SW02_UX_Navigation_Move_01).
export function playHoverSound(): void {
  play("hover");
}

// Card confirm is hard (Activate_08); tabs and chrome are soft (Tab_02).
export function playClickSound(kind: ClickKind = "soft"): void {
  play(kind);
}

// End-of-round Victory banner stinger (SW02_UX_EOR_Victory_02).
export function playVictorySound(): void {
  play("victory");
}

// End-of-round Defeat banner stinger (SW02_UX_EOR_Defeat_02).
export function playDefeatSound(): void {
  play("defeat");
}

// Planet conquered clip, started offsetS seconds in so a late frame stays on the capture's timeline.
export function playConquerSound(offsetS = 0): void {
  play("conquer", offsetS);
}

// Ship explosion clip, started offsetS seconds in so a late frame stays on the blast's timeline.
export function playExplosionSound(offsetS = 0): void {
  play("explosion", offsetS);
}

// Hyperspace entry clip, started offsetS seconds in so a late frame stays on the jump's timeline.
export function playHyperspaceEnterSound(offsetS = 0): void {
  play("hyperEnter", offsetS);
}

// Fades out a still-playing enter clip (its jump was dropped during the charge-up).
export function cancelHyperspaceEnterSound(): void {
  const src = playing.get("hyperEnter");
  const gain = playingGain.get("hyperEnter");
  if (!src || !gain) return;
  try {
    const ac = audio();
    gain.gain.cancelScheduledValues(ac.currentTime);
    gain.gain.setValueAtTime(gain.gain.value, ac.currentTime);
    gain.gain.linearRampToValueAtTime(0, ac.currentTime + INSIDE_FADE_OUT_S);
    src.stop(ac.currentTime + INSIDE_FADE_OUT_S + 0.02);
  } catch {
    /* already ended */
  }
}

// Hyperspace drop-out clip, started offsetS seconds in so a late frame stays on the jump's timeline.
export function playHyperspaceExitSound(offsetS = 0): void {
  play("hyperExit", offsetS);
}

/** Fade applied when the inside loop starts and when it is stopped. */
const INSIDE_FADE_IN_S = 0.12;
const INSIDE_FADE_OUT_S = 0.25;
/** Failsafe: a loop whose stop never comes (frames halted in a hidden tab) closes itself after this long. */
const INSIDE_MAX_S = 6;

type InsideLoop = { src: AudioBufferSourceNode; gain: GainNode; timer: ReturnType<typeof setTimeout> };
let inside: InsideLoop | null = null;
/** Bumped on every start and stop, so a start still decoding when its stop arrives never plays. */
let insideGen = 0;

// Fades a loop out and stops it, so the cut leaves no click.
function fadeOutLoop(loop: InsideLoop): void {
  clearTimeout(loop.timer);
  try {
    const ac = audio();
    const g = loop.gain.gain;
    g.cancelScheduledValues(ac.currentTime);
    g.setValueAtTime(g.value, ac.currentTime);
    g.linearRampToValueAtTime(0, ac.currentTime + INSIDE_FADE_OUT_S);
    loop.src.stop(ac.currentTime + INSIDE_FADE_OUT_S + 0.02);
  } catch {
    /* already stopped */
  }
}

// Starts the looping inside-hyperspace bed, offsetS seconds in; replaces any loop still running (never stacks).
export function startHyperspaceInside(offsetS = 0): void {
  const gen = ++insideGen;
  if (inside) fadeOutLoop(inside);
  inside = null;
  void (async () => {
    try {
      const ac = audio();
      const buf = await load("hyperInside");
      if (gen !== insideGen) return;
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const gain = ac.createGain();
      gain.gain.setValueAtTime(0, ac.currentTime);
      gain.gain.linearRampToValueAtTime(CLIP_GAIN.hyperInside, ac.currentTime + INSIDE_FADE_IN_S);
      src.connect(gain);
      gain.connect(output());
      const timer = setTimeout(() => {
        if (inside?.src === src) {
          fadeOutLoop(inside);
          inside = null;
        }
      }, INSIDE_MAX_S * 1000);
      inside = { src, gain, timer };
      src.start(0, offsetS % buf.duration);
      logPlay("hyperInside", ac);
    } catch (err) {
      logFailure("hyperInside", err);
    }
  })();
}

// Fades the inside-hyperspace bed out; cancels a start that has not begun playing yet.
export function stopHyperspaceInside(): void {
  insideGen++;
  if (inside) fadeOutLoop(inside);
  inside = null;
}
