// Lobbies tab: public campaigns listed over EOS as a BF II mission list, with the focused campaign beside it.
import { useCallback, useEffect, useMemo, useState } from "react";
import { PLAY_LABELS } from "@shared/game/play.js";
import { CampaignListing, filterListings, runningFor, type ListedCampaign } from "../app/CampaignListing.js";
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import { FactionEmblem } from "../galaxy/FactionEmblem";
import { factionPalette } from "../galaxy/model/presentation.js";
import type { Side } from "../net/wire/primitives.js";
import { DotRing } from "../ui/DotRing";
import { LockIcon } from "../ui/icons";
import { ScrambleText } from "../ui/ScrambleText";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "./LobbyBrowserScreen.css";

/** Shown instead of the list when EOS is not set up. */
const OFF_TEXT = "Epic Online Services is not set up";
/** How often the list refreshes while the tab is open. */
const REFRESH_MS = 30_000;

type LobbyBrowserProps = {
  /** Opens the join dialog for the chosen campaign; the app takes over from here. */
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

  const matches = useMemo(
    () => (found.status === "ok" ? filterListings(found.campaigns, query) : []),
    [found, query],
  );
  const current = matches.find((campaign) => keyOf(campaign) === selected) ?? matches[0] ?? null;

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
      <section className="lbx-column" aria-label="Public campaigns">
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
            {found.status === "ok" ? `${matches.length} ${matches.length === 1 ? "campaign" : "campaigns"}` : ""}
          </span>
        </label>

        <div className="lbx-list">
          {found.status === "loading" ? (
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
          {found.status === "ok" && matches.length === 0 ? (
            <div className="lbx-state">{query.trim() ? "No campaigns match" : "No public campaigns"}</div>
          ) : null}
          {matches.map((campaign) => {
            const key = keyOf(campaign);
            return (
              <button
                key={key}
                type="button"
                className={`lbx-row${current !== null && key === keyOf(current) ? " is-on" : ""}`}
                onMouseEnter={() => {
                  playHoverSound();
                  setSelected(key);
                }}
                onFocus={() => setSelected(key)}
                onClick={() => {
                  playClickSound("soft");
                  setSelected(key);
                  if (!joining) onJoin(campaign);
                }}
              >
                <span className="lbx-row-text">
                  <span className="lbx-row-name">
                    {campaign.password ? (
                      <i className="lbx-lock" aria-label="Password">
                        <LockIcon size={16} />
                      </i>
                    ) : null}
                    {campaign.name}
                  </span>
                  <span className="lbx-row-factions">
                    <b className="lbx-row-mode">{PLAY_LABELS[campaign.play]}</b>
                    {campaign.factionA} vs {campaign.factionB}
                  </span>
                </span>
                <span className="lbx-row-players">
                  <b>
                    {campaign.players} / {campaign.maxPlayers}
                  </b>
                  Players
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {current ? <CampaignDetail campaign={current} now={now} /> : null}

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
    </div>
  );
}

// Right-hand detail for the focused campaign: title, the two factions, then the facts.
function CampaignDetail({ campaign, now }: { campaign: ListedCampaign; now: number }) {
  return (
    <section className="lbx-detail" aria-label="Selected campaign">
      <div className="lbx-aur">{campaign.name}</div>
      <h1 className="lbx-title">{campaign.name}</h1>
      <div className="lbx-factions">
        <FactionLine side="a" name={campaign.factionA} opponent={campaign.factionB} />
        <FactionLine side="b" name={campaign.factionB} opponent={campaign.factionA} />
      </div>
      <div className="lbx-kvs">
        <div className="lbx-kv">
          <span>Mode</span>
          <b>{PLAY_LABELS[campaign.play]}</b>
        </div>
        <div className="lbx-kv">
          <span>Planets</span>
          <b>{campaign.planets}</b>
        </div>
        <div className="lbx-kv">
          <span>Running for</span>
          <b>{runningFor(campaign.startedAt, now)}</b>
        </div>
        <div className="lbx-kv">
          <span>Status</span>
          <b>{campaign.inProgress ? "In progress" : "In lobby"}</b>
        </div>
        <div className="lbx-kv">
          <span>Join password</span>
          <b>{campaign.password ? "Required" : "None"}</b>
        </div>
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
