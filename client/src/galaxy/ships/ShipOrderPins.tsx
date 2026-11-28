// Map pins for an open ship pledge and for each hull that already has an order.
import type { RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { Vector3 } from "three";
import type { Side } from "../galaxyData";
import { cameraZoom, labelZoomScale } from "../sceneShared";
import "./ships.css";

export type ShipPin = {
  key: string;
  x: number;
  /** World height of the planet center the pin hangs from. */
  y: number;
  z: number;
  /** World half size of that planet, so the pin clears its rim. */
  extent: number;
  label: string;
  detail: string;
  planetId?: string;
  fleet?: { side: Side; fleetId: string };
};

const TMP = new Vector3();
const EDGE = new Vector3();
const UP = new Vector3();

// In-canvas: projects each pin to just below its planet's rim and positions its DOM node.
export function ShipPinTracker({ pins, layerRef }: { pins: ShipPin[]; layerRef: RefObject<HTMLDivElement | null> }) {
  useFrame(({ camera, size }) => {
    const layer = layerRef.current;
    if (!layer) return;
    const s = labelZoomScale(cameraZoom.dist);
    UP.setFromMatrixColumn(camera.matrixWorld, 1);
    for (const pin of pins) {
      const el = layer.querySelector<HTMLElement>(`[data-pin="${pin.key}"]`);
      if (!el) continue;
      TMP.set(pin.x, pin.y, pin.z).project(camera);
      const px = (TMP.x * 0.5 + 0.5) * size.width;
      const py = (-TMP.y * 0.5 + 0.5) * size.height;
      EDGE.set(pin.x, pin.y, pin.z).addScaledVector(UP, pin.extent).project(camera);
      const rim = Math.abs(py - (-EDGE.y * 0.5 + 0.5) * size.height);
      el.style.transform = `translate(${px}px, ${py + rim + 4 * s}px) translate(-50%, 0) scale(${s})`;
      el.style.visibility = TMP.z > 1 ? "hidden" : "visible";
    }
  });
  return null;
}

// Outside the canvas: one clickable hairline tag per pin.
export function ShipPinLayer({
  pins,
  layerRef,
  onPick,
}: {
  pins: ShipPin[];
  layerRef: RefObject<HTMLDivElement | null>;
  onPick: (pin: ShipPin) => void;
}) {
  return (
    <div ref={layerRef} className="gx-pins">
      {pins.map((pin) => (
        <button
          key={pin.key}
          type="button"
          data-pin={pin.key}
          className={pin.key.startsWith("yard:") ? "gx-pin gx-pin--yard" : "gx-pin"}
          style={{ visibility: "hidden" }}
          onClick={() => onPick(pin)}
        >
          <i aria-hidden="true" />
          <span>{pin.label}</span>
          {pin.detail ? <b>{pin.detail}</b> : null}
        </button>
      ))}
    </div>
  );
}
