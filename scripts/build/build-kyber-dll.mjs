// Builds our Kyber.dll with Bazel outside the user folder, then fails if the DLL still holds the Windows user name.
//   node scripts/build/build-kyber-dll.mjs        (KYBER_BAZEL_ROOT overrides the Bazel output root, default C:/bz)
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertNoUserName } from "./user-name-check.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODULE = join(ROOT, "third_party", "Kyber", "Module");

/** Where the finished DLL lands. */
export const KYBER_DLL = join(MODULE, "bazel-bin", "Kyber.dll");

/** Builds Kyber.dll in release mode and checks it for the user name. */
export function buildKyberDll() {
  // Bazel compiles files from its output root, and their paths end up in the DLL, so it must not sit in the user folder.
  const outputRoot = resolve(process.env.KYBER_BAZEL_ROOT || "C:/bz");
  if (outputRoot.toLowerCase().startsWith(homedir().toLowerCase())) {
    throw new Error(`KYBER_BAZEL_ROOT (${outputRoot}) is inside the user folder; pick a folder outside it, such as C:/bz.`);
  }
  console.log(`\n=== Build Kyber.dll (Bazel, output root ${outputRoot}) ===`);
  const res = spawnSync("bazel", [`--output_user_root=${outputRoot}`, "build", "--config=release", "Kyber"], {
    cwd: MODULE,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.status !== 0) throw new Error(`Kyber.dll build failed with exit code ${res.status ?? 1}`);
  assertNoUserName([KYBER_DLL], "Kyber.dll");
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) buildKyberDll();
