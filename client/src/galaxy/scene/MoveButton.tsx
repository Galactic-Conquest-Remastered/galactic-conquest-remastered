// DOM overlays pinned to a hull or planet (plan tag above a hull, Move/Hold below a planet), positioned each frame by an in-canvas tracker.
import type { CSSProperties, RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { Vector3 } from "three";
import type { FleetPlanRow } from "./FleetPlan.js";
import { cameraZoom, labelFade, labelZoomScale, shipUiZoomScale } from "../sceneShared";
import { RouteIcon, StarIcon, UsersIcon } from "../../ui/icons";
import { playClickSound, playHoverSound } from "../../ui/sounds";

const TMP = new Vector3();
const EDGE = new Vector3();
const UP = new Vector3();

export type AnchorPlacement = "above" | "below" | "left" | "right";

type AnchorTrackerProps = {
  elRef: RefObject<HTMLElement | null>;
  /** World center of the thing the tag points at (hull center or planet center). */
  x: number;
  y: number;
  z: number;
  /** World half size, so the tag clears the hull or planet silhouette on screen. */
  extent: number;
  placement: AnchorPlacement;
};

// In-canvas: projects a hull or planet to screen space and pins the DOM element just outside its silhouette.
export function AnchorTracker({ elRef, x, y, z, extent, placement }: AnchorTrackerProps) {
  useFrame(({ camera, size }) => {
    const el = elRef.current;
    if (!el) return;
    TMP.set(x, y, z).project(camera);
    const px = (TMP.x * 0.5 + 0.5) * size.width;
    const py = (-TMP.y * 0.5 + 0.5) * size.height;
    // Screen radius of the silhouette: project a point one extent up the camera's own up axis.
    UP.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(extent);
    EDGE.set(x, y, z).add(UP).project(camera);
    const rim = Math.abs(py - (-EDGE.y * 0.5 + 0.5) * size.height);
    const s = labelZoomScale(cameraZoom.dist);
    // Ship tag and Move/Cancel share one factor so they always match in size.
    const ship = shipUiZoomScale(cameraZoom.dist);
    if (el.classList.contains("gx-fleet-badge")) {
      // Full tag fades out with the planet names; the far diamond stays.
      const fade = labelFade(cameraZoom.dist);
      el.style.setProperty("--badge-full", fade.toFixed(3));
      el.style.setProperty("--badge-full-scale", ship.toFixed(3));
      el.style.setProperty("--badge-far-scale", (0.9 + (1 - fade) * 0.3).toFixed(3));
    }
    if (placement === "above") {
      el.style.transformOrigin = "50% 100%";
      el.style.transform = `translate(${px}px, ${py - rim - 3}px) translate(-50%, -100%)`;
    } else if (placement === "below") {
      // Move/Cancel fades out with the plan tag; once gone it stops taking clicks.
      const fade = labelFade(cameraZoom.dist);
      el.style.opacity = fade.toFixed(3);
      el.style.pointerEvents = fade < 0.05 ? "none" : "";
      el.style.transformOrigin = "50% 0";
      el.style.transform = `translate(${px}px, ${py + rim + 4 * ship}px) translate(-50%, 0) scale(${ship})`;
    } else if (placement === "left") {
      el.style.transformOrigin = "100% 50%";
      el.style.transform = `translate(${px - rim - 12 * s}px, ${py}px) translate(-100%, -50%) scale(${s})`;
    } else {
      // Under the planet name, which sits to the right of the rim.
      el.style.transformOrigin = "0 0";
      el.style.transform = `translate(${px + rim * 1.2}px, ${py + 22 * s}px) scale(${s})`;
    }
    el.style.visibility = TMP.z > 1 ? "hidden" : "visible";
  });
  return null;
}

type DestinationBlockProps = {
  elRef: RefObject<HTMLDivElement | null>;
  reason: string;
};

/** Hairline note under the name of a planet that cannot be a destination. */
export function DestinationBlockView({ elRef, reason }: DestinationBlockProps) {
  return (
    <div ref={elRef} className="gx-dest-block" style={{ visibility: "hidden" }}>
      {reason}
    </div>
  );
}

type MoveButtonViewProps = {
  elRef: RefObject<HTMLDivElement | null>;
  onMove: () => void;
  /** Shown beside Move when the selected fleet already holds a move order; clears that order. */
  onCancel?: () => void;
  /** The fleet has no orders yet: Move takes the amber attention look, matching the Needs orders tag. */
  needsOrders?: boolean;
};

// Outside the canvas: Move action for the selected fleet, plus Cancel when it already has a move order.
export function MoveButtonView({ elRef, onMove, onCancel, needsOrders = false }: MoveButtonViewProps) {
  return (
    <div
      ref={elRef}
      className={`gx-fleet-actions${needsOrders ? " gx-fleet-actions--needs" : ""}`}
      style={{ visibility: "hidden" }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="gx-fa gx-fa--move"
        onMouseEnter={playHoverSound}
        onClick={(e) => {
          e.stopPropagation();
          playClickSound("soft");
          onMove();
        }}
      >
        <RouteIcon size={14} />
        Move
      </button>
      {onCancel ? (
        <button
          type="button"
          className="gx-fa gx-fa--cancel"
          onMouseEnter={playHoverSound}
          onClick={(e) => {
            e.stopPropagation();
            playClickSound("soft");
            onCancel();
          }}
        >
          Cancel
        </button>
      ) : null}
    </div>
  );
}

/** Hidden-until-tracked overlay style that carries the diamond's faction color. */
function shipHexStyle(hex: string | undefined): CSSProperties {
  return hex ? ({ visibility: "hidden", "--ship-hex": hex } as CSSProperties) : { visibility: "hidden" };
}

/** The tag row that stays on a ship for as long as its side holds the comeback bonus. */
function ComebackRow() {
  return (
    <div className="gx-plan gx-plan--comeback">
      <i className="gx-plan-ico" aria-hidden="true">
        <StarIcon size={14} />
      </i>
      <span>Comeback bonus</span>
    </div>
  );
}

/** Faction-colored diamond over a hull that has no plan tag, with the comeback tag while its side holds the bonus. */
export function ShipDiamondView({ elRef, hex, comeback = false }: { elRef: RefObject<HTMLDivElement | null>; hex: string; comeback?: boolean }) {
  return (
    <div ref={elRef} className="gx-fleet-badge gx-fleet-badge--bare" style={shipHexStyle(hex)}>
      {comeback ? (
        <div className="gx-fleet-badge-full">
          <div className="gx-tag">
            <ComebackRow />
          </div>
          <i className="gx-fleet-badge-tip" aria-hidden="true" />
        </div>
      ) : null}
      <i className="gx-fleet-badge-far" aria-hidden="true" />
    </div>
  );
}

type PurchaseFleetBadgeViewProps = {
  elRef: RefObject<HTMLDivElement | null>;
  /** The ship came back after the side lost its last one. */
  respawned?: boolean;
  /** The beat announces the side's new comeback bonus. */
  comeback?: boolean;
  /** Turns left, for a ship still waiting to respawn; 0 when no world is free. */
  waiting?: number;
};

// Floating tag shown over a newly bought, respawned or still-waiting fleet, or a ship announcing a comeback bonus, during turn
// resolution (matches the mover tag style); a comeback on a respawn adds a pipe-divided "+ Comeback bonus" cell.
export function PurchaseFleetBadgeView({ elRef, respawned = false, comeback = false, waiting }: PurchaseFleetBadgeViewProps) {
  const alone = comeback && !respawned;
  const label =
    waiting != null
      ? waiting === 0 ? "Waiting for a free world" : `${waiting} ${waiting === 1 ? "turn" : "turns"} until respawn`
      : alone ? "Comeback bonus" : respawned ? "Ship respawned" : "Purchased new fleet";
  return (
    <div ref={elRef} className="gx-fleet-badge gx-fleet-badge--mover" style={{ visibility: "hidden" }}>
      <div className="gx-fleet-badge-full">
        <div className="gx-tag">
          <div className="gx-plan gx-plan--lead">
            <i className="gx-plan-ico" aria-hidden="true">
              {alone ? <StarIcon size={14} /> : <RouteIcon size={14} />}
            </i>
            <span>{label}</span>
            {comeback && respawned ? <em className="gx-fleet-badge-count gx-comeback-cell">+ Comeback bonus</em> : null}
          </div>
        </div>
        <i className="gx-fleet-badge-tip" aria-hidden="true" />
      </div>
      <i className="gx-fleet-badge-far" aria-hidden="true" />
    </div>
  );
}

type FleetBadgeViewProps = {
  elRef: RefObject<HTMLDivElement | null>;
  /** Plan rows, commander first; empty means the fleet needs orders. */
  rows: FleetPlanRow[];
  /** Count only, for a hull that is not the selected ship. */
  compact?: boolean;
  /** This viewer's vote sits on this hull. */
  yours?: boolean;
  /** This hull holds the side's one move or hold. */
  holdsMove?: boolean;
  /** Vote target to mark on the focused ship's rows. */
  yourTarget?: string | null;
  /** The ship's side holds the comeback bonus. */
  comeback?: boolean;
  /** Faction color of the diamond when this is not the target ship. */
  hex?: string;
};

/** True when this plan row is the viewer's destination. */
function rowIsYours(row: FleetPlanRow, yourTarget: string | null): boolean {
  if (!yourTarget) return false;
  return row.id.endsWith(`:${yourTarget}`);
}

// Outside the canvas: one hairline plan tag over a hull (votes above, commander order nearest the hull), a stem and a diamond.
export function FleetBadgeView({
  elRef,
  rows,
  compact = false,
  yours = false,
  holdsMove = false,
  yourTarget = null,
  comeback = false,
  hex,
}: FleetBadgeViewProps) {
  const ordered = [...rows].sort((a, b) => Number(a.lead) - Number(b.lead));
  const classes = [
    "gx-fleet-badge",
    rows.length === 0 ? "gx-fleet-badge--needs" : "",
    compact ? "gx-fleet-badge--compact" : "",
    yours ? "gx-fleet-badge--yours" : "",
    holdsMove ? "gx-fleet-badge--mover" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div ref={elRef} className={classes} style={shipHexStyle(hex)}>
      <div className="gx-fleet-badge-full">
        <div className="gx-tag">
          {comeback ? <ComebackRow /> : null}
          {rows.length === 0 ? (
            <div className="gx-plan gx-plan--needs">
              <span>Needs orders</span>
            </div>
          ) : null}
          {ordered.map((row) => (
            <div
              key={row.id}
              className={`gx-plan gx-plan--${row.lead ? "lead" : "vote"} gx-plan--${row.kind}${rowIsYours(row, yourTarget) ? " is-yours" : ""}`}
            >
              <i className="gx-plan-ico" aria-hidden="true">
                <RouteIcon size={14} />
              </i>
              <span>{row.label}</span>
              {row.count !== null ? (
                <em className="gx-fleet-badge-count" aria-label={compact ? `${row.count} votes` : `${row.count} of ${row.voters}`}>
                  <UsersIcon />
                  {compact ? row.count : `${row.count}/${row.voters}`}
                </em>
              ) : null}
            </div>
          ))}
        </div>
        <i className="gx-fleet-badge-tip" aria-hidden="true" />
      </div>
      <i className="gx-fleet-badge-far" aria-hidden="true" />
    </div>
  );
}
