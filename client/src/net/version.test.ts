// The release and protocol numbers agree across the client, the shell, and the server.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_RELEASE, PROTOCOL_VERSION, outdatedEnd, outdatedFromError, OUTDATED } from "./version.js";

/** A repository file's text. */
const read = (path: string) => readFileSync(resolve(process.cwd(), "..", path), "utf8");

describe("version", () => {
  it("speaks the server's protocol", () => {
    expect(read("server/gc-protocol/src/lib.rs")).toContain(`pub const PROTOCOL_VERSION: u32 = ${PROTOCOL_VERSION};`);
  });

  it("has one release number everywhere", () => {
    expect(JSON.parse(read("client/src-tauri/tauri.conf.json")).version).toBe(APP_RELEASE);
    for (const manifest of ["Cargo.toml", "client/src-tauri/Cargo.toml"]) {
      expect(read(manifest), manifest).toMatch(new RegExp(`^version = "${APP_RELEASE.replace(/\./g, "\\.")}"`, "m"));
    }
  });

  it("names the end that is behind", () => {
    expect(outdatedEnd(PROTOCOL_VERSION + 1)).toBe("client");
    expect(outdatedEnd(PROTOCOL_VERSION - 1)).toBe("host");
    expect(outdatedFromError(OUTDATED.host.detail)).toBe("host");
    expect(outdatedFromError("Invalid join password")).toBeNull();
  });
});
