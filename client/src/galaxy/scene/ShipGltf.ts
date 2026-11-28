// Fits a loaded capital-ship glTF to bow +X, length 1, and records its engine nozzles for map hulls.
import {
  Box3,
  BufferGeometry,
  Matrix4,
  DoubleSide,
  Mesh,
  MeshStandardMaterial,
  NoBlending,
  Object3D,
  Quaternion,
  SkinnedMesh,
  Vector3,
  type Material,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type ShipPart = {
  geometry: BufferGeometry;
  material: Material;
};

/** One engine nozzle in hull space: hull length 1, centered on the hull, bow +X, stern −X. */
export type EngineAnchor = {
  /** Stern-most point of the nozzle along the bow axis. */
  x: number;
  y: number;
  z: number;
  /** Nozzle size across its own axis, in hull lengths. */
  width: number;
};

/** A baked hull: draw parts plus the nozzles that thrust effects attach to. */
export type ShipHull = {
  parts: ShipPart[];
  engines: EngineAnchor[];
};

/** How to find a model's engines and stern when its names do not say so. */
export type HullHints = {
  /** Matches a mesh, ancestor, or material name that marks an engine nozzle. Defaults to any name containing "engine". */
  enginePattern?: RegExp;
  /** Stern direction in glTF scene space (Y up), used when no engine mesh matches. Defaults to −X. */
  stern?: [number, number, number];
  /** Matches a mesh, ancestor, or material name to leave out of the baked hull (for example window lights). */
  skipPattern?: RegExp;
};

/** A hull model: its glTF file plus the hints for its engines and stern. */
export type ShipModelSpec = HullHints & {
  url: string;
};

/** Default engine name match. */
const ENGINE_NAME = /engine/i;
/** Nozzles closer than this (in hull lengths, across the bow axis) are one nozzle. */
const MERGE_TOL = 0.04;
/** Cap on nozzles kept per hull, so a very detailed engine block cannot flood the effects. */
const MAX_ENGINES = 12;
/** Used when a model names no engine meshes: one nozzle centered on the stern. */
const STERN_FALLBACK: EngineAnchor = { x: -0.5, y: 0, z: 0, width: 0.2 };

/** Bakes glTF meshes into the map's ship local space. */
export class ShipGltf {
  private static _instance: ShipGltf | undefined;
  private readonly cache = new Map<string, Promise<ShipHull>>();
  private readonly loaded = new Map<string, ShipHull>();

  private constructor() {}

  /** Shared baker for every faction's hull files. */
  static get instance(): ShipGltf {
    ShipGltf._instance ??= new ShipGltf();
    return ShipGltf._instance;
  }

  /** Mesh, ancestor, and material names used to spot engine meshes. */
  meshLabel(mesh: Object3D): string {
    const names: string[] = [];
    if (mesh instanceof Mesh) {
      const materials: Material[] = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (material?.name) names.push(material.name);
    }
    let node: Object3D | null = mesh;
    while (node) {
      if (node.name) names.push(node.name);
      node = node.parent;
    }
    return names.join(" ");
  }

  /** Matrix that recenters the hull, points engines (or the hinted stern) at −X, and scales length to 1. */
  fitMatrix(root: Object3D, hints: HullHints = {}): Matrix4 {
    const enginePattern = hints.enginePattern ?? ENGINE_NAME;
    root.updateWorldMatrix(true, true);
    // Precise: vertex bounds, since node rotations inflate the cheap per-geometry boxes off center.
    const box = new Box3().setFromObject(root, true);
    const size = new Vector3();
    const center = new Vector3();
    box.getSize(size);
    box.getCenter(center);

    const engineSum = new Vector3();
    let engines = 0;
    root.traverse((obj) => {
      if (!(obj instanceof Mesh)) return;
      if (!enginePattern.test(this.meshLabel(obj))) return;
      // Geometry center, not the node origin: a nozzle primitive often shares its node with the whole hull.
      engineSum.add(new Box3().setFromObject(obj, true).getCenter(new Vector3()));
      engines += 1;
    });
    const fallback = hints.stern ? new Vector3(...hints.stern) : new Vector3(-1, 0, 0);
    const stern = engines > 0 ? engineSum.divideScalar(engines).sub(center) : fallback;
    stern.y = 0;
    if (stern.lengthSq() < 1e-10) stern.set(-1, 0, 0);
    else stern.normalize();

    const rotate = new Quaternion().setFromUnitVectors(stern, new Vector3(-1, 0, 0));
    const length = Math.max(size.x, size.y, size.z, 1e-6);
    return new Matrix4()
      .makeScale(1 / length, 1 / length, 1 / length)
      .multiply(new Matrix4().makeRotationFromQuaternion(rotate))
      .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
  }

  /** Loads a hull glTF once and bakes it into map local space. */
  load(spec: ShipModelSpec): Promise<ShipHull> {
    const hit = this.cache.get(spec.url);
    if (hit) return hit;
    const pending = new GLTFLoader().loadAsync(spec.url).then((gltf) => {
      const hull = this.bake(gltf.scene, spec);
      this.loaded.set(spec.url, hull);
      return hull;
    });
    this.cache.set(spec.url, pending);
    return pending;
  }

  /** The baked hull once it has loaded, or null while it is still loading. */
  ready(spec: ShipModelSpec): ShipHull | null {
    return this.loaded.get(spec.url) ?? null;
  }

  /** Cloned mesh parts in local ship space, one draw per source mesh, plus the engine nozzles. */
  bake(root: Object3D, hints: HullHints = {}): ShipHull {
    const enginePattern = hints.enginePattern ?? ENGINE_NAME;
    const fit = this.fitMatrix(root, hints);
    const parts: ShipPart[] = [];
    const engines: EngineAnchor[] = [];
    const baked = new Matrix4();
    root.traverse((obj) => {
      if (!(obj instanceof Mesh) || !obj.geometry) return;
      if (hints.skipPattern?.test(this.meshLabel(obj))) return;
      const geometry = obj instanceof SkinnedMesh ? this.posedGeometry(obj) : obj.geometry.clone();
      baked.multiplyMatrices(fit, obj.matrixWorld);
      geometry.applyMatrix4(baked);
      if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
      if (enginePattern.test(this.meshLabel(obj))) this.addEngine(engines, geometry);
      const source = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      parts.push({ geometry, material: this.mapMaterial(source) });
    });
    return {
      parts,
      engines: engines.length > 0 ? engines.slice(0, MAX_ENGINES) : [{ ...STERN_FALLBACK }],
    };
  }

  /** Static copy of a skinned mesh in its current bone pose (mesh local space), since hulls draw as plain meshes. */
  private posedGeometry(mesh: SkinnedMesh): BufferGeometry {
    const geometry = mesh.geometry.clone();
    geometry.deleteAttribute("skinIndex");
    geometry.deleteAttribute("skinWeight");
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const point = new Vector3();
    const tip = new Vector3();
    for (let i = 0; i < position.count; i += 1) {
      point.fromBufferAttribute(position, i);
      if (normal) tip.fromBufferAttribute(normal, i).add(point);
      mesh.applyBoneTransform(i, point);
      position.setXYZ(i, point.x, point.y, point.z);
      if (!normal) continue;
      // A normal follows the bones as the offset between a vertex and a point one unit along it.
      mesh.applyBoneTransform(i, tip).sub(point).normalize();
      normal.setXYZ(i, tip.x, tip.y, tip.z);
    }
    return geometry;
  }

  /** Adds one engine mesh's nozzle, merging meshes that sit at the same spot (one nozzle built from parts). */
  private addEngine(engines: EngineAnchor[], geometry: BufferGeometry): void {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return;
    const size = box.getSize(new Vector3());
    const anchor: EngineAnchor = {
      x: box.min.x,
      y: (box.min.y + box.max.y) / 2,
      z: (box.min.z + box.max.z) / 2,
      width: Math.max(size.y, size.z),
    };
    const near = engines.find(
      (e) => Math.abs(e.y - anchor.y) < MERGE_TOL && Math.abs(e.z - anchor.z) < MERGE_TOL,
    );
    if (near) {
      near.x = Math.min(near.x, anchor.x);
      near.width = Math.max(near.width, anchor.width);
    } else {
      engines.push(anchor);
    }
  }

  /** PBR clone lit by the map sun and space probe; metal and gloss are capped so hulls stay readable. */
  mapMaterial(source: Material): Material {
    const mapped = source.clone();
    mapped.side = DoubleSide;
    if (mapped instanceof MeshStandardMaterial) {
      mapped.metalness = Math.min(mapped.metalness, 0.5);
      mapped.roughness = Math.max(mapped.roughness, 0.35);
      mapped.envMapIntensity = 1;
      mapped.needsUpdate = true;
      return lateLayer(mapped);
    }
    const lit = new MeshStandardMaterial({
      color: "color" in mapped ? (mapped.color as MeshStandardMaterial["color"]) : 0xffffff,
      map: "map" in mapped ? (mapped.map as MeshStandardMaterial["map"]) : null,
      emissive: "emissive" in mapped ? (mapped.emissive as MeshStandardMaterial["emissive"]) : 0x000000,
      emissiveMap: "emissiveMap" in mapped ? (mapped.emissiveMap as MeshStandardMaterial["emissiveMap"]) : null,
      transparent: mapped.transparent,
      opacity: mapped.opacity,
      side: DoubleSide,
      metalness: 0.2,
      roughness: 0.55,
    });
    mapped.dispose();
    return lateLayer(lit);
  }
}

/**
 * Puts an opaque hull material in three's transparent list, where `renderOrder` can draw it after planet
 * names and lanes (the opaque list always renders first). `NoBlending` plus depth writes keep it looking
 * and occluding exactly as an opaque material; genuinely see-through parts keep their own blending.
 */
function lateLayer(material: Material): Material {
  if (material.transparent) return material;
  material.transparent = true;
  material.blending = NoBlending;
  material.depthWrite = true;
  material.forceSinglePass = true;
  return material;
}
