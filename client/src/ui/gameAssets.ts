// URLs for the game art, sound and music kept out of the bundle: client/game-assets on the dev server, <install dir>/game-assets in a release.
import { convertFileSrc } from "@tauri-apps/api/core";
import { resourceDir, sep } from "@tauri-apps/api/path";

const FOLDER = "game-assets";

/** The music list inside the folder (written by scripts/build/gameAssets.mjs). */
export const MUSIC_LIST = "music.json";

// The installed folder in a release; null on the dev server and in tests, where Vite serves the repo folder.
const installedFolder: string | null = import.meta.env.DEV ? null : `${await resourceDir()}${sep()}${FOLDER}`;

// Encodes one path part for the dev server, which never decodes reserved characters: `+` in a faction folder stays as is.
const devPart = (part: string): string => encodeURI(part).replace(/[?#]/g, encodeURIComponent);

/** URL of one file in the folder, given as a `/`-separated path such as `menu/hub-host.jpg`. */
export function gameAsset(path: string): string {
  const parts = path.split("/");
  if (installedFolder === null) return `/${FOLDER}/${parts.map(devPart).join("/")}`;
  return convertFileSrc([installedFolder, ...parts].join(sep()));
}

/** Points the stylesheet's art variables and the window icon at the folder; call once at start. */
export function applyGameAssetStyles(): void {
  document.documentElement.style.setProperty("--gc-mod-thumb-art", `url("${gameAsset("menu/multiplayer-new.jpg")}")`);
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.type = "image/png";
  icon.href = gameAsset("favicon.png");
  document.head.appendChild(icon);
}
