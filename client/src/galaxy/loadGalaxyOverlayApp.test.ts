import { describe, expect, it, vi } from "vitest";
import {
  GalaxyOverlayLoader,
  isTransientModuleFetchError,
  type GalaxyOverlayComponent,
} from "./loadGalaxyOverlayApp.js";

const DummyOverlay: GalaxyOverlayComponent = () => null;

describe("GalaxyOverlayLoader", () => {
  it("recognizes transient dynamic import fetch errors", () => {
    expect(
      isTransientModuleFetchError(
        new TypeError(
          "Failed to fetch dynamically imported module: http://localhost:1420/src/galaxy/GalaxyOverlayApp.tsx",
        ),
      ),
    ).toBe(true);
    expect(isTransientModuleFetchError(new Error("504 (Outdated Optimize Dep)"))).toBe(true);
    expect(isTransientModuleFetchError(new ReferenceError("x is not defined"))).toBe(false);
  });

  it("retries transient fetch errors and resolves once the module succeeds", async () => {
    let calls = 0;
    const sleep = vi.fn(async () => {});
    const loader = new GalaxyOverlayLoader(
      async () => {
        calls++;
        if (calls < 3) {
          throw new TypeError(
            "Failed to fetch dynamically imported module: http://localhost:1420/src/galaxy/GalaxyOverlayApp.tsx",
          );
        }
        return { GalaxyOverlayApp: DummyOverlay };
      },
      [10, 20, 30],
      sleep,
    );

    const loaded = await loader.load();
    expect(loaded).toBe(DummyOverlay);
    expect(calls).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(loader.cached).toBe(DummyOverlay);
  });

  it("does not cache permanent rejections so subsequent load() calls can recover", async () => {
    let calls = 0;
    const loader = new GalaxyOverlayLoader(
      async () => {
        calls++;
        if (calls <= 2) {
          throw new TypeError(
            "Failed to fetch dynamically imported module: http://localhost:1420/src/galaxy/GalaxyOverlayApp.tsx",
          );
        }
        return { GalaxyOverlayApp: DummyOverlay };
      },
      [0],
      async () => {},
    );

    await expect(loader.load()).rejects.toThrow("Failed to fetch dynamically imported module");
    expect(loader.cached).toBeNull();

    const recovered = await loader.load();
    expect(recovered).toBe(DummyOverlay);
    expect(calls).toBe(3);
  });

  it("does not retry non-fetch errors", async () => {
    let calls = 0;
    const sleep = vi.fn(async () => {});
    const loader = new GalaxyOverlayLoader(
      async () => {
        calls++;
        throw new Error("boom inside module");
      },
      [10, 20],
      sleep,
    );

    await expect(loader.load()).rejects.toThrow("boom inside module");
    expect(calls).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("shares an in-flight load across concurrent callers", async () => {
    let calls = 0;
    const loader = new GalaxyOverlayLoader(
      async () => {
        calls++;
        return { GalaxyOverlayApp: DummyOverlay };
      },
      [10],
      async () => {},
    );

    const [a, b] = await Promise.all([loader.load(), loader.load()]);
    expect(a).toBe(DummyOverlay);
    expect(b).toBe(DummyOverlay);
    expect(calls).toBe(1);
  });
});
