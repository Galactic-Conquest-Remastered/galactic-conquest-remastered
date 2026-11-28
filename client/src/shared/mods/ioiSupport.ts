// Battles IOI alone cannot run (ioi-unsupported.json): native-maps campaigns cannot play them, nor can any EraLock.
import { z } from "zod";
import ioiJson from "./ioi-unsupported.json" with { type: "json" };
import { UnsupportedCellInputSchema, cellKey } from "./unsupportedCells.js";

const IoiTableSchema = z
  .object({
    schemaVersion: z.literal(1),
    base: z.string().min(1),
    unsupported: z.array(UnsupportedCellInputSchema),
  })
  .strict();

/** The IOI table: which Kyber `(map, mode)` cells IOI alone cannot run. */
export class IoiSupport {
  private static _instance: IoiSupport | undefined;
  /** Set keys (`cellKey`) of every cell IOI cannot run. */
  readonly cellKeys: ReadonlySet<string>;

  private constructor(cells: readonly { map: string; mode: string }[]) {
    this.cellKeys = new Set(cells.map((cell) => cellKey(cell.map, cell.mode)));
  }

  /** Shared validated table parsed from ioi-unsupported.json. */
  static get instance(): IoiSupport {
    if (!IoiSupport._instance) {
      IoiSupport._instance = IoiSupport.fromTable(ioiJson);
    }
    return IoiSupport._instance;
  }

  /** Parses an arbitrary IOI table using the same strict Zod schema. */
  static fromTable(raw: unknown): IoiSupport {
    return new IoiSupport(IoiTableSchema.parse(raw).unsupported);
  }

  /** True when IOI alone can run the Kyber `(map, mode)`. */
  isSupported(kyberMapId: string, kyberModeId: string): boolean {
    return !this.cellKeys.has(cellKey(kyberMapId, kyberModeId));
  }
}
