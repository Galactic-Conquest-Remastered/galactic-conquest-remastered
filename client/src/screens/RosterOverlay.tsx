// Tab roster in the BF II scoreboard layout: two side columns with a Mods column, observers, host kick/ban/setSide.
import { useState, type MouseEvent } from "react";
import type { Side } from "../net/wire/primitives.js";
import { FactionEmblem } from "../galaxy/FactionEmblem.js";
import { BfButton, BfDialog } from "../ui/BfDialog";
import { playClickSound, playHoverSound } from "../ui/sounds";
import type { LobbyRosterRow } from "./model/LobbyViewMapper.js";
import { SidePresentation } from "./model/SidePresentation.js";
import "./RosterOverlay.css";

export type { LobbyRosterRow as RosterPlayer };

type RosterOverlayProps = {
  campaignName: string;
  matchupLabel: string;
  factionNames: { a: string; b: string };
  factionIds?: { a: string; b: string };
  isHost: boolean;
  players: LobbyRosterRow[];
  /** Host actions resolve to the server's refusal text, or null when the command went through. */
  onKick: (id: string) => Promise<string | null>;
  onBan: (id: string) => Promise<string | null>;
  onSetSide?: (playerId: string, side: Side | null) => Promise<string | null>;
  /** Sides that already hold half of max players. */
  fullSides?: Record<Side, boolean>;
  /** The co-op side the AI plays: nobody can be moved onto it. */
  aiSide?: Side | null;
  onClose: () => void;
};

const SIDES: Side[] = ["a", "b"];

// Hold-Tab scoreboard over the lobby.
export function RosterOverlay({
  campaignName,
  matchupLabel,
  factionNames,
  factionIds,
  isHost,
  players,
  onKick,
  onBan,
  onSetSide,
  fullSides = { a: false, b: false },
  aiSide = null,
  onClose,
}: RosterOverlayProps) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState({ left: 0, top: 0, caret: "left" as "left" | "right" });
  const [banId, setBanId] = useState<string | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);

  const sideA = players.filter((p) => p.role === "player" && p.side === "a");
  const sideB = players.filter((p) => p.role === "player" && p.side === "b");
  const observers = players.filter((p) => p.role === "observer" || p.side === null);
  const picked = players.find((p) => p.id === pickedId);
  const banTarget = players.find((p) => p.id === banId);
  const syncing = players.filter((p) => p.sync !== null);
  const hasMods = syncing.length > 0;
  const synced = syncing.filter((p) => p.sync?.synced).length;

  // Opens the host menu next to the clicked row.
  function pick(player: LobbyRosterRow, event: MouseEvent<HTMLButtonElement>) {
    if (!isHost || player.you) return;
    playClickSound("soft");
    if (pickedId === player.id) {
      setPickedId(null);
      return;
    }
    const frame = event.currentTarget.closest(".rs-frame");
    if (!(frame instanceof HTMLElement)) return;
    setMenuPos(menuBesideRow(frame, event.currentTarget));
    setMenuError(null);
    setPickedId(player.id);
  }

  // Runs a host action; the menu closes when it goes through and shows the refusal when it does not.
  async function run(action: () => Promise<string | null>) {
    const refusal = await action();
    setMenuError(refusal);
    if (refusal === null) setPickedId(null);
  }

  return (
    <div className="rs-frame" role="dialog" aria-label="Lobby roster">
      <div className="rs-dim" onClick={onClose} />
      <div className="rs-ttl">
        <small>{campaignName}</small>
        <h1>{matchupLabel}</h1>
      </div>

      <div className="rs-panel">
        <div className="rs-mid" aria-hidden="true" />
        <TeamColumn
          side="a"
          title={factionNames.a}
          factionId={factionIds?.a}
          players={sideA}
          pickedId={pickedId}
          youHere={sideA.some((p) => p.you)}
          ai={aiSide === "a"}
          hasMods={hasMods}
          onPick={pick}
        />
        <TeamColumn
          side="b"
          title={factionNames.b}
          factionId={factionIds?.b}
          players={sideB}
          pickedId={pickedId}
          youHere={sideB.some((p) => p.you)}
          ai={aiSide === "b"}
          hasMods={hasMods}
          onPick={pick}
        />
      </div>

      {observers.length > 0 && (
        <div className="rs-obs">
          <div className="rs-obs-hd">Observers · {observers.length}</div>
          <div className="rs-obs-rows">
            {observers.map((player) => (
              <button
                key={player.id}
                type="button"
                className={`rs-r${player.you ? " is-you" : ""}${pickedId === player.id ? " is-pick" : ""}`}
                onMouseEnter={playHoverSound}
                onClick={(event) => pick(player, event)}
              >
                <span className="rs-nmz">
                  {player.name}
                  {player.host ? <em>Host</em> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="rs-strip">
        <div className="rs-strip-lb">Lobby</div>
        <div className="rs-strip-c">
          <b>{players.length}</b>
          <span>Players</span>
        </div>
        {hasMods ? (
          <div className="rs-strip-c">
            <b>
              {synced} <small>/ {syncing.length}</small>
            </b>
            <span>Mods synced</span>
          </div>
        ) : null}
      </div>

      {picked && !banTarget && (
        <HostMenu
          player={picked}
          position={menuPos}
          factionNames={factionNames}
          fullSides={fullSides}
          aiSide={aiSide}
          error={menuError}
          onSetSide={onSetSide && ((side) => void run(() => onSetSide(picked.id, side)))}
          onKick={() => void run(() => onKick(picked.id))}
          onBan={() => setBanId(picked.id)}
        />
      )}

      {banTarget && (
        <BfDialog
          aur="Ban player"
          title={
            <>
              Ban <span className="rs-bad">{banTarget.name}</span>?
            </>
          }
          size="narrow"
          onCancel={() => setBanId(null)}
        >
          <div className="bf-dlg-acts">
            <BfButton
              kind="bad"
              onClick={() => {
                const target = banTarget.id;
                setBanId(null);
                void run(() => onBan(target));
              }}
            >
              Ban player
            </BfButton>
            <BfButton onClick={() => setBanId(null)}>Cancel</BfButton>
          </div>
        </BfDialog>
      )}
    </div>
  );
}

type HostMenuProps = {
  player: LobbyRosterRow;
  position: { left: number; top: number; caret: "left" | "right" };
  factionNames: { a: string; b: string };
  fullSides: Record<Side, boolean>;
  aiSide: Side | null;
  error: string | null;
  /** Absent when the host may not move players. */
  onSetSide?: (side: Side | null) => void;
  onKick: () => void;
  onBan: () => void;
};

// Host menu beside a roster row: move to a side or observers, kick, ban, and the last refusal.
function HostMenu({ player, position, factionNames, fullSides, aiSide, error, onSetSide, onKick, onBan }: HostMenuProps) {
  const observing = player.role === "observer";
  return (
    <div className={`rs-menu rs-menu--${position.caret}`} role="menu" style={{ left: position.left, top: position.top }}>
      <div className="rs-mh">
        Player · <b>{player.name}</b>
      </div>
      {error ? <div className="rs-merr" role="alert">{error}</div> : null}
      {onSetSide &&
        SIDES.filter((side) => side !== aiSide).map((side) => {
          const current = !observing && player.side === side;
          return (
            <MenuItem
              key={side}
              title={`Assign side ${SidePresentation.instance.mark(side)}`}
              detail={current ? "Current side" : fullSides[side] ? "Side is full" : factionNames[side]}
              disabled={current || fullSides[side]}
              onPick={() => onSetSide(side)}
            />
          );
        })}
      {onSetSide && (
        <MenuItem
          title="Move to observers"
          detail={observing ? "Already observing" : "Watches only. Cannot pick a side."}
          disabled={observing}
          onPick={() => onSetSide(null)}
        />
      )}
      <MenuItem title="Kick" detail="Remove now. They can join again." onPick={onKick} />
      <MenuItem title="Ban" detail="Remove and block from this campaign." bad onPick={onBan} />
    </div>
  );
}

type MenuItemProps = { title: string; detail: string; disabled?: boolean; bad?: boolean; onPick: () => void };

// One host menu row: an action name over a short detail line.
function MenuItem({ title, detail, disabled = false, bad = false, onPick }: MenuItemProps) {
  return (
    <button
      type="button"
      className={`rs-mi${bad ? " rs-mi--bad" : ""}`}
      disabled={disabled}
      onMouseEnter={disabled ? undefined : playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onPick();
      }}
    >
      <b>{title}</b>
      <small>{detail}</small>
    </button>
  );
}

type TeamColumnProps = {
  side: Side;
  title: string;
  factionId?: string;
  players: LobbyRosterRow[];
  pickedId: string | null;
  youHere: boolean;
  /** The AI plays this side. */
  ai: boolean;
  /** True when the campaign has mods, so the Mods column shows. */
  hasMods: boolean;
  onPick: (player: LobbyRosterRow, event: MouseEvent<HTMLButtonElement>) => void;
};

// One faction column of scoreboard lines.
function TeamColumn({
  side,
  title,
  factionId,
  players,
  pickedId,
  youHere,
  ai,
  hasMods,
  onPick,
}: TeamColumnProps) {
  const css = SidePresentation.instance.cssSuffix(side);
  return (
    <div className={`rs-col${youHere ? " is-me" : ""} rs-col--${css}`}>
      <div className="rs-hd">
        {factionId ? (
          <span className="rs-em" aria-hidden="true">
            <FactionEmblem factionId={factionId} size={44} />
          </span>
        ) : null}
        <h2>{title}</h2>
        {hasMods ? <span className="rs-lab">Mods</span> : null}
      </div>
      <div className="rs-rows">
        {players.length === 0 ? (
          <div className="rs-empty">{ai ? "AI" : "No players"}</div>
        ) : (
          players.map((player, i) => (
            <button
              key={player.id}
              type="button"
              className={`rs-r${player.you ? " is-you" : ""}${pickedId === player.id ? " is-pick" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={(event) => onPick(player, event)}
            >
              <span className="rs-n">{i + 1}</span>
              <span className="rs-nmz">
                {player.name}
                {player.host ? <em>Host</em> : null}
              </span>
              {hasMods ? <SyncCell player={player} /> : null}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

// A seat's Mods cell: Synced, or its percent in amber while it still syncs.
function SyncCell({ player }: { player: LobbyRosterRow }) {
  const synced = player.sync?.synced ?? true;
  return <span className={`rs-c${synced ? "" : " is-go"}`}>{synced ? "Synced" : `${player.sync?.pct ?? 0}%`}</span>;
}

const MENU_W = 330;
const MENU_GAP = 14;

// Places the kick/ban menu beside a roster row, in stage pixels.
function menuBesideRow(frame: HTMLElement, row: HTMLElement) {
  const frameRect = frame.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const scale = frameRect.width / 1920;
  const rowLeft = (rowRect.left - frameRect.left) / scale;
  const rowRight = (rowRect.right - frameRect.left) / scale;
  const rowTop = (rowRect.top - frameRect.top) / scale;
  const right = rowRight + MENU_GAP;
  if (right + MENU_W <= 1880) {
    return { left: right, top: rowTop - 8, caret: "left" as const };
  }
  return { left: rowLeft - MENU_W - MENU_GAP, top: rowTop - 8, caret: "right" as const };
}
