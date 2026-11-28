// Rules for saved user galaxies: a save never takes a built-in's id, so built-ins are never overridden.
import type { NormalizedGalaxyDefinition } from "@shared/galaxy/schema.js";

/** True when two galaxies match apart from their id, name, and description. */
export function sameGalaxyContent(a: NormalizedGalaxyDefinition, b: NormalizedGalaxyDefinition): boolean {
  const body = (def: NormalizedGalaxyDefinition) => JSON.stringify({ ...def, id: "", name: "", description: "" });
  return body(a) === body(b);
}

/** True when `id` is a custom copy of a built-in (`<built-in id>-custom` or `<built-in id>-custom-<n>`), as `asUserCopy` names them. */
export function isBuiltInCopyId(id: string, builtInIds: Iterable<string>): boolean {
  return builtInIdOfCopy(id, builtInIds) !== null;
}

/** The built-in id a custom copy was made from, or null when `id` is not a copy's id. */
export function builtInIdOfCopy(id: string, builtInIds: Iterable<string>): string | null {
  for (const builtIn of builtInIds) {
    const prefix = `${builtIn}-custom`;
    if (id === prefix) return builtIn;
    const suffix = id.startsWith(`${prefix}-`) ? id.slice(prefix.length + 1) : "";
    if (suffix !== "" && /^\d+$/.test(suffix)) return builtIn;
  }
  return null;
}

/**
 * How a saved galaxy is stored. A galaxy with a free id is kept as is. One with a built-in's id becomes a
 * custom copy: dropped (null) when it equals that built-in, sharing an identical existing copy's id, or
 * else taking the next free `<id>-custom` id with a "Custom" name.
 */
export function asUserCopy(
  def: NormalizedGalaxyDefinition,
  builtIns: ReadonlyMap<string, NormalizedGalaxyDefinition>,
  userGalaxies: readonly NormalizedGalaxyDefinition[],
): NormalizedGalaxyDefinition | null {
  const builtIn = builtIns.get(def.id);
  if (!builtIn) return def;
  if (sameGalaxyContent(def, builtIn)) return null;
  const twin = userGalaxies.find((copy) => sameGalaxyContent(copy, def));
  if (twin) return { ...def, id: twin.id, name: twin.name };
  const taken = new Set([...builtIns.keys(), ...userGalaxies.map((copy) => copy.id)]);
  let id = `${def.id}-custom`;
  for (let n = 2; taken.has(id); n += 1) id = `${def.id}-custom-${n}`;
  return { ...def, id, name: `${def.name} Custom` };
}
