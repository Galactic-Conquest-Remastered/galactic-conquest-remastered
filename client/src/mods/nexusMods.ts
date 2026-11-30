// Opens the Battlefront II mods page on Nexus Mods in the player's own browser.
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

/** Battlefront II (2017) mods on Nexus Mods. */
export const NEXUS_MODS_URL = "https://www.nexusmods.com/games/starwarsbattlefront22017/mods";

/** Opens the Nexus Mods page in the default browser (a new tab in a plain browser preview). */
export async function openNexusMods(): Promise<void> {
  if (isTauri()) await openUrl(NEXUS_MODS_URL);
  else window.open(NEXUS_MODS_URL, "_blank", "noopener");
}
