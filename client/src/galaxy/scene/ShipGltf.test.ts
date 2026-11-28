// Bake puts engines on −X and scales the longest axis to 1.
import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { ShipGltf } from "./ShipGltf.js";

describe("ShipGltf", () => {
  it("points engines toward -X and scales length to 1", () => {
    const root = new Group();
    const hull = new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial());
    const engine = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshBasicMaterial());
    engine.name = "Engines";
    engine.position.set(0, 0, -4);
    root.add(hull, engine);

    const { parts } = ShipGltf.instance.bake(root);
    expect(parts.length).toBeGreaterThan(0);

    const box = new Box3();
    for (const part of parts) {
      part.geometry.computeBoundingBox();
      box.union(part.geometry.boundingBox!);
    }
    const size = box.getSize(new Vector3());
    expect(size.x).toBeCloseTo(1, 5);
    expect(size.x).toBeGreaterThan(size.y);
    expect(size.x).toBeGreaterThan(size.z);

    const fitted = engine.position.clone().applyMatrix4(ShipGltf.instance.fitMatrix(root));
    expect(fitted.x).toBeLessThan(0);
  });

  it("records the engine nozzle where the engine mesh actually sits on the hull", () => {
    const root = new Group();
    const hull = new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial());
    const engine = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshBasicMaterial());
    engine.name = "Engines";
    engine.position.set(0, 0, -4);
    root.add(hull, engine);

    const { engines } = ShipGltf.instance.bake(root);
    expect(engines).toHaveLength(1);
    // The engine pokes out past the hull's stern, so its tip is the bounding box edge at -0.5 hull lengths.
    expect(engines[0]!.x).toBeCloseTo(-0.5, 2);
    expect(engines[0]!.width).toBeGreaterThan(0);
    expect(Math.abs(engines[0]!.y)).toBeLessThan(0.01);
    expect(Math.abs(engines[0]!.z)).toBeLessThan(0.01);
  });

  it("finds engines by material name, using the nozzle geometry rather than its node origin", () => {
    const root = new Group();
    const hull = new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial());
    const nozzleGeometry = new BoxGeometry(0.4, 0.4, 0.4).translate(0, 0, 4);
    const nozzle = new Mesh(nozzleGeometry, new MeshBasicMaterial({ name: "BlueThruster" }));
    root.add(hull, nozzle);

    const fit = ShipGltf.instance.fitMatrix(root, { enginePattern: /Thruster/ });
    expect(new Vector3(0, 0, 4).applyMatrix4(fit).x).toBeLessThan(0);
  });

  it("leaves out parts whose material matches the skip pattern", () => {
    const root = new Group();
    const hull = new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial({ name: "HullPlates" }));
    const lights = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshBasicMaterial({ name: "YellowLight" }));
    root.add(hull, lights);
    const { parts } = ShipGltf.instance.bake(root, { skipPattern: /YellowLight/ });
    expect(parts).toHaveLength(1);
  });

  it("uses the stern hint when no engine mesh matches", () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial()));
    const fit = ShipGltf.instance.fitMatrix(root, { stern: [0, 0, 1] });
    expect(new Vector3(0, 0, 4).applyMatrix4(fit).x).toBeCloseTo(-0.5, 5);
  });

  it("falls back to a stern nozzle when a model names no engines", () => {
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(2, 1, 8), new MeshBasicMaterial()));
    const { engines } = ShipGltf.instance.bake(root);
    expect(engines).toHaveLength(1);
    expect(engines[0]!.x).toBeLessThan(0);
  });
});
