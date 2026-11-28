// Server clock estimate: local time plus the skew measured from pongs and snapshots.

/** Converts deadlines to live countdown seconds for election and turn UI. */
export class ServerClock {
  private static _instance: ServerClock | undefined;
  private skewMs = 0;

  private constructor() {}

  /** Shared clock for galaxy HUD countdowns. */
  static get instance(): ServerClock {
    ServerClock._instance ??= new ServerClock();
    return ServerClock._instance;
  }

  /** Aligns local time when the server publishes an authoritative `now`. */
  noteServerNow(serverNowMs: number): void {
    this.skewMs = serverNowMs - Date.now();
  }

  /** Current epoch ms with any recorded skew applied. */
  nowMs(): number {
    return Date.now() + this.skewMs;
  }

  /** Whole seconds until a deadline, clamped at zero. */
  secondsUntil(deadlineMs: number): number {
    if (deadlineMs <= 0) return 0;
    return Math.max(0, Math.ceil((deadlineMs - this.nowMs()) / 1000));
  }
}
