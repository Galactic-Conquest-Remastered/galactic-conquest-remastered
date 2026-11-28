// Map editor hooks inside the galaxy canvas: ground picking, planet dragging, placement ring, link beam, 3D thumbnails.
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  Line,
  LineBasicMaterial,
  Mesh,
  Plane,
  Raycaster,
  Vector2,
  Vector3,
} from "three";
import { planetById, type GalaxyState } from "./galaxyData";
import { ensurePlanetThumbnails } from "./planets/planetThumbnails";
import { visualRadius } from "./sceneShared";

export type GalaxyEditorTool = "select" | "add" | "link" | "paint";

/** A drag rectangle in pixels, relative to the canvas. */
export type EditorBox = { x0: number; y0: number; x1: number; y1: number };

export type GalaxyEditorHooks = {
  tool: GalaxyEditorTool;
  /** Planet the link beam starts from. */
  linkFromId: string | null;
  /** Scene radius of the placement ring while adding. */
  ghostRadius: number;
  /** Empty ground clicked in Add mode (scene units). */
  onGround: (x: number, z: number) => void;
  /** Planet is being dragged in Select mode (scene units). */
  onDragPlanet: (id: string, x: number, z: number) => void;
  /** Paint mode: the rectangle being dragged, or null when it ends. */
  onBoxChange?: (box: EditorBox | null) => void;
  /** Paint mode: ids of the planets inside the finished rectangle. */
  onBoxSelect?: (ids: string[]) => void;
};

const GROUND = new Plane(new Vector3(0, 1, 0), 0);
const AMBER = "#ffce16";
const CLICK_SLOP = 4;

// Wires editor pointer input to the ground plane, isolates drags from CameraRig, and draws the ring and link beam.
export function EditorLayer({
  editor,
  hoveredId,
  selectedId,
  planetHoverRef,
  suppressMissRef,
  state,
}: {
  editor: GalaxyEditorHooks;
  hoveredId: string | null;
  /** Only the already-selected planet can be dragged; the first press on a planet just selects it. */
  selectedId: string | null;
  planetHoverRef: RefObject<string | null>;
  suppressMissRef: RefObject<boolean>;
  state: GalaxyState;
}) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const hoverRef = useRef(hoveredId);
  hoverRef.current = hoveredId;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const stateRef = useRef(state);
  stateRef.current = state;
  const cursor = useRef(new Vector3());
  const hasCursor = useRef(false);
  const ringRef = useRef<Mesh>(null);
  const press = useRef<{ x: number; y: number; id: string | null; draggable: boolean; pointerId: number } | null>(null);
  const dragging = useRef(false);
  const boxStart = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const ray = useMemo(() => new Raycaster(), []);
  const ndc = useMemo(() => new Vector2(), []);

  useEffect(() => {
    ensurePlanetThumbnails(gl);
  }, [gl]);

  const beam = useMemo(() => {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(6), 3));
    const mat = new LineBasicMaterial({
      color: AMBER,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      toneMapped: false,
    });
    const line = new Line(geo, mat);
    line.frustumCulled = false;
    line.renderOrder = 20;
    line.visible = false;
    return line;
  }, []);

  // Frees the link beam's geometry and material on unmount.
  useEffect(
    () => () => {
      beam.geometry.dispose();
      (beam.material as LineBasicMaterial).dispose();
    },
    [beam],
  );

  useEffect(() => {
    const el = gl.domElement;

    // Projects a pointer event onto the y=0 map plane.
    const toGround = (e: PointerEvent): boolean => {
      const rect = el.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      return ray.ray.intersectPlane(GROUND, cursor.current) !== null;
    };

    // Finds a planet under the ground cursor if R3F hover has not caught up yet.
    const pickNearestPlanet = (gx: number, gz: number): string | null => {
      let bestId: string | null = null;
      let bestDist = Infinity;
      for (const p of stateRef.current.planets) {
        const hitR = Math.max(visualRadius(p) * 2.2, 0.75);
        const d = Math.hypot(p.x - gx, p.z - gz);
        if (d <= hitR && d < bestDist) {
          bestDist = d;
          bestId = p.id;
        }
      }
      return bestId;
    };

    // Pointer position relative to the canvas, for the paint rectangle.
    const local = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    // Ids of the planets whose centers project inside the box.
    const planetsInBox = (box: EditorBox): string[] => {
      const rect = el.getBoundingClientRect();
      const probe = new Vector3();
      const ids: string[] = [];
      for (const p of stateRef.current.planets) {
        probe.set(p.x, p.y ?? 0, p.z).project(camera);
        if (probe.z > 1) continue;
        const px = ((probe.x + 1) / 2) * rect.width;
        const py = ((1 - probe.y) / 2) * rect.height;
        if (px >= Math.min(box.x0, box.x1) && px <= Math.max(box.x0, box.x1) && py >= Math.min(box.y0, box.y1) && py <= Math.max(box.y0, box.y1)) {
          ids.push(p.id);
        }
      }
      return ids;
    };

    // Nearest planet under a pointer event, for a paint click without a drag.
    const pickNearestPlanetAt = (e: PointerEvent): string | null =>
      toGround(e) ? pickNearestPlanet(cursor.current.x, cursor.current.z) : null;

    // Capture-phase pointerdown so CameraRig never arms a pan when dragging a planet or a paint box.
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (editorRef.current.tool === "paint") {
        const at = local(e);
        boxStart.current = { ...at, pointerId: e.pointerId };
        el.setPointerCapture(e.pointerId);
        suppressMissRef.current = true;
        e.stopImmediatePropagation();
        return;
      }
      const hitGround = toGround(e);
      hasCursor.current = hitGround;
      const hitId = hoverRef.current ?? planetHoverRef.current ?? (hitGround ? pickNearestPlanet(cursor.current.x, cursor.current.z) : null);
      press.current = { x: e.clientX, y: e.clientY, id: hitId, draggable: hitId !== null && hitId === selectedRef.current, pointerId: e.pointerId };
      dragging.current = false;
      if (hitId) {
        planetHoverRef.current = hitId;
      }
    };

    // Tracks the cursor and drags the pressed planet, if it was already selected, without moving the camera.
    const onMove = (e: PointerEvent) => {
      const start = boxStart.current;
      if (start) {
        const at = local(e);
        e.stopImmediatePropagation();
        editorRef.current.onBoxChange?.({ x0: start.x, y0: start.y, x1: at.x, y1: at.y });
        return;
      }
      hasCursor.current = toGround(e);
      const p = press.current;
      if (!p || !p.id || !p.draggable || editorRef.current.tool !== "select" || !hasCursor.current) return;
      if (!dragging.current && Math.hypot(e.clientX - p.x, e.clientY - p.y) < CLICK_SLOP) return;
      if (!dragging.current) {
        dragging.current = true;
        suppressMissRef.current = true;
        el.setPointerCapture(p.pointerId);
      }
      planetHoverRef.current = p.id;
      e.stopImmediatePropagation();
      editorRef.current.onDragPlanet(p.id, cursor.current.x, cursor.current.z);
    };

    // Releases a planet drag or places a world on an Add-mode ground click.
    const onUp = (e: PointerEvent) => {
      const start = boxStart.current;
      if (start) {
        boxStart.current = null;
        if (el.hasPointerCapture(start.pointerId)) el.releasePointerCapture(start.pointerId);
        e.stopImmediatePropagation();
        const at = local(e);
        editorRef.current.onBoxChange?.(null);
        if (e.type === "pointerup") {
          const box = { x0: start.x, y0: start.y, x1: at.x, y1: at.y };
          // A bare click (no drag) paints the one world under the cursor.
          const click = Math.hypot(at.x - start.x, at.y - start.y) < CLICK_SLOP;
          const hit = click ? [pickNearestPlanetAt(e)].filter((id): id is string => id !== null) : planetsInBox(box);
          editorRef.current.onBoxSelect?.(hit);
        }
        window.setTimeout(() => {
          suppressMissRef.current = false;
        }, 60);
        return;
      }
      const p = press.current;
      const wasDragging = dragging.current;
      press.current = null;
      dragging.current = false;
      if (p && el.hasPointerCapture(p.pointerId)) {
        el.releasePointerCapture(p.pointerId);
      }
      if (wasDragging) {
        planetHoverRef.current = hoverRef.current;
        e.stopImmediatePropagation();
        window.setTimeout(() => {
          suppressMissRef.current = false;
        }, 60);
        return;
      }
      if (!p || e.button !== 0) return;
      if (editorRef.current.tool !== "add" || p.id || hoverRef.current) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) >= CLICK_SLOP) return;
      if (!toGround(e)) return;
      suppressMissRef.current = true;
      editorRef.current.onGround(cursor.current.x, cursor.current.z);
      window.setTimeout(() => {
        suppressMissRef.current = false;
      }, 60);
    };

    // Hides the ring when the cursor leaves the canvas.
    const onLeave = () => {
      hasCursor.current = false;
    };

    el.addEventListener("pointerdown", onDown, { capture: true });
    el.addEventListener("pointermove", onMove, { capture: true });
    el.addEventListener("pointerup", onUp, { capture: true });
    el.addEventListener("pointercancel", onUp, { capture: true });
    el.addEventListener("pointerleave", onLeave);
    return () => {
      el.removeEventListener("pointerdown", onDown, { capture: true });
      el.removeEventListener("pointermove", onMove, { capture: true });
      el.removeEventListener("pointerup", onUp, { capture: true });
      el.removeEventListener("pointercancel", onUp, { capture: true });
      el.removeEventListener("pointerleave", onLeave);
    };
  }, [camera, gl, ndc, planetHoverRef, ray, suppressMissRef]);

  useFrame(() => {
    const ed = editorRef.current;
    const ring = ringRef.current;
    if (ring) {
      const show = ed.tool === "add" && hasCursor.current && !hoverRef.current;
      ring.visible = show;
      if (show) {
        ring.position.set(cursor.current.x, 0.05, cursor.current.z);
        ring.scale.setScalar(Math.max(0.3, ed.ghostRadius));
      }
    }
    const from = ed.linkFromId ? planetById(state, ed.linkFromId) : undefined;
    const showBeam = ed.tool === "link" && !!from && hasCursor.current;
    beam.visible = showBeam;
    if (showBeam && from) {
      const target = hoverRef.current ? planetById(state, hoverRef.current) : undefined;
      const attr = beam.geometry.getAttribute("position") as BufferAttribute;
      attr.setXYZ(0, from.x, 0.1, from.z);
      attr.setXYZ(1, target?.x ?? cursor.current.x, 0.1, target?.z ?? cursor.current.z);
      attr.needsUpdate = true;
    }
  });

  return (
    <>
      <mesh ref={ringRef} rotation={[-Math.PI / 2, 0, 0]} visible={false} renderOrder={20}>
        <ringGeometry args={[0.92, 1, 64]} />
        <meshBasicMaterial color={AMBER} transparent opacity={0.9} depthTest={false} toneMapped={false} />
      </mesh>
      <primitive object={beam} />
    </>
  );
}
