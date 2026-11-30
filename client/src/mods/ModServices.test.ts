// ModServices: sign-in (check flag, signed-in store) and relisting the library after downloads.
import { Result } from "true-myth";
import { describe, expect, it } from "vitest";
import { ModServices } from "./ModServices.js";
import { FakeModLibrary } from "./ports/ModLibraryPort.js";
import { FakeNexus } from "./ports/NexusPort.js";

describe("ModServices sign-in", () => {
  it("marks the account checked even when signed out", async () => {
    const services = ModServices.withPorts(new FakeModLibrary([]), new FakeNexus());
    expect(services.accountChecked.get()).toBe(false);
    await services.loadAccount();
    expect(services.accountChecked.get()).toBe(true);
    expect(services.signedIn.get()).toBe(false);
  });

  it("follows a sign-in made in the Nexus window", async () => {
    const nexus = new FakeNexus();
    const services = ModServices.withPorts(new FakeModLibrary([]), nexus);
    nexus.signedIn = true;
    nexus.emitAccountChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(services.signedIn.get()).toBe(true);
    nexus.signedIn = false;
    nexus.emitAccountChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(services.signedIn.get()).toBe(false);
  });

  it("opens the Nexus window", async () => {
    const nexus = new FakeNexus();
    await ModServices.withPorts(new FakeModLibrary([]), nexus).openNexus();
    expect(nexus.browserOpens).toEqual([undefined]);
  });

  it("marks the session signed in after signing in", async () => {
    const services = ModServices.withPorts(new FakeModLibrary([]), new FakeNexus());
    const result = await services.signIn();
    expect(result.isOk).toBe(true);
    expect(services.signedIn.get()).toBe(true);
  });

  it("shows a failed sign-in and stays signed out", async () => {
    const nexus = new FakeNexus();
    nexus.signIn = async () => Result.err(new Error("The Nexus window was closed before you signed in."));
    const services = ModServices.withPorts(new FakeModLibrary([]), nexus);
    const result = await services.signIn();
    expect(result.isErr).toBe(true);
    expect(services.notice.get()).toBe("The Nexus window was closed before you signed in.");
    expect(services.signedIn.get()).toBe(false);
  });
});

describe("ModServices downloads", () => {
  it("relists the library when a Nexus download finishes, whatever screen is open", async () => {
    const pack = { name: "Pack", version: "1", category: "Gameplay", scope: "server" as const, fileSize: 1, path: "C:/fake/mods/Pack.fbcollection" };
    const library = new FakeModLibrary([]);
    const nexus = new FakeNexus();
    const services = ModServices.withPorts(library, nexus);
    library.install(pack);
    nexus.emitProgress({ modId: 7, fileId: 70, receivedBytes: 1, totalBytes: 1, phase: "done", installed: [pack] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(services.installed.get()).toEqual([pack]);
  });
});
