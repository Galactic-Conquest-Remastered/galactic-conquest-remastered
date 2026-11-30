// Resets future file times under a folder: cargo treats a watched file newer than the last build as changed forever.
import { readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";

// Sets every file or folder under `dir` whose modified time is ahead of the clock to now; returns the paths it fixed.
export function clampFutureMtimes(dir) {
  const now = new Date();
  const fixed = [];
  const visit = (path) => {
    const stat = statSync(path);
    if (stat.isDirectory()) for (const entry of readdirSync(path)) visit(join(path, entry));
    if (stat.mtimeMs > now.getTime()) {
      utimesSync(path, stat.atime, now);
      fixed.push(path);
    }
  };
  visit(dir);
  return fixed;
}
