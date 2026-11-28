// Banner mapping for coded Nexus errors and the picture URL guard.
import { describe, expect, it } from "vitest";
import { bannerFor, isSafePicture } from "./nexusBanner.js";

describe("bannerFor", () => {
  it("turns a login-required error into a sign-in prompt", () => {
    expect(bannerFor("NEXUS_LOGIN_REQUIRED: Nexus did not give a link")).toEqual({
      kind: "login",
      message: "Sign in to enable downloads",
    });
  });

  it("keeps other errors, including unknown-command ones, as plain banners", () => {
    expect(bannerFor("Command nexus_search not found")).toEqual({
      kind: "error",
      message: "Command nexus_search not found",
    });
    expect(bannerFor("  ").kind).toBe("error");
  });
});

describe("isSafePicture", () => {
  it("allows only https image URLs", () => {
    expect(isSafePicture("https://staticdelivery.nexusmods.com/a.jpg")).toBe(true);
    expect(isSafePicture("http://x/a.jpg")).toBe(false);
    expect(isSafePicture("javascript:alert(1)")).toBe(false);
    expect(isSafePicture("data:image/png;base64,AAAA")).toBe(false);
    expect(isSafePicture(undefined)).toBe(false);
  });
});
