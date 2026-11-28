// The IOI release this project is built and tested against, and a check of a mod list against it.
import type { ModIdentity } from "../types";

/** IOI as installed in the dev mods folder (fbmod header and the app's Nexus download index, 2026-11-22). */
export const SUPPORTED_IOI = {
  name: "IOI - Instant Online Improvements V7.02",
  version: "7.02",
  nexusModId: 3658,
  nexusFileId: 34662,
} as const;

/** How a mod list's IOI compares to the supported release. */
export type IoiCheck = { kind: "none" } | { kind: "supported" } | { kind: "other"; found: ModIdentity };

// True for the main IOI mod; its compatibility patch has no "Instant Online Improvements" in the title.
function isIoiMain(mod: ModIdentity): boolean {
  return mod.name.toLowerCase().includes("instant online improvements");
}

/** Classifies the IOI in a mod list: absent, the supported version, or another version. */
export function checkIoi(mods: readonly ModIdentity[]): IoiCheck {
  const ioi = mods.filter(isIoiMain);
  if (ioi.length === 0) return { kind: "none" };
  if (ioi.some((mod) => mod.version === SUPPORTED_IOI.version)) return { kind: "supported" };
  return { kind: "other", found: ioi[0] };
}
