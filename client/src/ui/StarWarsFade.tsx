// Soft left-to-right wipe that covers the lobby, then reveals the map.
import type { AnimationEvent } from "react";
import "./StarWarsFade.css";

export type StarWarsFadeMode = "cover" | "hold" | "reveal";

type StarWarsFadeProps = {
  mode: StarWarsFadeMode;
  onCovered: () => void;
  onRevealed: () => void;
};

/** Full-screen wipe. Hold keeps the frame black between cover and reveal. */
export function StarWarsFade({ mode, onCovered, onRevealed }: StarWarsFadeProps) {
  function onAnimationEnd(event: AnimationEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    const name = event.animationName;
    if (name === "sw-cover" || name === "sw-cover-soft") onCovered();
    if (name === "sw-reveal" || name === "sw-reveal-soft") onRevealed();
  }

  return (
    <div
      className={`sw-fade${mode === "reveal" ? " is-reveal" : ""}`}
      onAnimationEnd={onAnimationEnd}
      aria-hidden="true"
    />
  );
}
