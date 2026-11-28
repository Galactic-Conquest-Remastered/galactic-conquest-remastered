// Music catalog: every bundled Opus track, tagged by bucket and faction folder (`assets/music/<bucket>/<factions>/<name>.ogg`).

export type MusicBucket =
  | "menu"
  | "ambient"
  | "battle"
  | "final-battle";

export type MusicTrack = {
  url: string;
  name: string;
  bucket: MusicBucket;
  /** Faction ids this track fits; empty means any faction. */
  factions: string[];
};

const URLS = import.meta.glob("../assets/music/**/*.ogg", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

// Parses one glob path into a tagged track, or null when the path does not follow the layout.
// `battle/final-battle/...` is its own bucket; the folder right above the file names its factions.
export function parseTrackPath(path: string, url: string): MusicTrack | null {
  const m = /music\/(.+)\.ogg$/.exec(path);
  if (!m) return null;
  const parts = m[1].split("/");
  if (parts.length < 2) return null;
  const name = parts[parts.length - 1];
  let bucket = parts[0];
  let folders = parts.slice(1, -1);
  if (bucket === "battle" && folders[0] === "final-battle") {
    bucket = "final-battle";
    folders = folders.slice(1);
  }
  const faction = folders[folders.length - 1] ?? "any";
  return {
    url,
    name,
    bucket: bucket as MusicBucket,
    factions: faction === "any" ? [] : faction.split("+"),
  };
}

export const MUSIC_TRACKS: readonly MusicTrack[] = Object.entries(URLS)
  .map(([path, url]) => parseTrackPath(path, url))
  .filter((t): t is MusicTrack => t !== null);

// Tracks in the given buckets that fit any of the factions (all tracks when no factions are known).
export function pickTracks(
  tracks: readonly MusicTrack[],
  buckets: readonly MusicBucket[],
  factions: readonly string[],
): MusicTrack[] {
  return tracks.filter(
    (t) =>
      buckets.includes(t.bucket) &&
      (t.factions.length === 0 || factions.length === 0 || t.factions.some((f) => factions.includes(f))),
  );
}

/** A uniform random float in [0, 1). */
export type RandomSource = () => number;

// Crypto-backed random float, falling back to Math.random where crypto is missing.
export function cryptoRandom(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 2 ** 32;
  }
  return Math.random();
}

// Fisher-Yates shuffle of a copy; the result never starts on `avoidFirst` when another track exists.
export function shuffleTracks(
  tracks: readonly MusicTrack[],
  avoidFirst: string | null,
  random: RandomSource = cryptoRandom,
): MusicTrack[] {
  const out = [...tracks];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  if (out.length > 1 && out[0].url === avoidFirst) {
    const j = 1 + Math.floor(random() * (out.length - 1));
    [out[0], out[j]] = [out[j], out[0]];
  }
  return out;
}
