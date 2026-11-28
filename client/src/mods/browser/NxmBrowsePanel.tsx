// Browse tab: opens the in-app Nexus window, whose Mod Manager and manual downloads (and nxm:// links from the
// player's own browser) install here, one row per download.
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { ModLibraryMetaStore } from "../catalog/LibraryMetaStore.js";
import { useStoreValue } from "../container/hooks.js";
import { ModServices } from "../ModServices.js";
import type { NexusDownloadProgress, NexusModDetail } from "../types.js";
import { isLoginRequiredError, isNexusImage } from "./nexusBanner.js";
import { downloadPercent, megabytesLabel } from "./nxmProgress.js";
import "./NxmBrowsePanel.css";

// How long a finished or failed row stays visible before it is removed.
const DONE_LINGER_MS = 4000;
const FAILED_LINGER_MS = 8000;

/** One download in the queue; keyed by "modId:fileId". */
type DownloadRow = {
  key: string;
  modId: number;
  fileId: number;
  title: string;
  picture?: string;
  phase: NexusDownloadProgress["phase"];
  received: number;
  total: number;
  error?: string;
  installedCount?: number;
};

// Shows one row per nxm download with its progress, and stores thumbnails when mods install.
export function NxmBrowsePanel() {
  const [rows, setRows] = useState<DownloadRow[]>([]);
  const services = ModServices.instance;
  const account = useStoreValue(services.account);
  const [signingIn, setSigningIn] = useState(false);

  // Opens the Nexus window on its sign-in page; the button flips to Open Nexus Mods once signed in.
  const signIn = async () => {
    setSigningIn(true);
    await services.signIn();
    setSigningIn(false);
  };

  // Signs in to Nexus in this app, then downloads the refused file again.
  const signInAndRetry = async (row: DownloadRow) => {
    const signed = await services.signIn();
    if (signed.isErr || !signed.value) return;
    void services.nexus.download(row.modId, row.fileId);
  };

  useEffect(() => {
    if (!isTauri()) return;
    const nexus = ModServices.instance.nexus;
    let disposed = false;
    let off: (() => void) | undefined;
    const timers: number[] = [];
    // Nexus details per download, fetched once and shared by the start and finish steps.
    const details = new Map<string, Promise<NexusModDetail | null>>();

    const loadDetail = (key: string, modId: number): Promise<NexusModDetail | null> => {
      let pending = details.get(key);
      if (!pending) {
        pending = nexus.mod(modId).then((result) => (result.isOk ? result.value : null));
        details.set(key, pending);
      }
      return pending;
    };

    const upsert = (key: string, ids: { modId: number; fileId: number }, patch: Partial<DownloadRow>) =>
      setRows((prev) => {
        const current: DownloadRow = prev.find((row) => row.key === key) ?? {
          key,
          ...ids,
          title: "Nexus mod",
          phase: "resolving",
          received: 0,
          total: 0,
        };
        const next = { ...current, ...patch };
        return prev.some((row) => row.key === key) ? prev.map((row) => (row.key === key ? next : row)) : [...prev, next];
      });

    const removeLater = (key: string, ms: number) => {
      timers.push(window.setTimeout(() => setRows((prev) => prev.filter((row) => row.key !== key)), ms));
    };

    void listen<NexusDownloadProgress>("nexus-download-progress", (event) => {
      const progress = event.payload;
      const key = `${progress.modId}:${progress.fileId}`;
      const ids = { modId: progress.modId, fileId: progress.fileId };
      if (!details.has(key)) {
        void loadDetail(key, progress.modId).then((detail) => {
          if (detail) {
            upsert(key, ids, { title: detail.name, picture: isNexusImage(detail.pictureUrl) ? detail.pictureUrl : undefined });
          }
        });
      }

      if (progress.phase === "done") {
        const installed = progress.installed ?? [];
        // ModServices relists the library; this adds the Nexus thumbnail once the mod's details load.
        void loadDetail(key, progress.modId).then((detail) => {
          const picture = detail && isNexusImage(detail.pictureUrl) ? detail.pictureUrl : undefined;
          if (picture && installed.length) {
            ModLibraryMetaStore.instance.record(installed.map((mod) => ({ name: mod.name, version: mod.version, pictureUrl: picture })));
          }
        });
        upsert(key, ids, {
          phase: "done",
          received: progress.receivedBytes,
          total: progress.totalBytes,
          installedCount: installed.length,
        });
        removeLater(key, DONE_LINGER_MS);
      } else if (progress.phase === "failed") {
        const error = progress.error ?? "Download failed.";
        upsert(key, ids, { phase: "failed", error });
        // A sign-in refusal stays until the player signs in and retries.
        if (!isLoginRequiredError(error)) removeLater(key, FAILED_LINGER_MS);
      } else {
        upsert(key, ids, { phase: progress.phase, received: progress.receivedBytes, total: progress.totalBytes });
      }
    }).then((unlisten) => {
      if (disposed) unlisten();
      else off = unlisten;
    });

    return () => {
      disposed = true;
      off?.();
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  return (
    <div className="nxm-panel">
      <h2 className="nxm-title">Get mods from Nexus</h2>
      <p className="nxm-body">
        Browse Nexus in the app's Nexus window. <b>Mod Manager Download</b> and <b>Manual Download</b> there install
        here automatically.
      </p>
      {/* Signed out: only Sign in. Signed in: only Open Nexus Mods. */}
      <button
        type="button"
        className="nxm-open"
        disabled={signingIn}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          if (account) void services.openNexus();
          else void signIn();
        }}
      >
        {account ? "Open Nexus Mods" : signingIn ? "Signing in" : "Sign in to Nexus"}
      </button>
      {rows.length > 0 ? (
        <ul className="nxm-queue">
          {rows.map((row) => (
            <DownloadRowView key={row.key} row={row} onSignIn={() => void signInAndRetry(row)} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// One queue row: thumbnail, title, progress bar, and status; a sign-in refusal offers Sign in.
function DownloadRowView({ row, onSignIn }: { row: DownloadRow; onSignIn: () => void }) {
  const needsSignIn = row.phase === "failed" && isLoginRequiredError(row.error ?? "");
  const percent = downloadPercent(row.received, row.total);
  const showBar = row.phase === "downloading" && row.total > 0;
  const barWidth = row.phase === "extracting" || row.phase === "done" ? 100 : (percent ?? 0);
  const label = labelFor(row, percent);
  const tone = row.phase === "failed" ? "bad" : row.phase === "done" ? "ok" : "info";
  return (
    <li className={`nxm-row is-${row.phase}`}>
      <div className="nxm-thumb">{row.picture ? <img src={row.picture} alt="" /> : null}</div>
      <div className="nxm-row-main">
        <span className="nxm-row-title">{row.title}</span>
        {showBar || row.phase === "extracting" || row.phase === "done" ? (
          <div className="nxm-bar">
            <div className="nxm-bar-fill" style={{ width: `${barWidth}%` }} />
          </div>
        ) : null}
        <div className="nxm-row-status">
          <span className={`nxm-pill is-${tone}`}>{needsSignIn ? "Sign in to download" : label}</span>
          {needsSignIn ? (
            <button
              type="button"
              className="nxm-open nxm-row-act"
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                onSignIn();
              }}
            >
              Sign in
            </button>
          ) : null}
          {showBar ? (
            <span className="nxm-size">
              {megabytesLabel(row.received)} / {megabytesLabel(row.total)}
            </span>
          ) : null}
        </div>
      </div>
    </li>
  );
}

// Status text for a row's phase.
function labelFor(row: DownloadRow, percent: number | null): string {
  switch (row.phase) {
    case "resolving":
      return "Starting…";
    case "downloading":
      return percent === null ? "Downloading…" : `Downloading ${percent}%`;
    case "extracting":
      return "Installing…";
    case "done":
      return `Installed ${row.installedCount ?? 0} mod${row.installedCount === 1 ? "" : "s"}`;
    case "failed":
      return row.error ?? "Download failed.";
  }
}
