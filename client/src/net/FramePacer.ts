// Keeps outgoing socket frames under a per-second budget so a burst of commands never trips the server's flood close.

/**
 * Frames sent per one-second window. The server closes a socket that sends more than 40 frames in its
 * own one-second window (`FRAMES_PER_SECOND` in gc-server `http/ws.rs`). Its windows do not line up with
 * ours, so one of them can overlap two of ours; 20 keeps any server window at 40 or fewer.
 */
export const FRAMES_PER_SECOND = 20;

/**
 * Commands sent per one-second window, paced ahead of the frame budget. The server refuses a seat's
 * command with `rate-limited` once it runs out of a token bucket that holds 40 and refills 10 per second
 * (`throttle.rs` in gc-server). Over any span of t seconds, windows of 10 send at most 10 * (t + 2)
 * commands, which the bucket always admits (40 + 10 * t), with 2 s of room for a stalled link.
 */
export const COMMANDS_PER_SECOND = 10;

/** Length of one budget window. */
const WINDOW_MS = 1_000;

/** Sends frames at once while the window has budget, and queues the rest for the next windows. */
export class FramePacer {
  private readonly queue: string[] = [];
  private windowStart = 0;
  private sentInWindow = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly sendNow: (frame: string) => void,
    private readonly perSecond: number = FRAMES_PER_SECOND,
  ) {}

  /** Sends `frame` now, or after the frames queued before it once budget frees up. */
  push(frame: string): void {
    this.queue.push(frame);
    this.flush();
  }

  /** Drops every queued frame and starts a fresh window (the socket closed or reopened). */
  reset(): void {
    this.queue.length = 0;
    this.windowStart = 0;
    this.sentInWindow = 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Number of frames waiting for budget. */
  get waiting(): number {
    return this.queue.length;
  }

  /** Sends what the current window allows and schedules the rest. */
  private flush(): void {
    const now = Date.now();
    if (now - this.windowStart >= WINDOW_MS) {
      this.windowStart = now;
      this.sentInWindow = 0;
    }
    while (this.queue.length > 0 && this.sentInWindow < this.perSecond) {
      this.sentInWindow += 1;
      this.sendNow(this.queue.shift()!);
    }
    if (this.queue.length > 0 && !this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, this.windowStart + WINDOW_MS - now);
    }
  }
}
