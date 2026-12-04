// The game art, sound and music folder (client/game-assets): its location and the music list the app reads at start.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Absolute path of client/game-assets; the installer ships it as `<install dir>/game-assets`. */
export const GAME_ASSETS_DIR = join(ROOT, "client", "game-assets");

/** File name of the music list inside the folder. */
export const MUSIC_LIST_FILE = "music.json";

// Every .ogg under dir, as absolute paths.
function oggFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return oggFiles(path);
    return entry.name.endsWith(".ogg") ? [path] : [];
  });
}

/** Every music track as a `/`-separated path under the folder (`music/<bucket>/<factions>/<name>.ogg`), sorted. */
export function musicPaths() {
  const dir = join(GAME_ASSETS_DIR, "music");
  if (!existsSync(dir)) return [];
  return oggFiles(dir)
    .map((file) => relative(GAME_ASSETS_DIR, file).split("\\").join("/"))
    .sort();
}

/** The music list as the app reads it: a JSON array of track paths. */
export function musicListJson(paths = musicPaths()) {
  return `${JSON.stringify(paths, null, 2)}\n`;
}

/** Writes the music list into the folder so the installer ships it; returns the track count. */
export function writeMusicList() {
  const paths = musicPaths();
  mkdirSync(GAME_ASSETS_DIR, { recursive: true });
  writeFileSync(join(GAME_ASSETS_DIR, MUSIC_LIST_FILE), musicListJson(paths));
  return paths.length;
}
