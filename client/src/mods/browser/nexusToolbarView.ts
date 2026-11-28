// Maps a Nexus download progress event to the toolbar's name, bar, and status text.
import { isLoginRequiredError } from "./nexusBanner.js";
import type { NexusDownloadProgress } from "../types.js";

export type ToolbarDownloadView = {
  name: string;
  /** 0..1 bar fill. */
  progress: number;
  label: string;
  tone: "busy" | "done" | "failed";
};

/** Status line for the latest download; `modName` is the Nexus name once looked up. */
export function toolbarDownloadView(event: NexusDownloadProgress, modName?: string): ToolbarDownloadView {
  const installed = event.installed?.[0]?.name;
  const name = installed ?? modName ?? "Nexus download";
  switch (event.phase) {
    case "done":
      return { name, progress: 1, label: "Installed", tone: "done" };
    case "failed":
      return { name, progress: 0, label: failureLabel(event.error), tone: "failed" };
    case "extracting":
      return { name, progress: 1, label: "Installing", tone: "busy" };
    case "downloading": {
      const share = event.totalBytes > 0 ? Math.min(1, event.receivedBytes / event.totalBytes) : 0;
      return { name, progress: share, label: `${Math.floor(share * 100)}%`, tone: "busy" };
    }
    default:
      return { name, progress: 0, label: "Starting", tone: "busy" };
  }
}

// Short failure text; a missing sign-in reads as an instruction.
function failureLabel(error?: string): string {
  if (error && isLoginRequiredError(error)) return "Sign in to Nexus Mods";
  return error?.trim() || "Failed";
}
