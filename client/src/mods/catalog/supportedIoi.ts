// The IOI release this project is built and tested against, and a check of a mod list against it.
import type { ModIdentity } from "../types";

/** IOI as its fbmod header names it, and its mod number on Nexus Mods (the start warnings name its version and mod number). */
export const SUPPORTED_IOI = {
  name: "IOI - Instant Online Improvements V7.02",
  version: "7.02",
  nexusModId: 3658,
} as const;

/** How a mod list's IOI compares to the supported release. */
export type IoiCheck = { kind: "none" } | { kind: "supported" } | { kind: "other"; found: ModIdentity };

// True for the main IOI mod; its compatibility patch has no "Instant Online Improvements" in the title.
function isIoiMain(mod: ModIdentity): boolean {
  return mod.name.toLowerCase().includes("instant online improvements");
}

// True for IOI's compatibility patch, not another mod's patch (Battlefront+ has its own).
function isIoiPatch(mod: ModIdentity): boolean {
  return /(?:^|[^a-z0-9])ioi(?:$|[^a-z0-9]).*compatibility ?patch/i.test(mod.name);
}

/** True when a mod list loads IOI's compatibility patch before IOI itself; false when either is missing. */
export function hasIoiPatchFirst(mods: readonly ModIdentity[]): boolean {
  const main = mods.findIndex(isIoiMain);
  const patch = mods.findIndex(isIoiPatch);
  return patch >= 0 && main > patch;
}

/** Classifies the IOI in a mod list: absent, the supported version, or another version. */
export function checkIoi(mods: readonly ModIdentity[]): IoiCheck {
  const ioi = mods.filter(isIoiMain);
  if (ioi.length === 0) return { kind: "none" };
  if (ioi.some((mod) => mod.version === SUPPORTED_IOI.version)) return { kind: "supported" };
  return { kind: "other", found: ioi[0] };
}

/** Why a campaign has no IOI: not on this PC, in no saved collection, or in one the campaign does not use. */
export type IoiAbsence = "not-installed" | "not-collected" | "not-selected";

/** Which step the player is missing, for a campaign whose mods lack IOI. */
export function ioiAbsence(
  installed: readonly ModIdentity[],
  collections: readonly { mods: readonly ModIdentity[] }[],
): IoiAbsence {
  if (checkIoi(installed).kind === "none") return "not-installed";
  return collections.some((collection) => checkIoi(collection.mods).kind !== "none") ? "not-selected" : "not-collected";
}
