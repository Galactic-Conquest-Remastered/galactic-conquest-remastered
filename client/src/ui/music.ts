// Background music: a crossfading playlist bed (menu, GC ambient, GC battle), silent while the app window is unfocused.
import { appLogOnce, describeError } from "../app/AppLog";
import { loadMusicTracks, musicTracks, pickTracks, shuffleTracks, type MusicBucket, type MusicTrack } from "./musicTracks";
import { isAppFocused, subscribeAppFocus } from "./appFocus";
import { channelGain, masterVolume, musicVolume } from "./volume";

export type MusicBed =
  | { kind: "none" }
  | { kind: "menu" }
  | { kind: "ambient"; factions: string[] }
  | { kind: "battle"; factions: string[]; final?: boolean };

/** Who owns the bed: front-end menus, the lobby-to-map wipe (silence), or the galaxy HUD. */
export type MusicScope = "menu" | "handoff" | "galaxy";

/** Last opening track per bed, so a new campaign does not start on the same track as the last one. */
const OPENERS_KEY = "gc.musicOpeners";
/** Music sits under the UI one-shots at full slider. */
const BASE_GAIN = 0.55;
/** Bed switches inside one scope (ambient <-> battle). */
const BED_FADE_S = 1.6;
/** Menu bed fades out over this long from the cover wipe; the galaxy bed fades in only after it. */
const HANDOFF_OUT_S = 4.5;
/** Galaxy music rises with the reveal wipe and a little past it. */
const GALAXY_IN_S = 2.5;
/** The first menu bed after the boot loader fades in over this long. */
const FIRST_MENU_IN_S = 3;
/** Overlap between consecutive tracks of one bed. */
const TRACK_XFADE_S = 3;
/** The next track starts buffering this long before the crossfade. */
const PRELOAD_LEAD_S = 15;
const FOCUS_FADE_S = 0.5;
const TICK_MS = 33;

type Deck = {
  el: HTMLAudioElement;
  level: number;
  target: number;
  rate: number;
  onSilent?: () => void;
};

/** A bed set aside while another plays: its track, playlist state and deck. */
type ParkedBed = { key: string; tracks: MusicTrack[]; queue: MusicTrack[]; last: string | null; deck: Deck };

let focusLevel = 0;
let focusTarget = 0;
let scope: MusicScope = "menu";
let galaxyBed: MusicBed | null = null;
let bedKey = "none";
let bedTracks: MusicTrack[] = [];
// Track to play before the regular bed pool (final-battle opener), cleared once used.
let bedOpener: MusicTrack | null = null;
let bedLast: string | null = null;
/** Rest of the bed's current shuffled pass; refilled with a new shuffle when empty. */
let bedQueue: MusicTrack[] = [];
let bedDeck: Deck | null = null;
/** Buffered element for the bed's next track, picked ahead of the crossfade. */
let bedNext: { el: HTMLAudioElement; url: string } | null = null;
const fadingDecks = new Set<Deck>();
/** Track URLs that failed to load or decode, skipped by later picks until a catalog refresh. */
const brokenUrls = new Set<string>();
/** True once the current bed tried reloading music.json after every track failed. */
let bedCatalogRefreshed = false;
/** The ambient bed a battle took over, paused in place until that battle ends. */
let parked: ParkedBed | null = null;
let menuStarted = false;
/** Timestamp when the menu fade-out ends; the galaxy bed does not start before it. */
let menuFadeEndsAt = 0;
/** True once the galaxy bed has started in the current galaxy scope. */
let galaxyEntered = false;
let galaxyWaitTimer = 0;
let timer = 0;
let lastTick = 0;
let started = false;

// A slider change needs one pass of the fade loop to reach the elements.
musicVolume.subscribe(ensureTicking);
masterVolume.subscribe(ensureTicking);

// Makes a silent, buffering audio element.
function makeElement(url: string): HTMLAudioElement {
  const el = new Audio(url);
  el.preload = "auto";
  el.volume = 0;
  el.addEventListener("error", () => {
    const name = decodeURIComponent(url).split(/[\\/]/).pop();
    appLogOnce("warn", "music", `Track failed to load: ${name} (media error ${el.error?.code ?? "unknown"})`);
  });
  return el;
}

// Wraps an element in a silent deck and starts it when the window has focus.
function openDeck(el: HTMLAudioElement): Deck {
  const deck: Deck = { el, level: 0, target: 0, rate: 1 };
  if (focusLevel > 0 || focusTarget > 0) tryPlay(el);
  return deck;
}

// Plays an element; autoplay refusals retry on the next user gesture.
function tryPlay(el: HTMLAudioElement): void {
  void el.play().catch((err: unknown) => {
    // A pause that lands while play() is still starting is routine, not a fault.
    if ((err as Error | null)?.name !== "AbortError") appLogOnce("warn", "music", `Playback refused: ${describeError(err)}`);
    armGestureRetry();
  });
}

let gestureArmed = false;
// Retries every live deck once the player clicks or presses a key.
function armGestureRetry(): void {
  if (gestureArmed || typeof window === "undefined") return;
  gestureArmed = true;
  const retry = () => {
    gestureArmed = false;
    window.removeEventListener("pointerdown", retry, true);
    window.removeEventListener("keydown", retry, true);
    if (focusTarget > 0) allDecks().forEach((d) => d.el.paused && tryPlay(d.el));
  };
  window.addEventListener("pointerdown", retry, true);
  window.addEventListener("keydown", retry, true);
}

// Ramps a deck toward a level over the given seconds.
function fadeDeck(deck: Deck, target: number, seconds: number, onSilent?: () => void): void {
  deck.target = target;
  deck.rate = seconds <= 0 ? Infinity : Math.abs(target - deck.level) / seconds || 1;
  deck.onSilent = onSilent;
  ensureTicking();
}

// Every deck that still has an element.
function allDecks(): Deck[] {
  const out = [...fadingDecks];
  if (bedDeck) out.push(bedDeck);
  return out;
}

// Stops an element and releases its buffer.
function killElement(el: HTMLAudioElement): void {
  el.pause();
  el.removeAttribute("src");
  el.load();
}

// Fades a deck out, then drops it.
function retireDeck(deck: Deck, seconds: number): void {
  fadingDecks.add(deck);
  fadeDeck(deck, 0, seconds, () => {
    fadingDecks.delete(deck);
    killElement(deck.el);
  });
}

// Reads the remembered opening track of a bed.
function readOpener(key: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(OPENERS_KEY) ?? "{}") as Record<string, string>;
    return typeof map[key] === "string" ? map[key] : null;
  } catch {
    return null;
  }
}

// Remembers the opening track of a bed for the next session.
function saveOpener(key: string, url: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(OPENERS_KEY) ?? "{}") as Record<string, string>;
    map[key] = url;
    localStorage.setItem(OPENERS_KEY, JSON.stringify(map));
  } catch {
    // Storage blocked: the shuffle is still random, only the opener memory is lost.
  }
}

// Tracks eligible for playback after excluding any URLs that errored.
function playableBedTracks(): MusicTrack[] {
  return bedTracks.filter((t) => !brokenUrls.has(t.url));
}

// Next bed track from a shuffled pass: every track once per pass, no track twice in a row.
function nextBedTrack(): MusicTrack | null {
  if (bedOpener) {
    const first = bedOpener;
    bedOpener = null;
    if (!brokenUrls.has(first.url)) {
      bedLast = first.url;
      return first;
    }
  }
  const eligible = playableBedTracks();
  if (eligible.length === 0) return null;
  bedQueue = bedQueue.filter((t) => !brokenUrls.has(t.url));
  if (bedQueue.length === 0) {
    const opening = bedLast === null;
    bedQueue = shuffleTracks(eligible, opening ? readOpener(bedKey) : bedLast);
    if (opening) saveOpener(bedKey, bedQueue[0].url);
  }
  const t = bedQueue.shift()!;
  bedLast = t.url;
  return t;
}

// Drops the buffered next track (bed changed).
function dropBedNext(): void {
  if (bedNext) killElement(bedNext.el);
  bedNext = null;
}

// Re-fetches music.json once after every track in a bed failed, then retries playback.
async function refreshCatalogAndRetry(key: string, bed: MusicBed, fadeS: number): Promise<void> {
  const loaded = await loadMusicTracks();
  if (!loaded || bedKey !== key || bedDeck !== null) return;
  brokenUrls.clear();
  bedTracks = selectBedTracks(musicTracks(), bed);
  bedQueue = [];
  bedLast = null;
  startBedTrack(fadeS, bed);
}

// Preloads the next track ahead of the crossfade, discarding it if loading fails.
function bufferNextTrack(): void {
  const t = nextBedTrack();
  if (!t) return;
  const el = makeElement(t.url);
  el.addEventListener(
    "error",
    () => {
      brokenUrls.add(t.url);
      if (bedNext?.el === el) dropBedNext();
    },
    { once: true },
  );
  bedNext = { el, url: t.url };
}

// Starts the bed's next track (buffered one if ready) and fades it in; the outgoing deck overlaps.
function startBedTrack(fadeS: number, bed?: MusicBed): void {
  let el: HTMLAudioElement;
  let trackUrl: string;
  if (bedNext && !bedNext.el.error && !brokenUrls.has(bedNext.url)) {
    el = bedNext.el;
    trackUrl = bedNext.url;
    bedNext = null;
  } else {
    dropBedNext();
    const t = nextBedTrack();
    if (!t) {
      if (bed && !bedCatalogRefreshed) {
        bedCatalogRefreshed = true;
        void refreshCatalogAndRetry(bedKey, bed, fadeS);
      }
      return;
    }
    el = makeElement(t.url);
    trackUrl = t.url;
  }
  const key = bedKey;
  const deck = openDeck(el);
  let handedOff = false;
  // Crossfade into the next track a few seconds before this one ends.
  const handOff = () => {
    if (handedOff || bedKey !== key || bedDeck !== deck) return;
    handedOff = true;
    bedDeck = null;
    retireDeck(deck, TRACK_XFADE_S);
    startBedTrack(TRACK_XFADE_S, bed);
  };
  el.addEventListener(
    "error",
    () => {
      brokenUrls.add(trackUrl);
      if (handedOff || bedKey !== key || bedDeck !== deck) return;
      handedOff = true;
      bedDeck = null;
      killElement(deck.el);
      startBedTrack(fadeS, bed);
    },
    { once: true },
  );
  el.addEventListener("timeupdate", () => {
    const left = el.duration - el.currentTime;
    if (!Number.isFinite(left) || bedKey !== key || bedDeck !== deck) return;
    if (!bedNext && left <= PRELOAD_LEAD_S + TRACK_XFADE_S) bufferNextTrack();
    if (left <= TRACK_XFADE_S) handOff();
  });
  el.addEventListener("ended", handOff);
  bedDeck = deck;
  fadeDeck(deck, 1, fadeS);
}

// Buckets that make up a bed.
function bedBuckets(bed: MusicBed): MusicBucket[] {
  if (bed.kind === "menu") return ["menu"];
  if (bed.kind === "ambient") return ["ambient"];
  if (bed.kind === "battle") return ["battle"];
  return [];
}

/** Picks tracks for a bed, falling back across the bucket when a faction filter has no matches. */
export function selectBedTracks(tracks: readonly MusicTrack[], bed: MusicBed): MusicTrack[] {
  if (bed.kind === "none") return [];
  if (bed.kind === "menu") return pickTracks(tracks, ["menu"], []);
  const buckets = bedBuckets(bed);
  const matching = pickTracks(tracks, buckets, bed.factions);
  if (matching.length > 0) return matching;
  const sameBucket = pickTracks(tracks, buckets, []);
  if (sameBucket.length > 0) return sameBucket;
  return bed.kind === "battle" ? pickTracks(tracks, ["final-battle"], []) : [];
}

// Stable identity of a bed, so repeated calls with the same bed keep the playing track.
function keyOf(bed: MusicBed): string {
  if (bed.kind === "ambient") return `ambient:${[...bed.factions].sort().join("+")}`;
  if (bed.kind === "battle") return `battle${bed.final ? ":final" : ""}:${[...bed.factions].sort().join("+")}`;
  return bed.kind;
}

// Drops the parked bed for good: its element is released and it cannot resume.
function dropParked(): void {
  if (!parked) return;
  const p = parked;
  parked = null;
  fadingDecks.delete(p.deck);
  killElement(p.deck.el);
}

// Fades a deck to silence and pauses it in place, so the bed can resume at the same spot.
function parkDeck(p: ParkedBed, fadeS: number): void {
  parked = p;
  fadingDecks.add(p.deck);
  fadeDeck(p.deck, 0, fadeS, () => {
    fadingDecks.delete(p.deck);
    p.deck.el.pause();
  });
}

// Brings a parked bed back as the playing bed and fades it in over inS.
function resumeBed(p: ParkedBed, inS: number): void {
  fadingDecks.delete(p.deck);
  p.deck.onSilent = undefined;
  bedKey = p.key;
  bedTracks = p.tracks;
  bedQueue = p.queue;
  bedLast = p.last;
  bedDeck = p.deck;
  if (p.deck.el.paused) tryPlay(p.deck.el);
  fadeDeck(p.deck, 1, inS);
}

// Switches the playing bed: the old one fades out over outS while the new one fades in over inS.
// An ambient bed that a battle takes over is parked; when a matching ambient bed comes back, it resumes.
function applyBed(bed: MusicBed, outS: number, inS: number): void {
  start();
  const key = keyOf(bed);
  if (key === bedKey) return;
  const outgoing: ParkedBed | null = bedDeck ? { key: bedKey, tracks: bedTracks, queue: bedQueue, last: bedLast, deck: bedDeck } : null;
  dropBedNext();
  if (parked && parked.key === key) {
    const p = parked;
    parked = null;
    if (outgoing) retireDeck(outgoing.deck, outS);
    resumeBed(p, inS);
    return;
  }
  dropParked();
  if (outgoing) {
    if (bed.kind === "battle" && outgoing.key.startsWith("ambient:")) parkDeck(outgoing, outS);
    else retireDeck(outgoing.deck, outS);
  }
  bedDeck = null;
  bedKey = key;
  bedLast = null;
  bedQueue = [];
  bedCatalogRefreshed = false;
  bedTracks = selectBedTracks(musicTracks(), bed);
  // A final battle opens on one of its own tracks (or any final-battle track), then continues on the regular battle pool.
  bedOpener = null;
  if (bed.kind === "battle" && bed.final) {
    let finals = pickTracks(musicTracks(), ["final-battle"], bed.factions).filter((t) => !brokenUrls.has(t.url));
    if (finals.length === 0) finals = pickTracks(musicTracks(), ["final-battle"], []).filter((t) => !brokenUrls.has(t.url));
    if (finals.length > 0) bedOpener = finals[Math.floor(Math.random() * finals.length)];
  }
  startBedTrack(inS, bed);
}

// Clears a pending galaxy start (the scope left the galaxy before it began).
function cancelGalaxyWait(): void {
  if (galaxyWaitTimer) window.clearTimeout(galaxyWaitTimer);
  galaxyWaitTimer = 0;
}

// Starts the galaxy bed in galaxy scope once the menu has finished fading out; later calls just retarget it.
function startGalaxyBed(): void {
  if (scope !== "galaxy" || !galaxyBed || galaxyWaitTimer) return;
  const waitMs = galaxyEntered ? 0 : menuFadeEndsAt - performance.now();
  if (waitMs > 0) {
    galaxyWaitTimer = window.setTimeout(() => {
      galaxyWaitTimer = 0;
      startGalaxyBed();
    }, waitMs);
    return;
  }
  const fade = galaxyEntered;
  galaxyEntered = true;
  applyBed(galaxyBed, fade ? BED_FADE_S : HANDOFF_OUT_S, fade ? BED_FADE_S : GALAXY_IN_S);
}

// Sets who owns the music. Menu plays the menu bed; handoff fades to silence with the wipe; galaxy plays the HUD's bed.
export function setMusicScope(next: MusicScope): void {
  if (next === scope && bedKey !== "none") return;
  const prev = scope;
  scope = next;
  if (next !== "galaxy") {
    galaxyEntered = false;
    cancelGalaxyWait();
  }
  if (next === "menu") {
    if (prev !== "menu") galaxyBed = null;
    const inS = menuStarted ? BED_FADE_S : FIRST_MENU_IN_S;
    menuStarted = true;
    applyBed({ kind: "menu" }, BED_FADE_S, inS);
  } else if (next === "handoff") {
    menuFadeEndsAt = performance.now() + HANDOFF_OUT_S * 1000;
    applyBed({ kind: "none" }, HANDOFF_OUT_S, 0);
  } else {
    startGalaxyBed();
  }
}

// The galaxy HUD's requested bed; it plays only once the galaxy owns the music (the hidden warm map never does).
export function setGalaxyMusicBed(bed: MusicBed): void {
  galaxyBed = bed;
  startGalaxyBed();
}

// Moves a value toward a target by at most step.
function approach(v: number, target: number, step: number): number {
  if (v < target) return Math.min(target, v + step);
  return Math.max(target, v - step);
}

// Advances every fade and writes element volumes; stops when nothing moves.
function tick(): void {
  const now = performance.now();
  const dt = Math.min(0.25, (now - lastTick) / 1000);
  lastTick = now;
  focusLevel = approach(focusLevel, focusTarget, dt / FOCUS_FADE_S);
  const gain = channelGain(musicVolume) * BASE_GAIN * focusLevel;
  let moving = focusLevel !== focusTarget;
  for (const deck of allDecks()) {
    deck.level = approach(deck.level, deck.target, deck.rate * dt);
    if (deck.level !== deck.target) moving = true;
    deck.el.volume = Math.min(1, Math.max(0, deck.level * gain));
    if (deck.level === 0 && deck.target === 0 && deck.onSilent) {
      const done = deck.onSilent;
      deck.onSilent = undefined;
      done();
    }
  }
  if (focusLevel === 0 && focusTarget === 0) allDecks().forEach((d) => d.el.pause());
  if (!moving) {
    window.clearInterval(timer);
    timer = 0;
  }
}

// Starts the fade loop if it is idle.
function ensureTicking(): void {
  if (timer || typeof window === "undefined") return;
  lastTick = performance.now();
  timer = window.setInterval(tick, TICK_MS);
}

// Updates the focus gate: unfocused fades to silence and pauses, focused resumes.
function setFocused(focused: boolean): void {
  const target = focused ? 1 : 0;
  if (target === focusTarget) return;
  focusTarget = target;
  if (focused) allDecks().forEach((d) => d.el.paused && tryPlay(d.el));
  ensureTicking();
}

// Snapshot of the engine for debugging (scope, bed, gates, and each deck's track, level and element state).
export function musicDebugState() {
  const deck = (d: Deck | null) =>
    d && { src: d.el.src.split("/").pop(), level: d.level, volume: d.el.volume, paused: d.el.paused, time: d.el.currentTime };
  return {
    scope,
    bedKey,
    volume: musicVolume.get(),
    focusLevel,
    bed: deck(bedDeck),
    next: bedNext?.url.split("/").pop() ?? null,
    parked: deck(parked?.deck ?? null),
    fading: [...fadingDecks].map(deck),
  };
}

// Debug: jumps the playing bed track to the given seconds before its end.
export function musicDebugSeek(secondsLeft: number): void {
  const el = bedDeck?.el;
  if (el && Number.isFinite(el.duration)) el.currentTime = Math.max(0, el.duration - secondsLeft);
}

// Follows the shared app-focus store once (DOM focus plus the Tauri window event).
function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  setFocused(isAppFocused());
  subscribeAppFocus(setFocused);
}

/** Resets all active decks, timers, and module state (tests only). */
export function resetMusicForTests(): void {
  cancelGalaxyWait();
  if (timer) window.clearInterval(timer);
  timer = 0;
  dropBedNext();
  dropParked();
  if (bedDeck) killElement(bedDeck.el);
  bedDeck = null;
  for (const deck of fadingDecks) killElement(deck.el);
  fadingDecks.clear();
  brokenUrls.clear();
  bedCatalogRefreshed = false;
  focusLevel = 0;
  focusTarget = 0;
  scope = "menu";
  galaxyBed = null;
  bedKey = "none";
  bedTracks = [];
  bedOpener = null;
  bedLast = null;
  bedQueue = [];
  menuStarted = false;
  menuFadeEndsAt = 0;
  galaxyEntered = false;
  started = false;
}
