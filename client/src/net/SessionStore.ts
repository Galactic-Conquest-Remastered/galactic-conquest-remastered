// Persists last session metadata in localStorage for resume; the seat credentials live in SeatVault, never here.
import { SeatVault } from "./SeatVault.js";

const STORAGE_KEY = "battlefront.conquest.session";

export type PersistedSession = {
  joinCode?: string;
  serverOrigin: string;
  matchID: string;
  playerID: string;
  credentials: string;
  displayName: string;
  savedAt: number;
};

/** True when a stored value has every field a session row needs (older schemas are dropped). */
function isSessionShape(value: unknown): value is PersistedSession {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.serverOrigin === "string" && typeof row.matchID === "string" && typeof row.playerID === "string";
}

/** Reads and writes resume metadata in localStorage. */
export class SessionStore {
  private static _instance: SessionStore | undefined;
  private memoryFallback: PersistedSession | undefined;

  private constructor() {}

  /** Shared session persistence helper. */
  static get instance(): SessionStore {
    SessionStore._instance ??= new SessionStore();
    return SessionStore._instance;
  }

  /** Saves the join code and seat for reconnect; the credentials go to SeatVault, not to localStorage. */
  save(record: PersistedSession): void {
    this.memoryFallback = record;
    SeatVault.instance.remember(record.matchID, record.playerID, record.credentials);
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...record, credentials: "" }));
    } catch {
      /* use memoryFallback only */
    }
  }

  /** Loads the last saved session, if any; credentials come from this run's vault copy when known. */
  load(): PersistedSession | undefined {
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed: unknown = JSON.parse(raw);
          if (!isSessionShape(parsed)) return undefined;
          const credentials = SeatVault.instance.peek(parsed.matchID, parsed.playerID) ?? parsed.credentials ?? "";
          return { ...parsed, credentials, displayName: parsed.displayName ?? "", savedAt: parsed.savedAt ?? 0 };
        }
      } catch {
        /* fall through */
      }
    }
    return this.memoryFallback;
  }

  /** Clears persisted session metadata. */
  clear(): void {
    this.memoryFallback = undefined;
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
