// Sends web-page log lines to the shell's app log file; a no-op outside the Tauri app.
import { invoke } from "@tauri-apps/api/core";

/** Log severity the shell understands. */
export type AppLogLevel = "info" | "warn" | "error";

/** Writes one line to the app log; failures (browser preview, no shell) are ignored. */
export function appLog(level: AppLogLevel, area: string, message: string): void {
  invoke("app_log", { level, area, message }).catch(() => undefined);
}

const writtenKeys = new Set<string>();

/** Writes a line the first time its key is seen, so something that repeats does not fill the log. */
export function appLogOnce(level: AppLogLevel, area: string, message: string, key = message): void {
  const id = `${area}:${key}`;
  if (writtenKeys.has(id)) return;
  writtenKeys.add(id);
  appLog(level, area, message);
}

/** Text for a thrown value or rejection reason. */
export function describeError(reason: unknown): string {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}${reason.stack ? ` ${reason.stack}` : ""}`;
  if (typeof reason === "string") return reason;
  try {
    return JSON.stringify(reason);
  } catch {
    return String(reason);
  }
}

/** Logs uncaught page errors and unhandled promise rejections. */
export function installPageErrorLogging(): void {
  window.addEventListener("error", (event) => {
    appLog("error", "page", `${event.message} at ${event.filename}:${event.lineno}:${event.colno}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    appLog("error", "page", `unhandled rejection: ${describeError(event.reason)}`);
  });
}
