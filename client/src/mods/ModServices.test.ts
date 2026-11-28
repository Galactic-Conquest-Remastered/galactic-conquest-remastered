// ModServices: sign-in (account check flag, account store) and relisting the library after downloads.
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
    expect(services.account.get()).toBeNull();
  });

  it("follows a sign-in made in the Nexus window", async () => {
    const nexus = new FakeNexus();
    const services = ModServices.withPorts(new FakeModLibrary([]), nexus);
    nexus.account = { name: null, isPremium: false };
    nexus.emitAccountChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(services.account.get()).toEqual({ name: null, isPremium: false });
    nexus.account = null;
    nexus.emitAccountChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(services.account.get()).toBeNull();
  });

  it("opens the Nexus window", async () => {
    const nexus = new FakeNexus();
    await ModServices.withPorts(new FakeModLibrary([]), nexus).openNexus();
    expect(nexus.browserOpens).toEqual([undefined]);
  });

  it("saves the account after signing in", async () => {
    const services = ModServices.withPorts(new FakeModLibrary([]), new FakeNexus());
    const result = await services.signIn();
    expect(result.isOk).toBe(true);
    expect(services.account.get()).not.toBeNull();
  });

  it("shows a rejected key and keeps the account", async () => {
    const nexus = new FakeNexus();
    nexus.setApiKey = async () => Result.err(new Error("INVALID_KEY"));
    const services = ModServices.withPorts(new FakeModLibrary([]), nexus);
    const result = await services.setApiKey("bad");
    expect(result.isErr).toBe(true);
    expect(services.notice.get()).toBe("INVALID_KEY");
    expect(services.account.get()).toBeNull();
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
