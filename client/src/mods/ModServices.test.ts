// ModServices: importing picked files relists the library and the lobby's sync states.
import { describe, expect, it } from "vitest";
import { ModServices } from "./ModServices.js";
import { FakeModLibrary } from "./ports/ModLibraryPort.js";

describe("ModServices imports", () => {
  it("does nothing when the player cancels the picker", async () => {
    const library = new FakeModLibrary([]);
    const services = ModServices.withPorts(library);
    expect(await services.pickAndImport()).toBeNull();
    expect(library.mods).toEqual([]);
  });

  it("imports every picked file, relists the library, and turns the lobby row synced", async () => {
    const library = new FakeModLibrary([]);
    library.pickedImport = ["C:/Downloads/Mod1", "C:/Downloads/Other"];
    const services = ModServices.withPorts(library);
    await services.coordinator.setServerMods([{ name: "Mod1", version: "1.0" }]);
    const outcomes = await services.pickAndImport();
    expect(outcomes?.map((outcome) => outcome.file)).toEqual(["Mod1", "Other"]);
    expect(services.installed.get()?.map((mod) => mod.name)).toEqual(["Mod1", "Other"]);
    expect(services.coordinator.getStates().map((state) => state.status)).toEqual(["synced"]);
    expect(services.importing.get()).toBeNull();
  });

  it("keeps a failed file's error and goes on with the rest", async () => {
    const library = new FakeModLibrary([]);
    library.pickedImport = ["   ", "C:/Downloads/Mod1"];
    const outcomes = await ModServices.withPorts(library).pickAndImport();
    expect(outcomes?.[0]?.error).toBeTruthy();
    expect(outcomes?.[1]?.mods?.map((mod) => mod.name)).toEqual(["Mod1"]);
  });
});
