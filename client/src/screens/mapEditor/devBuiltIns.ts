// Dev only: turns a saved galaxy into a built-in or deletes a built-in, through the Vite dev server's content/galaxies endpoint.
import { builtInIdOfCopy } from "../../app/galaxyCopies";
import { ShippedCatalog, type ShippedGalaxyOption } from "../../app/ShippedCatalog";
import { draftFromDefinition, serializeGalaxyObject } from "./galaxyDraft";

export type BuiltInTarget = {
  id: string;
  name: string;
  /** The built-in this save overwrites, when it is a copy of one. */
  replaces: ShippedGalaxyOption | null;
};

/** The built-in a saved galaxy becomes: the original it is a copy of, else a new built-in under its own id and name. */
export function builtInTarget(galaxy: ShippedGalaxyOption): BuiltInTarget {
  const catalog = ShippedCatalog.instance;
  const builtInIds = catalog.listGalaxies().filter((g) => catalog.isShippedGalaxy(g.id)).map((g) => g.id);
  const originalId = builtInIdOfCopy(galaxy.id, builtInIds);
  const original = originalId ? catalog.findGalaxy(originalId) : undefined;
  if (!original) return { id: galaxy.id, name: galaxy.name, replaces: null };
  return { id: original.id, name: original.name, replaces: original };
}

/** Sends one action to the dev file endpoint; throws its error message. */
async function post(action: "write" | "delete", body: Record<string, string>): Promise<void> {
  const response = await fetch(`/__dev/built-in-galaxies/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!response.ok || !result?.ok) throw new Error(result?.error ?? `Dev server answered ${response.status}.`);
}

/** Writes a saved galaxy into content/galaxies (over the built-in it copies) and drops the saved copy. */
export async function makeBuiltIn(galaxy: ShippedGalaxyOption): Promise<void> {
  const target = builtInTarget(galaxy);
  const definition = { ...galaxy.definition, id: target.id, name: target.name };
  const json = JSON.stringify(serializeGalaxyObject(draftFromDefinition(definition)));
  // The saved copy goes first: the new file reloads the page, which could otherwise keep it.
  const backup = JSON.stringify(galaxy.definition);
  await ShippedCatalog.instance.deleteUserGalaxy(galaxy.id);
  try {
    await post("write", { id: target.id, json });
  } catch (err) {
    await ShippedCatalog.instance.importGalaxyJson(backup);
    throw err;
  }
}

/** Deletes a built-in galaxy's file from content/galaxies. The default galaxy is refused. */
export async function deleteBuiltIn(id: string): Promise<void> {
  await post("delete", { id });
}
