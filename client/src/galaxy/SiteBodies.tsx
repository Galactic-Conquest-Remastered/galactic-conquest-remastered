// Lane-junction marker for waypoint sites (non-capturable); real worlds use BakedPlanet.
import { MeshBasicMaterial, SphereGeometry } from "three";
import { noRaycast } from "./sceneShared";

// Muted hairline gray, dimmer than the lanes' ends, so a junction never reads as a star or a world.
const WAYPOINT_GEOMETRY = new SphereGeometry(0.11, 16, 12);
const WAYPOINT_MATERIAL = new MeshBasicMaterial({ color: "#8f9ba1" });

// A small flat dot where lanes meet; its idle ring is drawn by PlanetMesh like a world's.
export function WaypointBody() {
  return <mesh geometry={WAYPOINT_GEOMETRY} material={WAYPOINT_MATERIAL} raycast={noRaycast} />;
}
