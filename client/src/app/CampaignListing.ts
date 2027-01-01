// Public campaign listings over EOS: what a host advertises, how the browser finds them, and the dev mock.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import type { TeamPlay } from "@shared/game/play.js";
import { isDevMockQuery } from "../galaxy/model/devMock.js";
import { JoinCodes } from "../net/JoinCodes.js";

/** What a host advertises about its running campaign. */
export type Listing = {
  name: string;
  play: TeamPlay;
  factionA: string;
  factionB: string;
  /** Planets on the campaign's galaxy map. */
  planets: number;
  players: number;
  maxPlayers: number;
  /** Unix seconds when hosting began. */
  startedAt: number;
  inProgress: boolean;
  password: boolean;
  matchID: string;
  /** SHA-256 of the master's certificate. */
  fingerprint: string;
};

/** A listing found by search, with the host's EOS id. */
export type ListedCampaign = Listing & { host: string };

/** Publishes, removes, and searches listings. */
export abstract class ListingPort {
  /** Lists or updates the hosted campaign. */
  abstract publish(listing: Listing): Promise<Result<void, string>>;
  /** Takes the hosted campaign off the list. */
  abstract remove(): Promise<void>;
  /** Every listed campaign. */
  abstract search(): Promise<Result<ListedCampaign[], string>>;
  /** Whether this build can use EOS at all (credentials and SDK present). */
  abstract available(): Promise<boolean>;
}

/** The desktop shell's EOS lobbies. */
class TauriListingPort extends ListingPort {
  /** Sends the listing to the shell. */
  async publish(listing: Listing): Promise<Result<void, string>> {
    try {
      await invoke("eos_listing_publish", { listing });
      return Result.ok(undefined);
    } catch (error) {
      return Result.err(typeof error === "string" ? error : "Could not list the campaign.");
    }
  }

  /** Asks the shell to drop the listing. */
  async remove(): Promise<void> {
    try {
      await invoke("eos_listing_remove");
    } catch {
      // The listing also disappears when the host's master stops.
    }
  }

  /** Asks the shell for every listing. */
  async search(): Promise<Result<ListedCampaign[], string>> {
    try {
      return Result.ok(await invoke<ListedCampaign[]>("eos_listing_search"));
    } catch (error) {
      return Result.err(typeof error === "string" ? error : "Could not search for campaigns.");
    }
  }

  /** Asks the shell whether EOS is set up; a failed ask counts as set up so the search reports its own error. */
  async available(): Promise<boolean> {
    try {
      return (await invoke<{ available: boolean }>("eos_status")).available;
    } catch {
      return true;
    }
  }
}

/** Runtimes without the desktop shell cannot reach EOS. */
class DisabledListingPort extends ListingPort {
  /** Refuses: no EOS here. */
  publish(): Promise<Result<void, string>> {
    return Promise.resolve(Result.err("Public campaigns need the desktop app."));
  }

  /** Nothing to remove. */
  remove(): Promise<void> {
    return Promise.resolve();
  }

  /** Explains why the browser is empty. */
  search(): Promise<Result<ListedCampaign[], string>> {
    return Promise.resolve(Result.err("The lobby browser needs the desktop app."));
  }

  /** No shell, no EOS. */
  available(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** Fixed listings for `?mock=1` previews. */
export class MockListingPort extends ListingPort {
  /** Accepts and drops the listing. */
  publish(): Promise<Result<void, string>> {
    return Promise.resolve(Result.ok(undefined));
  }

  /** Nothing to remove. */
  remove(): Promise<void> {
    return Promise.resolve();
  }

  /** Returns the sample listings. */
  search(): Promise<Result<ListedCampaign[], string>> {
    return Promise.resolve(Result.ok(mockListings(Math.floor(Date.now() / 1000))));
  }

  /** The mock always has EOS (`&noeos=1` previews the unavailable state). */
  available(): Promise<boolean> {
    return Promise.resolve(!new URLSearchParams(window.location.search).has("noeos"));
  }
}

/** Sample listings relative to `now` (unix seconds). */
export function mockListings(now: number): ListedCampaign[] {
  const rows: [string, string, string, number, number, number, number, boolean, boolean, TeamPlay?][] = [
    ["Friday night GC", "Rebel Alliance", "Galactic Empire", 20, 6, 16, 3_960, true, false],
    ["Clone Wars weekend", "Galactic Republic", "Separatist Alliance", 46, 4, 10, 12_480, true, true, "coop"],
    ["Endor rematch", "Rebel Alliance", "Galactic Empire", 6, 2, 8, 420, false, false],
    ["Outer Rim skirmish", "Resistance", "First Order", 20, 4, 6, 1_800, false, true, "coop"],
    ["Hoth open server", "Rebel Alliance", "Galactic Empire", 20, 14, 32, 25_200, true, false],
    ["Mustafar push", "Galactic Republic", "Separatist Alliance", 20, 1, 8, 60, false, false],
    ["Sequel trilogy night", "Resistance", "First Order", 46, 9, 24, 7_320, true, false],
    ["Kashyyyk liberation", "Galactic Republic", "Separatist Alliance", 6, 3, 6, 2_700, true, true],
    ["Yavin night watch", "Rebel Alliance", "Galactic Empire", 46, 18, 40, 41_000, true, false],
  ];
  return rows.map(([name, factionA, factionB, planets, players, maxPlayers, age, inProgress, password, play = "pvp"], index) => ({
    host: (index + 1).toString(16).padStart(32, "0"),
    name,
    play,
    factionA,
    factionB,
    planets,
    players,
    maxPlayers,
    startedAt: now - age,
    inProgress,
    password,
    matchID: `mock${index + 1}abcd`,
    fingerprint: "ab".repeat(32),
  }));
}

/** Passes another port through, dropping listings a remote host sent malformed (a bad id or pin would break the browser). */
class CheckedListingPort extends ListingPort {
  constructor(private readonly inner: ListingPort) {
    super();
  }

  /** Lists or updates the hosted campaign. */
  publish(listing: Listing): Promise<Result<void, string>> {
    return this.inner.publish(listing);
  }

  /** Takes the hosted campaign off the list. */
  remove(): Promise<void> {
    return this.inner.remove();
  }

  /** Every well-formed listed campaign. */
  async search(): Promise<Result<ListedCampaign[], string>> {
    const found = await this.inner.search();
    return found.map((rows) => rows.filter((row) => CampaignListing.joinCode(row) !== ""));
  }

  /** Whether this build can use EOS at all. */
  available(): Promise<boolean> {
    return this.inner.available();
  }
}

/** App-facing listings, bound to the current runtime. */
export class CampaignListing {
  private static _port: ListingPort | undefined;

  /** The port for this runtime, with malformed listings dropped. */
  static get instance(): ListingPort {
    CampaignListing._port ??= new CheckedListingPort(
      isDevMockQuery() ? new MockListingPort() : isTauri() ? new TauriListingPort() : new DisabledListingPort(),
    );
    return CampaignListing._port;
  }

  /** Swaps the port (tests and fakes); it is checked like the real one. */
  static overrideForTests(port: ListingPort | undefined): void {
    CampaignListing._port = port ? new CheckedListingPort(port) : undefined;
  }

  /** The `eos:` join code for a listed campaign, or "" when the listing is malformed. */
  static joinCode(campaign: ListedCampaign): string {
    try {
      return JoinCodes.instance.formatEos({ peer: campaign.host, matchID: campaign.matchID, fingerprint: campaign.fingerprint });
    } catch {
      return "";
    }
  }
}

/** Listings whose name or factions contain every word of `query` (case-insensitive). */
export function filterListings<T extends { name: string; factionA: string; factionB: string }>(campaigns: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return [...campaigns];
  return campaigns.filter((campaign) => {
    const haystack = `${campaign.name} ${campaign.factionA} ${campaign.factionB}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** "2h 05m", "14m", or "<1m" for a campaign running since `startedAt` (unix seconds). */
export function runningFor(startedAt: number, nowSeconds: number): string {
  const minutes = Math.floor(Math.max(0, nowSeconds - startedAt) / 60);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
