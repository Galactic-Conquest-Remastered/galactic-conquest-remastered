// Plain-English unsupported (map, gamemode) cells shared by the EraLock manifest and the IOI table.
import { z } from "zod";
import { MapCatalog } from "../galaxy/mapCatalog.js";

/** One plain-English unsupported `(map, gamemode)` cell, resolved to Kyber ids; unknown cells fail the parse. */
export const UnsupportedCellInputSchema = z
  .object({
    map: z.string().min(1),
    gamemode: z.string().min(1),
    reason: z.string().optional(),
  })
  .strict()
  .transform((val, ctx) => {
    const resolved = MapCatalog.instance.resolve(val.map, val.gamemode);
    if (!resolved) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown unsupported entry (${val.map}, ${val.gamemode})`,
      });
      return z.NEVER;
    }
    return {
      map: resolved.map,
      mode: resolved.mode,
      mapName: resolved.mapName,
      modeName: resolved.modeName,
      ...(val.reason ? { reason: val.reason } : {}),
    };
  });

/** Set key of one Kyber `(map, mode)` cell. */
export function cellKey(map: string, mode: string): string {
  return `${map}\0${mode}`;
}
