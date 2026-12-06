// Lane-junction marker for waypoint sites (non-capturable); real worlds use BakedPlanet.
import { MeshBasicMaterial, SphereGeometry } from "three";
import { noRaycast } from "./sceneShared";

const WAYPOINT_GEOMETRY = new SphereGeometry(0.16, 12, 8);
const WAYPOINT_MATERIAL = new MeshBasicMaterial({ color: "#d7e7f2" });

// A small dot where lanes meet.
export function WaypointBody() {
  return <mesh geometry={WAYPOINT_GEOMETRY} material={WAYPOINT_MATERIAL} raycast={noRaycast} />;
}
