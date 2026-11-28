// Maps server side slots a/b to lobby CSS skins and column marks (not faction ids).
import type { Side } from "../../net/wire/primitives.js";

export type SideSkin = "a" | "b";

/** Lobby column chrome keyed by server side slot. */
export class SidePresentation {
  private static _instance: SidePresentation | undefined;

  private readonly skins: Record<
    Side,
    { skin: SideSkin; mark: string; cssSuffix: "rebel" | "empire" }
  > = {
    a: { skin: "a", mark: "A", cssSuffix: "rebel" },
    b: { skin: "b", mark: "B", cssSuffix: "empire" },
  };

  private constructor() {}

  /** Shared side presentation helper. */
  static get instance(): SidePresentation {
    SidePresentation._instance ??= new SidePresentation();
    return SidePresentation._instance;
  }

  /** CSS column suffix used by legacy lobby stylesheets. */
  cssSuffix(side: Side): "rebel" | "empire" {
    return this.skins[side].cssSuffix;
  }

  /** Single-letter roster column mark for a slot. */
  mark(side: Side): string {
    return this.skins[side].mark;
  }
}
