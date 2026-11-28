// Compiler flags that keep build-machine paths (and so the user name) out of shipped Rust programs.
// build.mjs imports them; build-kyber-cli.ps1 runs this file and reads what it prints.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The value for CARGO_ENCODED_RUSTFLAGS: flags separated by 0x1f, so paths with spaces survive. */
export function portableRustflags() {
  const home = homedir();
  // rustc applies the last matching prefix, so the home folder comes before the folders inside it.
  const remaps = [
    [home, "home"],
    [process.env.CARGO_HOME || join(home, ".cargo"), "cargo"],
    [process.env.RUSTUP_HOME || join(home, ".rustup"), "rustup"],
    [ROOT, "gc"],
  ].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  // The program records its debug-symbol file by name only, not by full path.
  const pdb = process.platform === "win32" ? ["-Clink-arg=/PDBALTPATH:%_PDB%"] : [];
  return [...remaps, ...pdb].join("\x1f");
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) process.stdout.write(portableRustflags());
