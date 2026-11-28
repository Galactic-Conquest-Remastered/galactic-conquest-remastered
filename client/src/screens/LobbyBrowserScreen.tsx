// Lobby browser tab: public campaigns listed over EOS, searchable and paged, with the selected one's details.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CampaignListing, filterListings, runningFor, type ListedCampaign } from "../app/CampaignListing.js";
import { NexusPager } from "../mods/browser/NexusPager.js";
import { LockIcon } from "../ui/icons";
import { ScrambleText } from "../ui/ScrambleText";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../mods/browser/NexusBrowser.css";
import "./LobbyBrowserScreen.css";

/** Rows on one page. */
const PAGE_SIZE = 10;
/** Shown instead of the board when EOS is not set up. */
const OFF_TEXT = "Epic Online Services is not set up";
/** How often the list refreshes while the tab is open. */
const REFRESH_MS = 30_000;

type LobbyBrowserProps = {
  /** Joins the chosen campaign; the app takes over from here. */
  onJoin: (campaign: ListedCampaign) => void;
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

/** A stable key for one listing. */
function keyOf(campaign: ListedCampaign): string {
  return `${campaign.host}/${campaign.matchID}`;
}

// The Lobbies tab between Home and Mods.
export function LobbyBrowserScreen({ onJoin, joining, decode: decodeProp = false }: LobbyBrowserProps) {
  // Frozen at mount: the hub flips `decode` off when the tab slide ends, which would restart the entrance.
  const [decode] = useState(decodeProp);
  // Starts "checking" so the board never flashes before we know EOS is set up.
  const [found, setFound] = useState<Found>({ status: "checking" });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(nowSeconds);

  const refresh = useCallback(async () => {
    if (!(await CampaignListing.instance.available())) {
      setFound({ status: "unavailable" });
      return;
    }
    // EOS is set up: show the board now, with "Searching", instead of an empty tab until the first search returns.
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

  const matches = useMemo(
    () => (found.status === "ok" ? filterListings(found.campaigns, query) : []),
    [found, query],
  );
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const shownPage = Math.min(page, pageCount);
  const rows = matches.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE);
  const current = matches.find((campaign) => keyOf(campaign) === selected) ?? rows[0] ?? null;

  if (found.status === "checking") return <div className="lbx-root" />;

  // EOS missing: a big Aurebesh-topped title, scrambled in on a tab slide like the Home cards.
  if (found.status === "unavailable") {
    return (
      <div className="lbx-root">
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
      </div>
    );
  }

  return (
    <div className={`lbx-root${decode ? " card-decode" : " menu-enter-fade"}`}>
      <section className="lbx-board" aria-label="Public campaigns">
        <div className="lbx-bar">
          <label className="nx-search">
            <input
              className="nx-search-input"
              type="search"
              placeholder="Search"
              aria-label="Search campaigns"
              value={query}
              spellCheck={false}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
            />
          </label>
          <span className="lbx-count">
            {found.status === "ok" ? `${matches.length} ${matches.length === 1 ? "campaign" : "campaigns"}` : ""}
          </span>
          <button
            type="button"
            className="lbx-refresh"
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

        <div className="lbx-head" role="row">
          <span className="lbx-c-name">Name</span>
          <span className="lbx-c-factions">Factions</span>
          <span className="lbx-c-planets">Planets</span>
          <span className="lbx-c-players">Players</span>
        </div>

        <div className="lbx-rows" role="rowgroup">
          {found.status === "loading" ? <p className="lbx-note">Searching</p> : null}
          {found.status === "error" ? <p className="lbx-note">{found.message}</p> : null}
          {found.status === "ok" && rows.length === 0 ? (
            <p className="lbx-note">{query.trim() ? "No campaigns match" : "No public campaigns"}</p>
          ) : null}
          {rows.map((campaign) => {
            const on = current !== null && keyOf(campaign) === keyOf(current);
            return (
              <button
                key={keyOf(campaign)}
                type="button"
                role="row"
                className={`lbx-row${on ? " is-on" : ""}`}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  setSelected(keyOf(campaign));
                }}
                onDoubleClick={() => {
                  if (!joining) onJoin(campaign);
                }}
              >
                <span className="lbx-c-name">
                  {campaign.password ? (
                    <i className="lbx-lock" aria-label="Password">
                      <LockIcon size={12} />
                    </i>
                  ) : null}
                  {campaign.name}
                </span>
                <span className="lbx-c-factions">
                  {campaign.factionA} <em>vs</em> {campaign.factionB}
                </span>
                <span className="lbx-c-planets">{campaign.planets}</span>
                <span className="lbx-c-players">{campaign.players}</span>
              </button>
            );
          })}
        </div>

        <div className="lbx-foot">
          <NexusPager page={shownPage} pageCount={pageCount} onPage={setPage} />
        </div>
      </section>

      {current ? (
        <section className="lbx-detail" aria-label="Selected campaign">
          <div className="lbx-aur">{current.name}</div>
          <h1 className="lbx-title">{current.name}</h1>
          <div className="lbx-kvs">
            <div className="lbx-kv">
              <span>Factions</span>
              <b>
                {current.factionA} vs {current.factionB}
              </b>
            </div>
            <div className="lbx-kv">
              <span>Planets</span>
              <b>{current.planets}</b>
            </div>
            <div className="lbx-kv">
              <span>Players</span>
              <b>{current.players}</b>
            </div>
            <div className="lbx-kv">
              <span>Max players</span>
              <b>{current.maxPlayers}</b>
            </div>
            <div className="lbx-kv">
              <span>Running for</span>
              <b>{runningFor(current.startedAt, now)}</b>
            </div>
            <div className="lbx-kv">
              <span>Status</span>
              <b>{current.inProgress ? "In progress" : "In lobby"}</b>
            </div>
            <div className="lbx-kv">
              <span>Join password</span>
              <b>{current.password ? "Required" : "None"}</b>
            </div>
          </div>
          <button
            type="button"
            className="lbx-join"
            disabled={joining}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onJoin(current);
            }}
          >
            {joining ? "Joining" : "Join campaign"}
          </button>
        </section>
      ) : null}
    </div>
  );
}
