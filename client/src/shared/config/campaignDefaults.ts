// Browser-safe campaign defaults from the bundled campaign.defaults.json for config and settings merges.
import defaultsFile from "./campaign.defaults.json" with { type: "json" };

type CampaignDefaultsFile = {
  factions?: { a?: string; b?: string };
  winCondition?: string;
};

/** Wraps the bundled campaign.defaults.json for merge-at-validate. */
export class CampaignDefaults {
  private static _instance: CampaignDefaults | undefined;
  private readonly file: CampaignDefaultsFile;

  private constructor(file: CampaignDefaultsFile) {
    this.file = file;
  }

  /** Shared campaign defaults reader. */
  static get instance(): CampaignDefaults {
    if (!CampaignDefaults._instance) {
      CampaignDefaults._instance = new CampaignDefaults(
        defaultsFile as CampaignDefaultsFile,
      );
    }
    return CampaignDefaults._instance;
  }

  /** Partial campaign object merged before zod parse when fields are omitted. */
  campaignPartial(): Record<string, unknown> {
    return structuredClone(this.file) as Record<string, unknown>;
  }

  /** Merges shipped defaults into a partial campaign settings object. */
  mergeCampaignSettings(
    input: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const defaults = this.campaignPartial();
    const base = input ?? {};
    const defaultFactions =
      defaults.factions && typeof defaults.factions === "object"
        ? (defaults.factions as Record<string, unknown>)
        : {};
    const baseFactions =
      base.factions && typeof base.factions === "object"
        ? (base.factions as Record<string, unknown>)
        : undefined;
    return {
      ...defaults,
      ...base,
      factions: baseFactions ? { ...defaultFactions, ...baseFactions } : defaultFactions,
    };
  }
}
