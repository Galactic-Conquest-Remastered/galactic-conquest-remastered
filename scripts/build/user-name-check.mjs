// Finds the Windows user name inside files that ship, so a build never leaks it through compiled-in paths.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, join } from "node:path";

/** The names to look for: the account name and the home folder's name, lower-cased, at least three letters. */
export function userNames() {
  const names = new Set([userInfo().username, basename(homedir())].map((name) => name.toLowerCase()));
  return [...names].filter((name) => name.length >= 3);
}

/** Every file under `paths` (files or folders) that holds a user name as ASCII or UTF-16 text, case-insensitive. */
export function filesWithUserName(paths) {
  const names = userNames();
  return paths.flatMap(listFiles).filter((file) => containsAny(readFileSync(file), names));
}

/** Fails with the offending files when any of `paths` holds the user name. */
export function assertNoUserName(paths, what) {
  const found = filesWithUserName(paths);
  if (found.length > 0) {
    throw new Error(`${what} contains the Windows user name, so it must not ship:\n- ${found.join("\n- ")}`);
  }
  console.log(`No user name in ${what}.`);
}

// Files under a path; a missing path has none.
function listFiles(path) {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => listFiles(join(path, name)));
}

// Whether the bytes hold any name, read as Latin-1 and as UTF-16LE.
function containsAny(bytes, names) {
  const latin1 = bytes.toString("latin1").toLowerCase();
  const utf16 = bytes.toString("utf16le").toLowerCase();
  return names.some((name) => latin1.includes(name) || utf16.includes(name));
}
