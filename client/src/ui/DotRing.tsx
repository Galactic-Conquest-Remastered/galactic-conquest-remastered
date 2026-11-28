// BF II dotted loading ring, shared by the match start bar and the loading dialog.
import type { ReactNode } from "react";
import "./DotRing.css";

const DOTS = 24;

// Renders the pulsing dot circle with optional content in its center.
export function DotRing({ children }: { children?: ReactNode }) {
  return (
    <div className="ms-ring">
      {Array.from({ length: DOTS }, (_, i) => (
        <i key={i} className="ms-dot" style={{ ["--i" as string]: i }} aria-hidden="true" />
      ))}
      {children}
    </div>
  );
}
