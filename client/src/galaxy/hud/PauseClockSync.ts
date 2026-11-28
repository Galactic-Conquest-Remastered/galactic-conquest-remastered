// Keeps the server's planning clock paused while a singleplayer pause menu is open.

/** Sends the host clock commands. */
export type ClockCommands = {
  pause: () => void;
  resume: () => void;
};

/** Tracks what was last sent so the clock is paused once per clock and resumed once when the menu closes. */
export class PauseClockSync {
  private paused = false;
  private clockKey: string | null = null;

  constructor(private readonly send: ClockCommands) {}

  /**
   * Pauses while `wantPaused`, again whenever a new clock starts under the open menu (`clockKey` changes,
   * since the server only pauses a running planning clock), and resumes once when it ends.
   */
  update(wantPaused: boolean, clockKey: string): void {
    if (wantPaused) {
      if (this.paused && clockKey === this.clockKey) return;
      this.paused = true;
      this.clockKey = clockKey;
      this.send.pause();
      return;
    }
    if (!this.paused) return;
    this.paused = false;
    this.clockKey = null;
    this.send.resume();
  }
}
