// Resolves who owns each planet and which planets are capitals for one faction matchup (mirrors server/gc-content/src/galaxy/matchup.rs).

export type ControlSide = "a" | "b";

/** One planet's per-matchup change: `owner` null is neutral; `capital` null means "not a capital here". */
export type ControlOverrideRow = {
  owner?: ControlSide | null;
  capital?: ControlSide | null;
};

/** Planet rows a matchup can change. */
export type ControlOverride = { planets: Record<string, ControlOverrideRow> };

export type ControlPlanet = {
  id: string;
  owner: ControlSide | null;
  capital?: ControlSide | null;
};

export type ControlRow = { owner: ControlSide | null; capital: ControlSide | undefined };

/** Resolved rows, plus the sides whose capital came from their era matchup rather than this matchup or the base map. */
export type ControlResolution = { rows: Map<string, ControlRow>; inherited: Set<ControlSide> };

/**
 * The faction pairs that are an "era": the matchup a faction's capital is configured in.
 * A faction's capital configured there is inherited by every other matchup that leaves its capital unset.
 * Keep in step with `ERA_MATCHUPS` in server/gc-content/src/galaxy/matchup.rs.
 */
export const ERA_MATCHUPS: ReadonlyArray<readonly [string, string]> = [
  ["rebel-alliance", "galactic-empire"],
  ["galactic-republic", "separatist-alliance"],
  ["resistance", "first-order"],
];

/** The era pair a faction belongs to, if any. */
export function eraMatchupOf(faction: string): readonly [string, string] | undefined {
  return ERA_MATCHUPS.find(([x, y]) => x === faction || y === faction);
}

function opponent(side: ControlSide): ControlSide {
  return side === "a" ? "b" : "a";
}

function mirrored<T extends ControlSide | null | undefined>(side: T, mirror: boolean): T {
  if (!mirror || side === null || side === undefined) return side;
  return opponent(side) as T;
}

/** The override stored for a faction pair under either key order; `mirror` is true when only `b@a` exists. */
export function findMatchupOverride<T extends ControlOverride>(
  matchups: Readonly<Record<string, T>> | undefined,
  a: string,
  b: string,
): { key: string; override: T; mirror: boolean } | undefined {
  const direct = matchups?.[`${a}@${b}`];
  if (direct) return { key: `${a}@${b}`, override: direct, mirror: false };
  const reversed = matchups?.[`${b}@${a}`];
  if (reversed) return { key: `${b}@${a}`, override: reversed, mirror: true };
  return undefined;
}

/** The planet an era matchup configures as `faction`'s capital, if any. */
function eraCapitalOf<T extends ControlOverride>(
  matchups: Readonly<Record<string, T>> | undefined,
  faction: string,
): string | undefined {
  const era = eraMatchupOf(faction);
  const found = era ? findMatchupOverride(matchups, era[0], era[1]) : undefined;
  if (!found) return undefined;
  const [first, second] = found.key.split("@");
  for (const [id, row] of Object.entries(found.override.planets)) {
    if (row.capital === null || row.capital === undefined) continue;
    if ((row.capital === "a" ? first : second) === faction) return id;
  }
  return undefined;
}

/**
 * Owner and capital of every planet when `factions` play the map.
 *
 * A side's capital is, in order: the capital its own matchup override sets (replacing the base map's); else the
 * capital its faction has in its era matchup (unless that matchup is the one playing); else the base galaxy's.
 * A capital is always owned by its side, so an inherited capital takes its planet.
 */
export function resolveMatchupControl<T extends ControlOverride>(
  planets: readonly ControlPlanet[],
  matchups: Readonly<Record<string, T>> | undefined,
  factions: { a: string; b: string },
): ControlResolution {
  const found = findMatchupOverride(matchups, factions.a, factions.b);
  const mirror = found?.mirror ?? false;
  const rows = new Map<string, ControlRow>();
  const inherited = new Set<ControlSide>();
  const explicit: Record<ControlSide, boolean> = { a: false, b: false };
  const explicitIds = new Set<string>();
  const pinnedOwner = new Map<string, ControlSide | null>();
  const cleared = new Set<string>();
  for (const planet of planets) {
    const row = found?.override.planets[planet.id];
    const baseOwner = mirrored(planet.owner, mirror);
    const owner = row?.owner !== undefined ? mirrored(row.owner, mirror) : baseOwner;
    if (row?.owner !== undefined) pinnedOwner.set(planet.id, owner);
    let capital: ControlSide | undefined;
    if (row?.capital === null) {
      cleared.add(planet.id);
    } else if (row?.capital !== undefined) {
      capital = mirrored(row.capital, mirror);
      explicit[capital] = true;
      explicitIds.add(planet.id);
    } else {
      capital = mirrored(planet.capital ?? undefined, mirror);
    }
    rows.set(planet.id, { owner, capital: capital !== undefined && capital === owner ? capital : undefined });
  }

  // A capital this matchup sets replaces the base map's capital for that side.
  for (const [id, row] of rows) {
    if (row.capital && explicit[row.capital] && !explicitIds.has(id)) row.capital = undefined;
  }

  const name: Record<ControlSide, string> = { a: factions.a, b: factions.b };
  const playing = new Set([factions.a, factions.b]);
  for (const side of ["a", "b"] as const) {
    if (explicit[side]) continue;
    const era = eraMatchupOf(name[side]);
    if (!era || (playing.has(era[0]) && playing.has(era[1]))) continue;
    const id = eraCapitalOf(matchups, name[side]);
    const row = id === undefined ? undefined : rows.get(id);
    if (id === undefined || !row || cleared.has(id) || row.capital === opponent(side)) continue;
    if (pinnedOwner.has(id) && pinnedOwner.get(id) !== side) continue;
    for (const other of rows.values()) {
      if (other.capital === side) other.capital = undefined;
    }
    row.owner = side;
    row.capital = side;
    inherited.add(side);
  }
  return { rows, inherited };
}
