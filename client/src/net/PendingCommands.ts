// Commands in flight: request ids, their Tasks, and the ack/rejected/timeout that settles each.
import { Task } from "true-myth/task";
import type { Reject } from "./wire/reject.js";

/** Why a command did not apply: the server refused it, or it never got an answer. */
export type CommandError =
  | { kind: "rejected"; reason: Reject }
  | { kind: "offline" }
  | { kind: "timeout" };

/** The outcome of one command. */
export type CommandTask = Task<void, CommandError>;

/** Longest wait for an ack before a command counts as lost. */
const ACK_TIMEOUT_MS = 10_000;

type Waiter = { resolve: (value: void) => void; reject: (reason: CommandError) => void; timer: ReturnType<typeof setTimeout> | null };

/** Issues request ids and settles each command's Task exactly once. */
export class PendingCommands {
  private nextId = 1;
  private readonly waiting = new Map<number, Waiter>();

  constructor(private readonly timeoutMs = ACK_TIMEOUT_MS) {}

  /** Reserves an id and returns it with the Task its reply settles; the ack timeout starts once it is `sent`. */
  open(): { id: number; task: CommandTask } {
    const id = this.nextId++;
    const { task, resolve, reject } = Task.withResolvers<void, CommandError>();
    this.waiting.set(id, { resolve, reject, timer: null });
    return { id, task };
  }

  /** Command `id` went on the wire: from now it waits at most the ack timeout. */
  sent(id: number): void {
    const waiter = this.waiting.get(id);
    if (!waiter || waiter.timer) return;
    waiter.timer = setTimeout(() => this.settle(id, { kind: "timeout" }), this.timeoutMs);
  }

  /** The server applied command `id`. */
  ack(id: number): void {
    this.settle(id, null);
  }

  /** The server refused command `id`. */
  reject(id: number, reason: Reject): void {
    this.settle(id, { kind: "rejected", reason });
  }

  /** The socket dropped: every command still waiting is lost. */
  failAll(): void {
    for (const id of [...this.waiting.keys()]) this.settle(id, { kind: "offline" });
  }

  /** Resolves (`null`) or rejects one waiter and forgets it. */
  private settle(id: number, error: CommandError | null): void {
    const waiter = this.waiting.get(id);
    if (!waiter) return;
    this.waiting.delete(id);
    if (waiter.timer) clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve(undefined);
  }
}
