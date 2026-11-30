// Port to Nexus Mods: real Tauri IPC or a scriptable fake.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Result } from "true-myth";
import type {
  NexusAccount,
  NexusCategory,
  NexusDownloadProgress,
  NexusModDetail,
  NexusSearchPage,
  NexusSearchQuery,
} from "../types.js";
import { toError } from "./ModLibraryPort.js";

export type NexusResolved = { modId: number; fileId: number };

export type NexusProgressListener = (progress: NexusDownloadProgress) => void;

/** Browse and sign in to Nexus Mods; downloads happen in the Nexus window (Manual Download). */
export abstract class NexusPort {
  /** Signed-in account, or null. */
  abstract status(): Promise<Result<NexusAccount | null, Error>>;

  /** Saves a pasted API key and returns the account it belongs to. */
  abstract setApiKey(key: string): Promise<Result<NexusAccount | null, Error>>;

  /** Opens the login window and resolves with the account; `closeAfter` closes the window once signed in. */
  abstract signIn(closeAfter?: boolean): Promise<Result<NexusAccount | null, Error>>;

  /** Forgets the stored key. */
  abstract signOut(): Promise<Result<void, Error>>;

  /** Shows the in-app Nexus window, at `url` when it is a Nexus page. */
  abstract openBrowser(url?: string): Promise<Result<void, Error>>;

  /** Opens the Nexus window on one file's row of its mod's Files tab; the window closes once that file's download starts. */
  abstract openFileForDownload(modId: number, fileId: number): Promise<Result<void, Error>>;

  /** Moves the Nexus window's page back or forward. */
  abstract browserHistory(forward: boolean): Promise<Result<void, Error>>;

  /** Subscribes to sign-in changes made in the Nexus window; returns the unsubscribe. */
  abstract onAccountChanged(listener: () => void): () => void;

  /** True while the app is asking Nexus whether its session is signed in. */
  abstract sessionChecking(): Promise<boolean>;

  /** Subscribes to sign-in checks starting (true) and ending (false); returns the unsubscribe. */
  abstract onSessionCheck(listener: (checking: boolean) => void): () => void;

  /** Browse categories. */
  abstract categories(): Promise<Result<NexusCategory[], Error>>;

  /** One page of mod search results. */
  abstract search(query: NexusSearchQuery): Promise<Result<NexusSearchPage, Error>>;

  /** Full detail with the file list. */
  abstract mod(modId: number): Promise<Result<NexusModDetail, Error>>;

  /** Maps a Nexus page link and version to a downloadable file, or null. */
  abstract resolveLink(link: string, version: string): Promise<Result<NexusResolved | null, Error>>;

  /** Subscribes to download progress; returns the unsubscribe. */
  abstract onProgress(listener: NexusProgressListener): () => void;
}

/** Tauri nexus_* commands and the nexus-download-progress event. */
export class TauriNexus extends NexusPort {
  private static _instance: TauriNexus | undefined;

  private constructor() {
    super();
  }

  /** Shared desktop Nexus client. */
  static get instance(): TauriNexus {
    TauriNexus._instance ??= new TauriNexus();
    return TauriNexus._instance;
  }

  /** nexus_status. */
  status(): Promise<Result<NexusAccount | null, Error>> {
    return call<NexusAccount | null>("nexus_status", {}, "Could not read the Nexus account");
  }

  /** nexus_set_api_key, then nexus_status for the account. */
  async setApiKey(key: string): Promise<Result<NexusAccount | null, Error>> {
    const saved = await call<unknown>("nexus_set_api_key", { key }, "Nexus rejected that API key");
    if (saved.isErr) return Result.err(saved.error);
    return this.status();
  }

  /** nexus_sign_in. */
  signIn(closeAfter = false): Promise<Result<NexusAccount | null, Error>> {
    return call<NexusAccount | null>("nexus_sign_in", { closeAfter }, "Nexus sign-in failed");
  }

  /** nexus_sign_out. */
  async signOut(): Promise<Result<void, Error>> {
    const done = await call<unknown>("nexus_sign_out", {}, "Nexus sign-out failed");
    return done.map(() => undefined);
  }

  /** nexus_browser_open. */
  async openBrowser(url?: string): Promise<Result<void, Error>> {
    const opened = await call<unknown>("nexus_browser_open", url ? { url } : {}, "Could not open Nexus Mods");
    return opened.map(() => undefined);
  }

  /** nexus_browser_open on the file's Files-tab row, closing on that file's download. */
  async openFileForDownload(modId: number, fileId: number): Promise<Result<void, Error>> {
    const url = nexusFileTab(modId, fileId);
    const opened = await call<unknown>("nexus_browser_open", { url, closeOnDownload: true }, "Could not open Nexus Mods");
    return opened.map(() => undefined);
  }

  /** nexus_browser_history. */
  async browserHistory(forward: boolean): Promise<Result<void, Error>> {
    const moved = await call<unknown>("nexus_browser_history", { forward }, "Could not move the Nexus page");
    return moved.map(() => undefined);
  }

  /** Listens for nexus-account-changed. */
  onAccountChanged(listener: () => void): () => void {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listen("nexus-account-changed", () => listener()).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }

  /** nexus_session_checking; false when the shell cannot answer. */
  async sessionChecking(): Promise<boolean> {
    const checking = await call<boolean>("nexus_session_checking", {}, "Could not read the Nexus sign-in check");
    return checking.isOk && checking.value;
  }

  /** Listens for nexus-session-checking. */
  onSessionCheck(listener: (checking: boolean) => void): () => void {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listen<boolean>("nexus-session-checking", (event) => listener(event.payload)).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }

  /** nexus_categories. */
  categories(): Promise<Result<NexusCategory[], Error>> {
    return call<NexusCategory[]>("nexus_categories", {}, "Could not load the Nexus categories");
  }

  /** nexus_search. */
  search(query: NexusSearchQuery): Promise<Result<NexusSearchPage, Error>> {
    return call<NexusSearchPage>("nexus_search", { query }, "Nexus search failed");
  }

  /** nexus_mod. */
  mod(modId: number): Promise<Result<NexusModDetail, Error>> {
    return call<NexusModDetail>("nexus_mod", { modId }, "Could not load that mod");
  }

  /** nexus_resolve_link. */
  resolveLink(link: string, version: string): Promise<Result<NexusResolved | null, Error>> {
    return call<NexusResolved | null>(
      "nexus_resolve_link",
      { link, version },
      "Could not resolve the Nexus link",
    );
  }

  /** Listens for nexus-download-progress; the event listener attaches asynchronously. */
  onProgress(listener: NexusProgressListener): () => void {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void listen<NexusDownloadProgress>("nexus-download-progress", (event) => {
      listener(event.payload);
    }).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }
}

/** The Files tab of a Battlefront II mod with one file's row picked, where its download buttons are. */
export function nexusFileTab(modId: number, fileId: number): string {
  return `https://www.nexusmods.com/starwarsbattlefront22017/mods/${modId}?tab=files&file_id=${fileId}`;
}

/** Invokes one command and wraps the outcome in a Result. */
async function call<T>(
  command: string,
  args: Record<string, unknown>,
  fallback: string,
): Promise<Result<T, Error>> {
  try {
    return Result.ok(await invoke<T>(command, args));
  } catch (error) {
    return Result.err(toError(error, fallback));
  }
}

/** Scriptable Nexus for ?mock=1 and tests. */
export class FakeNexus extends NexusPort {
  account: NexusAccount | null = null;
  categoryList: NexusCategory[] = [];
  page: NexusSearchPage = { total: 0, mods: [] };
  details = new Map<number, NexusModDetail>();
  resolutions = new Map<string, NexusResolved | null>();
  readonly resolveCalls: { link: string; version: string }[] = [];
  readonly searches: NexusSearchQuery[] = [];
  readonly browserOpens: (string | undefined)[] = [];
  readonly fileOpens: NexusResolved[] = [];
  private readonly listeners = new Set<NexusProgressListener>();
  private readonly accountListeners = new Set<() => void>();

  /** Fake account lookup. */
  async status(): Promise<Result<NexusAccount | null, Error>> {
    return Result.ok(this.account);
  }

  /** Signs in as the key's account. */
  async setApiKey(key: string): Promise<Result<NexusAccount | null, Error>> {
    if (!key) return Result.err(new Error("Empty API key"));
    this.account = { name: "API user", isPremium: false };
    return Result.ok(this.account);
  }

  /** Signs in as a fixed account. */
  async signIn(): Promise<Result<NexusAccount | null, Error>> {
    this.account = { name: "GC_Player", isPremium: true };
    return Result.ok(this.account);
  }

  /** Clears the fake account. */
  async signOut(): Promise<Result<void, Error>> {
    this.account = null;
    return Result.ok(undefined);
  }

  /** Records where the Nexus window was asked to open. */
  async openBrowser(url?: string): Promise<Result<void, Error>> {
    this.browserOpens.push(url);
    return Result.ok(undefined);
  }

  /** Records the file the Nexus window was asked to open for download. */
  async openFileForDownload(modId: number, fileId: number): Promise<Result<void, Error>> {
    this.fileOpens.push({ modId, fileId });
    return Result.ok(undefined);
  }

  /** No page history in the fake. */
  async browserHistory(_forward: boolean): Promise<Result<void, Error>> {
    return Result.ok(undefined);
  }

  /** Registers a sign-in change listener. */
  onAccountChanged(listener: () => void): () => void {
    this.accountListeners.add(listener);
    return () => this.accountListeners.delete(listener);
  }

  /** Test hook: reports a sign-in change made in the Nexus window. */
  emitAccountChanged(): void {
    for (const listener of this.accountListeners) listener();
  }

  /** No sign-in check runs in the fake. */
  async sessionChecking(): Promise<boolean> {
    return false;
  }

  /** The fake never checks, so the listener is never called. */
  onSessionCheck(_listener: (checking: boolean) => void): () => void {
    return () => {};
  }

  /** Returns the scripted categories. */
  async categories(): Promise<Result<NexusCategory[], Error>> {
    return Result.ok(this.categoryList);
  }

  /** Records the query and returns the scripted page. */
  async search(query: NexusSearchQuery): Promise<Result<NexusSearchPage, Error>> {
    this.searches.push(query);
    return Result.ok(this.page);
  }

  /** Returns a scripted detail. */
  async mod(modId: number): Promise<Result<NexusModDetail, Error>> {
    const detail = this.details.get(modId);
    return detail ? Result.ok(detail) : Result.err(new Error(`No mod ${modId}`));
  }

  /** Records the call and returns the scripted resolution (null when unknown). */
  async resolveLink(link: string, version: string): Promise<Result<NexusResolved | null, Error>> {
    this.resolveCalls.push({ link, version });
    return Result.ok(this.resolutions.get(`${link}@${version}`) ?? null);
  }

  /** Registers a progress listener. */
  onProgress(listener: NexusProgressListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Test hook: delivers a progress event to every listener. */
  emitProgress(progress: NexusDownloadProgress): void {
    for (const listener of this.listeners) listener(progress);
  }
}
