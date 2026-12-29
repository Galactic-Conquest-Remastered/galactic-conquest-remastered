// Galactic Conquest hub — Home cards, Lobbies browser, Mods and Map editor tabs.
import { useEffect, useRef, useState } from "react";
import { getPlayerDisplayName, lastHostedCampaign, listRunningMatches, listSavedCampaigns } from "../campaigns";
import { ModServices } from "../mods/ModServices";
import { ModsPage } from "../mods/page/ModsPage";
import type { ListedCampaign } from "../app/CampaignListing";
import { LobbyBrowserScreen } from "./LobbyBrowserScreen";
import { MapEditorScreen } from "./mapEditor/MapEditorScreen";
import { useCardBurst } from "../ui/CardBurst";
import { CardHover } from "../ui/CardHover";
import { LibraryIcon, UserRoundIcon } from "../ui/icons";
import { ScrambleText } from "../ui/ScrambleText";
import "../ui/cardTransit.css";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./HubScreen.css";
import { gameAsset } from "../ui/gameAssets";

const tileHost = gameAsset("menu/hub-host.jpg");
const tileJoin = gameAsset("menu/hub-join.jpg");
const tileResume = gameAsset("menu/hub-resume.jpg");

export type RootTab = "home" | "lobbies" | "mods" | "map-editor";

type HubScreenProps = {
  tab: RootTab;
  onTab: (tab: RootTab) => void;
  onQuit: () => void;
  onSettings: () => void;
  onHost: () => void;
  onJoin: () => void;
  onResume: () => void;
  onSaved: () => void;
  /** Joins a campaign picked in the Lobbies tab. */
  onJoinListed: (campaign: ListedCampaign) => void;
  /** True while a Lobbies tab join is in progress. */
  joining: boolean;
  backgroundOnly?: boolean;
};

const TABS: { id: RootTab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "lobbies", label: "Lobbies" },
  { id: "mods", label: "Mods" },
  { id: "map-editor", label: "Map editor" },
];

const TAB_ORDER: RootTab[] = TABS.map((item) => item.id);
const SLIDE_MS = 280;

// Renders the post-boot root menu. Home holds Host / Join / Resume.
export function HubScreen({
  tab,
  onTab,
  onQuit,
  onSettings,
  onHost,
  onJoin,
  onResume,
  onSaved,
  onJoinListed,
  joining,
  backgroundOnly = false,
}: HubScreenProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { burstThen } = useCardBurst(rootRef);
  const savedCount = listSavedCampaigns().length;
  const intro = useRef(true);
  const [visible, setVisible] = useState(tab);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [leaving, setLeaving] = useState<{ tab: RootTab; dir: 1 | -1 } | null>(null);

  useEffect(() => {
    void ModServices.instance.ensureLibrary();
  }, []);

  useEffect(() => {
    const current = visibleRef.current;
    if (tab === current) return;
    intro.current = false;
    const dir: 1 | -1 = TAB_ORDER.indexOf(tab) > TAB_ORDER.indexOf(current) ? 1 : -1;
    setLeaving({ tab: current, dir });
    setVisible(tab);
    const id = window.setTimeout(() => setLeaving(null), SLIDE_MS);
    return () => window.clearTimeout(id);
  }, [tab]);

  // One pane of tab content, with optional slide direction.
  function pane(id: RootTab, motion: "in" | "out" | "static", dir: 1 | -1) {
    const forward = dir === 1;
    const move = motion === "out" ? (forward ? "left" : "right") : forward ? "right" : "left";
    const cls =
      motion === "static" ? "hub-pane" : `hub-pane hub-pane--${motion} hub-pane--${move}`;
    return (
      <div key={id} className={cls}>
        {id === "home" ? (
          <HomeBody
            enter={motion === "static" && intro.current}
            decode={motion === "in"}
            savedCount={savedCount}
            burstThen={burstThen}
            onHost={onHost}
            onJoin={onJoin}
            onResume={onResume}
            onSaved={onSaved}
          />
        ) : id === "lobbies" ? (
          <LobbyBrowserScreen onJoin={onJoinListed} joining={joining} decode={motion === "in"} />
        ) : id === "mods" ? (
          <ModsPage enter={motion === "static" && intro.current} decode={motion === "in"} />
        ) : (
          <MapEditorScreen decode={motion === "in"} />
        )}
      </div>
    );
  }

  const dir = leaving?.dir ?? 1;

  return (
    <div className={`hub-frame${backgroundOnly ? " hub-frame--blur" : ""}`} ref={rootRef} data-card-root="">
      <div className="menu-chrome">
      <div className="hub-prof menu-enter-fade" style={{ animationDelay: "0ms" }}>
        <span className="hub-av" aria-hidden="true">
          <UserRoundIcon size={20} />
        </span>
        <span className="hub-prof-chip">{getPlayerDisplayName()}</span>
      </div>

      <nav className="hub-tabs menu-enter-fade" style={{ animationDelay: "40ms" }} aria-label="Menu">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`hub-tab${tab === item.id ? " is-on" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={() => {
              if (tab === item.id) return;
              playClickSound("soft");
              onTab(item.id);
            }}
          >
            <span className="hub-tab-label">{item.label}</span>
          </button>
        ))}
      </nav>


      <div className="hub-stage">
        {leaving ? pane(leaving.tab, "out", leaving.dir) : null}
        {pane(visible, leaving ? "in" : "static", dir)}
      </div>

      {tab === "home" || leaving?.tab === "home" ? (
        <div className="hub-acts menu-enter-fade" style={{ animationDelay: "320ms" }}>
          <button
            type="button"
            className="hub-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onSettings();
            }}
          >
            Settings
          </button>
          <button
            type="button"
            className="hub-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onQuit();
            }}
          >
            Quit
          </button>
        </div>
      ) : null}
      </div>
    </div>
  );
}

// True when Resume opens another menu at once; a dialog (nothing to resume, or a singleplayer load) keeps the hub up.
function resumeLeavesHub(): boolean {
  const last = lastHostedCampaign();
  return last ? last.play !== "singleplayer" : listRunningMatches().length > 0;
}

type HomeBodyProps = {
  enter: boolean;
  decode: boolean;
  savedCount: number;
  burstThen: ReturnType<typeof useCardBurst>["burstThen"];
  onHost: () => void;
  onJoin: () => void;
  onResume: () => void;
  onSaved: () => void;
};

// Home tab: Host, Join, Resume, and the saved-campaigns crate.
function HomeBody({ enter: enterProp, decode: decodeProp, savedCount, burstThen, onHost, onJoin, onResume, onSaved }: HomeBodyProps) {
  // Frozen at mount so the pane going in -> static does not cut the entrance short.
  const [enter] = useState(enterProp);
  const [decode] = useState(decodeProp);
  const fade = decode ? " card-decode" : enter ? " menu-enter-fade" : "";
  // Card entrance delay: tab switch decodes left to right, first load staggers as before.
  const delay = (decodeMs: number, introMs: number) => (decode ? decodeMs : introMs);
  const cardStyle = (ms: number) =>
    decode || enter
      ? { animationDelay: `${ms}ms`, ["--decode-delay" as string]: `${ms}ms` }
      : undefined;
  return (
    <>
      <button
        type="button"
        className={`hub-card hub-card-host${fade}`}
        style={cardStyle(delay(0, 0))}
        onMouseEnter={playHoverSound}
        onClick={(event) => burstThen(event.currentTarget, onHost)}
      >
        <div className="hub-art" style={{ backgroundImage: `url(${tileHost})` }} aria-hidden="true" />
        <div className="hub-sc hub-sc--lead" aria-hidden="true" />
        <CardHover />
        <div className="hub-tx hub-tx--bottom">
          {decode ? (
            <>
              <ScrambleText as="div" className="hub-sup" text="Singleplayer or multiplayer" delayMs={140} />
              <ScrambleText as="div" className="hub-ttl hub-ttl--lead" text="Play campaign" delayMs={0} />
            </>
          ) : (
            <>
              <div className="hub-sup">Singleplayer or multiplayer</div>
              <div className="hub-ttl hub-ttl--lead">Play campaign</div>
            </>
          )}
        </div>
      </button>

      <button
        type="button"
        className={`hub-card hub-card-join${fade}`}
        style={cardStyle(delay(160, 120))}
        onMouseEnter={playHoverSound}
        onClick={(event) => burstThen(event.currentTarget, onJoin, { fadeUi: false })}
      >
        <div className="hub-art" style={{ backgroundImage: `url(${tileJoin})` }} aria-hidden="true" />
        <div className="hub-sc hub-sc--side" aria-hidden="true" />
        <CardHover />
        <div className="hub-tx hub-tx--top">
          {decode ? (
            <>
              <ScrambleText as="div" className="hub-sup" text="Enter a game ID" delayMs={300} />
              <ScrambleText as="div" className="hub-ttl" text="Join campaign" delayMs={160} />
            </>
          ) : (
            <>
              <div className="hub-sup">Enter a game ID</div>
              <div className="hub-ttl">Join campaign</div>
            </>
          )}
        </div>
      </button>

      <button
        type="button"
        className={`hub-card hub-card-resume${fade}`}
        style={cardStyle(delay(240, 220))}
        onMouseEnter={playHoverSound}
        onClick={(event) => burstThen(event.currentTarget, onResume, { fadeUi: resumeLeavesHub() })}
      >
        <div className="hub-art" style={{ backgroundImage: `url(${tileResume})` }} aria-hidden="true" />
        <div className="hub-sc hub-sc--side" aria-hidden="true" />
        <CardHover />
        <div className="hub-tx hub-tx--top">
          {decode ? (
            <>
              <ScrambleText as="div" className="hub-sup" text="Running now" delayMs={380} />
              <ScrambleText as="div" className="hub-ttl" text="Resume campaign" delayMs={240} />
            </>
          ) : (
            <>
              <div className="hub-sup">Running now</div>
              <div className="hub-ttl">Resume campaign</div>
            </>
          )}
        </div>
      </button>

      <div
        role="button"
        tabIndex={0}
        className={`hub-crate${decode ? " card-arrive" : fade}`}
        onMouseEnter={playHoverSound}
        onClick={(event) => burstThen(event.currentTarget, onSaved)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") burstThen(event.currentTarget, onSaved);
        }}
        style={enter ? { animationDelay: "280ms" } : decode ? { animationDelay: "320ms" } : undefined}
      >
        <div className="hub-crate-l">
          <LibraryIcon />
          Saved campaigns
        </div>
        <div className="hub-crate-r">
          <b>{savedCount}</b>
          <span>On this PC</span>
        </div>
      </div>
    </>
  );
}
