// Seat credentials kept out of localStorage: in memory for this run, and in Windows DPAPI through the desktop shell.
import { invoke, isTauri } from "@tauri-apps/api/core";

/** Remembers each seat's credentials without ever writing them to localStorage. */
export class SeatVault {
  private static _instance: SeatVault | undefined;
  private readonly memory = new Map<string, string>();

  private constructor() {}

  /** Shared vault. */
  static get instance(): SeatVault {
    SeatVault._instance ??= new SeatVault();
    return SeatVault._instance;
  }

  /** The storage key of one seat. */
  static key(matchID: string, playerID: string): string {
    return `seat:${matchID}:${playerID}`;
  }

  /** Keeps a seat's credentials for this run and, in the desktop app, protected on disk for the next one. */
  remember(matchID: string, playerID: string, credentials: string): void {
    if (!credentials) return;
    const key = SeatVault.key(matchID, playerID);
    this.memory.set(key, credentials);
    if (isTauri()) {
      void invoke("seat_credentials_store", { matchId: matchID, playerId: playerID, credentials }).catch(() => undefined);
    }
  }

  /** The seat's credentials: this run's copy, else the protected copy from an earlier run. */
  async credentials(matchID: string, playerID: string): Promise<string | undefined> {
    const key = SeatVault.key(matchID, playerID);
    const known = this.memory.get(key);
    if (known) return known;
    if (!isTauri()) return undefined;
    const stored = await invoke<string | null>("seat_credentials_load", { matchId: matchID, playerId: playerID }).catch(() => null);
    if (stored) this.memory.set(key, stored);
    return stored ?? undefined;
  }

  /** This run's copy only, for code that cannot wait. */
  peek(matchID: string, playerID: string): string | undefined {
    return this.memory.get(SeatVault.key(matchID, playerID));
  }
}
