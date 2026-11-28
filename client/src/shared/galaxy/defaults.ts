// The one place that names the galaxy new campaigns start on; the Rust crates read the same galaxy-defaults.json.
import defaults from "@content/galaxy-defaults.json" with { type: "json" };

/** Galaxy id new campaigns default to. Must be a shipped galaxy (checked in shipped.test.ts). */
export const DEFAULT_GALAXY_ID: string = defaults.galaxyId;
