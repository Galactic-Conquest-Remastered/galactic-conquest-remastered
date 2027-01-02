// Compact chip under the tab bar while Kyber is starting or a match is live.
import type { BattleStatusView } from "../model/types.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";

export type BattleJoinKind = "idle" | "waiting" | "joining" | "joined" | "error";

/** Join hook snapshot the HUD renders. Wired by the overlay, not the component. */
export type BattleJoinProp = {
  state: { kind: BattleJoinKind; message?: string };
  onJoin: () => void;
};

const RING = 8;

export type BattleSurrenderProp = {
  onSurrender: () => void;
};

/** Dev cheat: wins the live battle at once. */
export type BattleWinProp = {
  onWin: () => void;
};

/** Host-only retry of a battle server that failed to start. */
export type BattleRetryProp = {
  onRetry: () => void;
};

type Props = {
  status: BattleStatusView;
  join?: BattleJoinProp;
  surrender?: BattleSurrenderProp;
  win?: BattleWinProp;
  retry?: BattleRetryProp;
};

// Button copy for the viewer's join hook state.
function joinLabel(kind: BattleJoinProp["state"]["kind"]): string {
  if (kind === "joining") return "Joining";
  if (kind === "waiting") return "Waiting";
  if (kind === "joined") return "Rejoin";
  if (kind === "error") return "Retry";
  return "Join";
}

// Starting pulse or in-progress line, plus Join, the host's Retry, Surrender, and the dev cheat's Win.
export function BattleLiveBanner({ status, join, surrender, win, retry }: Props) {
  const starting = status.kind === "starting";
  const failed = status.kind === "failed";
  const title = failed
    ? "Kyber server failed"
    : starting
      ? "Starting Kyber server"
      : "Match in progress";
  const showJoin = status.kind === "ready" && status.viewerParticipates;
  const joinKind = join?.state.kind ?? "idle";
  const joinBusy = joinKind === "joining" || joinKind === "waiting";
  const showRetry = failed && retry !== undefined;

  return (
    <div className="bt-slot">
      <div className="bt-banner menu-enter-fade gx-hit" role="status" aria-live="polite">
        {starting ? (
          <span className="bt-ring" aria-hidden="true">
            {Array.from({ length: RING }, (_, i) => (
              <i key={i} style={{ ["--i" as string]: i }} />
            ))}
          </span>
        ) : null}
        <div className="bt-copy">
          <b>{title}</b>
          {status.label ? <small>{status.label}</small> : null}
          {failed && status.kyberError ? (
            <small className="bt-err" role="alert">{status.kyberError}</small>
          ) : null}
          {joinKind === "error" && join?.state.message ? (
            <small className="bt-err" role="alert">
              {join.state.message}
            </small>
          ) : null}
        </div>
        {showJoin || showRetry || surrender || win ? (
          <div className="bt-actions">
            {showRetry ? (
              <button
                type="button"
                className="bt-join"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  retry?.onRetry();
                }}
              >
                Retry
              </button>
            ) : null}
            {showJoin ? (
              <button
                type="button"
                className="bt-join"
                disabled={joinBusy}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  join?.onJoin();
                }}
              >
                {joinLabel(joinKind)}
              </button>
            ) : null}
            {surrender ? (
              <button
                type="button"
                className="bt-surrender"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  surrender.onSurrender();
                }}
              >
                Surrender
              </button>
            ) : null}
            {win ? (
              <button
                type="button"
                className="bt-win"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  win.onWin();
                }}
              >
                Win
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
