// Lobbies tab: public campaigns listed over EOS, and starred ones, as a BF II mission list with the focused one beside it.
import { useCallback, useEffect, useMemo, useState } from "react";
import { PLAY_LABELS, type TeamPlay } from "@shared/game/play.js";
import { CampaignListing, filterListings, runningFor, type ListedCampaign } from "../app/CampaignListing.js";
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import { StarredCampaigns, type StarredCampaign } from "../app/StarredCampaigns.js";
import { FactionEmblem } from "../galaxy/FactionEmblem";
import { HudSubtabs } from "../galaxy/HudSubtabs";
import { factionPalette } from "../galaxy/model/presentation.js";
import type { Side } from "../net/wire/primitives.js";
import { DotRing } from "../ui/DotRing";
import { LockIcon } from "../ui/icons";
import { ScrambleText } from "../ui/ScrambleText";
import { playClickSound, playHoverSound } from "../ui/sounds";
import { StarButton } from "../ui/StarButton";
import "./LobbyBrowserScreen.css";

/** Shown instead of the list when EOS is not set up. */
const OFF_TEXT = "Epic Online Services is not set up";
/** How often the list refreshes while the tab is open. */
const REFRESH_MS = 30_000;
/** The subtabs over the list. */
const SUBTABS = [
  { id: "public", label: "Public" },
  { id: "starred", label: "Starred" },
] as const;

/** What joining a row needs. */
export type JoinTarget = { name: string; joinCode: string };

type LobbyBrowserProps = {
  /** Opens the join dialog for the chosen campaign; the app takes over from here. */
  onJoin: (campaign: JoinTarget) => void;
  /** True while a join is in progress. */
  joining: boolean;
  decode?: boolean;
};

/** Search state: what came back, and whether the last search failed. */
type Found =
  | { status: "checking" }
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "error"; message: string }
  | { status: "ok"; campaigns: ListedCampaign[] };

/** Unix seconds now. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** One list row and its detail, from either subtab. */
type Entry = {
  key: string;
  star: StarredCampaign;
  name: string;
  password: boolean;
  play: TeamPlay;
  factionA: string;
  factionB: string;
  /** "players / max", or null when unknown. */
  players: string | null;
  /** Shown in the players column when `players` is unknown. */
  status: string;
  /** The listed host's join code; null for a starred campaign that is not listed, which cannot be joined. */
  joinCode: string | null;
  /** Label and value rows of the detail pane. */
  facts: [string, string][];
};

/** The row of one public listing. */
function publicEntry(listing: ListedCampaign, now: number): Entry {
  const { name, play, factionA, factionB } = listing;
  return {
    key: `${listing.host}/${listing.matchID}`,
    star: { matchID: listing.matchID, fingerprint: listing.fingerprint, name, play, factionA, factionB },
    name,
    password: listing.password,
    play,
    factionA,
    factionB,
    players: `${listing.players} / ${listing.maxPlayers}`,
    status: "",
    joinCode: CampaignListing.joinCode(listing),
    facts: [
      ["Mode", PLAY_LABELS[play]],
      ["Planets", String(listing.planets)],
      ["Running for", runningFor(listing.startedAt, now)],
      ["Status", listing.inProgress ? "In progress" : "In lobby"],
      ["Join password", listing.password ? "Required" : "None"],
    ],
  };
}

/** The row of one starred campaign: its listing's facts when it is in the EOS list, else what the star saved. */
function starredEntry(star: StarredCampaign, listing: ListedCampaign | undefined, searching: boolean, now: number): Entry {
  if (listing) return { ...publicEntry(listing, now), key: star.matchID };
  const { name, play, factionA, factionB } = star;
  const status = searching ? "Checking" : "Offline";
  return {
    key: star.matchID,
    star,
    name,
    password: false,
    play,
    factionA,
    factionB,
    players: null,
    status,
    joinCode: null,
    facts: [
      ["Mode", PLAY_LABELS[play]],
      ["Status", status],
    ],
  };
}

/** The shipped faction id behind a listed faction name; undefined for a custom name. */
function factionId(name: string): string | undefined {
  return ShippedCatalog.instance.listFactions().find((faction) => faction.name === name)?.id;
}

// The Lobbies tab between Home and Mods.
export function LobbyBrowserScreen({ onJoin, joining, decode: decodeProp = false }: LobbyBrowserProps) {
  // Frozen at mount: the hub flips `decode` off when the tab slide ends, which would restart the entrance.
  const [decode] = useState(decodeProp);
  // Starts "checking" so the list never flashes before we know EOS is set up.
  const [found, setFound] = useState<Found>({ status: "checking" });
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(nowSeconds);
  const [tab, setTab] = useState<(typeof SUBTABS)[number]["id"]>("public");
  // Read when the Starred subtab opens, so an unstarred row stays until then and can be starred again.
  const [stars, setStars] = useState<StarredCampaign[]>([]);

  const refresh = useCallback(async () => {
    if (!(await CampaignListing.instance.available())) {
      setFound({ status: "unavailable" });
      return;
    }
    // EOS is set up: show "Searching" instead of an empty tab until the first search returns.
    setFound((current) => (current.status === "checking" ? { status: "loading" } : current));
    const result = await CampaignListing.instance.search();
    setNow(nowSeconds());
    setFound(result.isOk ? { status: "ok", campaigns: result.value } : { status: "error", message: result.error });
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [refresh]);

  const isPublic = tab === "public";
  const entries = useMemo(
    () =>
      isPublic
        ? found.status === "ok"
          ? filterListings(found.campaigns, query).map((listing) => publicEntry(listing, now))
          : []
        : filterListings(stars, query).map((star) => {
            const listing = found.status === "ok" ? found.campaigns.find((row) => row.matchID === star.matchID && row.fingerprint === star.fingerprint) : undefined;
            return starredEntry(star, listing, found.status === "checking" || found.status === "loading", now);
          }),
    [isPublic, found, query, now, stars],
  );
  const current = entries.find((entry) => entry.key === selected) ?? entries[0] ?? null;
  const searchable = !isPublic || found.status !== "checking";
  const empty = query.trim() ? "No campaigns match" : isPublic ? "No public campaigns" : "No starred campaigns";

  return (
    <div className={`lbx-root${decode ? " card-decode" : " menu-enter-fade"}`}>
      <div className="lbx-subtabs">
        <HudSubtabs
          items={SUBTABS}
          selected={tab}
          onSelect={(id) => {
            if (id === "starred") setStars(StarredCampaigns.instance.list());
            setSelected(null);
            setTab(id);
          }}
        />
      </div>

      {/* EOS missing: a big Aurebesh-topped title, scrambled in on a tab slide like the Home cards. */}
      {isPublic && found.status === "unavailable" ? (
        <div className={`lbx-off${decode ? "" : " menu-enter-fade"}`}>
          {decode ? (
            <>
              <ScrambleText as="div" className="lbx-off-aur" text={OFF_TEXT} delayMs={0} />
              <ScrambleText as="h2" className="lbx-off-title" text={OFF_TEXT} delayMs={120} />
            </>
          ) : (
            <>
              <div className="lbx-off-aur">{OFF_TEXT}</div>
              <h2 className="lbx-off-title">{OFF_TEXT}</h2>
            </>
          )}
        </div>
      ) : searchable ? (
        <section className="lbx-column" aria-label={isPublic ? "Public campaigns" : "Starred campaigns"}>
          <label className="lbx-search">
            <input
              className="lbx-search-input"
              type="search"
              placeholder="Search"
              aria-label="Search campaigns"
              value={query}
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="lbx-count">
              {!isPublic || found.status === "ok" ? `${entries.length} ${entries.length === 1 ? "campaign" : "campaigns"}` : ""}
            </span>
          </label>

          <div className="lbx-list">
            {isPublic && found.status === "loading" ? (
              <div className="lbx-state" role="status">
                <DotRing />
                Searching
              </div>
            ) : null}
            {found.status === "error" ? (
              <div className="lbx-state is-bad" role="alert">
                {found.message}
              </div>
            ) : null}
            {(!isPublic || found.status === "ok") && entries.length === 0 ? <div className="lbx-state">{empty}</div> : null}
            {entries.map((entry) => (
              <div key={entry.key} className="lbx-item">
                <button
                  type="button"
                  className={`lbx-row${entry.key === current?.key ? " is-on" : ""}${entry.joinCode ? "" : " is-off"}`}
                  aria-disabled={!entry.joinCode}
                  onMouseEnter={() => {
                    playHoverSound();
                    setSelected(entry.key);
                  }}
                  onFocus={() => setSelected(entry.key)}
                  onClick={() => {
                    setSelected(entry.key);
                    if (!entry.joinCode) return;
                    playClickSound("soft");
                    if (!joining) onJoin({ name: entry.name, joinCode: entry.joinCode });
                  }}
                >
                  <span className="lbx-row-text">
                    <span className="lbx-row-name">
                      {entry.password ? (
                        <i className="lbx-lock" aria-label="Password">
                          <LockIcon size={16} />
                        </i>
                      ) : null}
                      {entry.name}
                    </span>
                    <span className="lbx-row-factions">
                      <b className="lbx-row-mode">{PLAY_LABELS[entry.play]}</b>
                      {entry.factionA} vs {entry.factionB}
                    </span>
                  </span>
                  <span className="lbx-row-players">
                    {entry.players ? (
                      <>
                        <b>{entry.players}</b>
                        Players
                      </>
                    ) : (
                      entry.status
                    )}
                  </span>
                </button>
                <StarButton className="lbx-star" star={entry.star} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {current && !(isPublic && found.status === "unavailable") ? <CampaignDetail entry={current} /> : null}

      {isPublic && found.status === "unavailable" ? null : (
        <div className="lbx-acts">
          <button
            type="button"
            className="hub-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setFound({ status: "loading" });
              void refresh();
            }}
          >
            Refresh
          </button>
        </div>
      )}
    </div>
  );
}

// Right-hand detail for the focused campaign: title, the two factions, then the facts.
function CampaignDetail({ entry }: { entry: Entry }) {
  return (
    <section className="lbx-detail" aria-label="Selected campaign">
      <div className="lbx-aur">{entry.name}</div>
      <h1 className="lbx-title">{entry.name}</h1>
      <div className="lbx-factions">
        <FactionLine side="a" name={entry.factionA} opponent={entry.factionB} />
        <FactionLine side="b" name={entry.factionB} opponent={entry.factionA} />
      </div>
      <div className="lbx-kvs">
        {entry.facts.map(([label, value]) => (
          <div key={label} className="lbx-kv">
            <span>{label}</span>
            <b>{value}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

// One faction of the matchup: its emblem on a faction-colored hex (shipped factions only) and its name.
function FactionLine({ side, name, opponent }: { side: Side; name: string; opponent: string }) {
  const id = factionId(name);
  return (
    <div className="lbx-faction">
      {id ? (
        <span className="lbx-hex" style={{ background: factionPalette(side, id, factionId(opponent)).hex }}>
          <FactionEmblem factionId={id} size={24} />
        </span>
      ) : null}
      {name}
    </div>
  );
}
