// Galactic Conquest boot loading screen while Kyber initializes.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BfButton } from "../ui/BfDialog";
import { playClickSound, playHoverSound } from "../ui/sounds";
import { useStageUnderlay } from "../StageViewport";
import "../ui/menuMotion.css";
import "./BootScreen.css";
import { gameAsset } from "../ui/gameAssets";

const endorMovie = gameAsset("menu/boot-background.webm");
const endorPoster = gameAsset("menu/boot-background.jpg");

export type BootScreenStatus = "checking" | "signing-in" | "hosting" | "error";

const STATUS_COPY: Record<"checking" | "signing-in" | "hosting", string> = {
  hosting: "Starting your campaign server.",
  checking: "Checking the Kyber CLI.",
  "signing-in": "Signing in to EA and Kyber.",
};

const FLAVOR = "Conquer worlds. Win the galaxy.";

const MARK_WIDTHS = [16, 26, 36, 46, 56, 66];

// How long sign-in runs before Restart sign-in shows, so a normal sign-in never offers it.
const RESTART_DELAY_MS = 10_000;

type BootScreenProps = {
  status: BootScreenStatus;
  errorMessage?: string;
  /** Changes with every sign-in attempt, so the Restart sign-in delay starts over. */
  signInRun?: number;
  onRestartSignIn?: () => void;
  /** Shown as Try again under the error; absent when retrying cannot help. */
  onRetry?: () => void;
};

// Renders the BF II–style loader with live Kyber status copy.
export function BootScreen({ status, errorMessage, signInRun, onRestartSignIn, onRetry }: BootScreenProps) {
  const isError = status === "error";
  const canRestart = useRestartDelay(status === "signing-in" && !!onRestartSignIn, signInRun);
  const underlay = useStageUnderlay();

  return (
    <div className={`boot-frame${isError ? " is-error" : ""}`}>
      {underlay && createPortal(<BootMovie />, underlay)}
      <div className="boot-copy menu-enter-fade">
        <div className="boot-aur">Galactic Conquest</div>
        <h1>Galactic Conquest</h1>
        {!isError && <div className="boot-sub">Remastered</div>}
        {isError ? (
          <>
            <p className="boot-body boot-body--error">{errorMessage}</p>
            {onRetry && (
              <div className="boot-acts">
                <BfButton kind="hot" onClick={onRetry}>
                  Try again
                </BfButton>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="boot-status">{STATUS_COPY[status]}</p>
            <p className="boot-body">{FLAVOR}</p>
            {canRestart && (
              <button
                type="button"
                className="boot-restart menu-enter-fade"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  onRestartSignIn?.();
                }}
              >
                Restart sign-in
              </button>
            )}
          </>
        )}
      </div>
      <div className="boot-mark" aria-hidden="true">
        {MARK_WIDTHS.map((width) => (
          <i key={width} style={{ width }} />
        ))}
      </div>
    </div>
  );
}

// The looping Endor movie; rendered into the stage underlay, outside the stage's scale transform.
function BootMovie() {
  return (
    <video
      className="boot-movie"
      src={endorMovie}
      poster={endorPoster}
      autoPlay
      muted
      loop
      playsInline
      aria-hidden="true"
    />
  );
}

// True once `active` has held for RESTART_DELAY_MS within the same sign-in run.
function useRestartDelay(active: boolean, run: number | undefined): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!active) return;
    const timer = window.setTimeout(() => setReady(true), RESTART_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [active, run]);
  return ready;
}
