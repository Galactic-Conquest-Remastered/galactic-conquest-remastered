// TauriNexus waits for progress listeners to attach before it starts a download.
import { describe, expect, it, vi } from "vitest";

const order: string[] = [];
let releaseListen: () => void = () => {};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => {
    order.push(`invoke:${command}`);
    return [];
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    () =>
      new Promise<() => void>((resolve) => {
        releaseListen = () => {
          order.push("listen-attached");
          resolve(() => {});
        };
      }),
  ),
}));

import { TauriNexus } from "./NexusPort.js";

describe("TauriNexus.download", () => {
  it("does not invoke nexus_download until the listener is attached", async () => {
    const nexus = TauriNexus.instance;
    nexus.onProgress(() => {});
    const pending = nexus.download(1, 2);
    await Promise.resolve();
    expect(order).toEqual([]);
    releaseListen();
    await pending;
    expect(order).toEqual(["listen-attached", "invoke:nexus_download"]);
  });
});
