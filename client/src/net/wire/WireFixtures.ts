// Loads the Rust-generated fixture views on demand (dev mock session and tests); nothing is bundled until asked for.
import { ServerMsgSchema } from "./messages.js";
import type { CampaignView } from "./view.js";

const loaders = import.meta.glob<unknown>("./fixtures/view-*.json", { import: "default" });

/** Reads fixture snapshots by name (`view-planning-seat0`, ...). */
export class WireFixtures {
  private static _instance: WireFixtures | undefined;

  private constructor() {}

  /** Shared fixture loader. */
  static get instance(): WireFixtures {
    WireFixtures._instance ??= new WireFixtures();
    return WireFixtures._instance;
  }

  /** Names of every fixture view. */
  names(): string[] {
    return Object.keys(loaders).map((path) => path.replace("./fixtures/", "").replace(".json", ""));
  }

  /** The view of one fixture snapshot; throws when the name is unknown or the file is stale. */
  async view(name: string): Promise<CampaignView> {
    const load = loaders[`./fixtures/${name}.json`];
    if (!load) throw new Error(`No wire fixture named ${name}`);
    const message = ServerMsgSchema.parse(await load());
    if (message.type !== "snapshot") throw new Error(`Wire fixture ${name} is not a snapshot`);
    return message.view;
  }
}
