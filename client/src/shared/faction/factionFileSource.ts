// Browser-safe faction JSON readers (memory) and path joining for library loading.

/** Lists and reads faction and shop-rules JSON from disk or memory. */
export abstract class FactionFileSource {
  /** Reads a file as UTF-8 text. */
  abstract readText(absolutePath: string): Promise<string>;

  /** Lists file names in a directory (non-recursive). */
  abstract listFileNames(dir: string): Promise<string[]>;
}

/** In-memory FactionFileSource for unit tests and browser dev fixtures. */
export class MemoryFactionFileSource extends FactionFileSource {
  /** Builds a source from path → content and optional per-dir listings. */
  constructor(
    private readonly files: Map<string, string>,
    private readonly listings: Map<string, string[]> = new Map(),
  ) {
    super();
  }

  /** Reads from the in-memory map. */
  async readText(absolutePath: string): Promise<string> {
    const text = this.files.get(absolutePath);
    if (text === undefined) {
      throw new Error(`MemoryFactionFileSource: missing ${absolutePath}`);
    }
    return text;
  }

  /** Returns a configured listing or derives it from file paths. */
  async listFileNames(dir: string): Promise<string[]> {
    const listed = this.listings.get(dir);
    if (listed !== undefined) {
      return listed;
    }
    const prefix = dir.endsWith("/") || dir.endsWith("\\") ? dir : `${dir}/`;
    const names = new Set<string>();
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix)) {
        const rest = path.slice(prefix.length);
        const slash = rest.indexOf("/");
        const back = rest.indexOf("\\");
        const cut =
          slash === -1
            ? back === -1
              ? rest
              : rest.slice(0, back)
            : back === -1
              ? rest.slice(0, slash)
              : rest.slice(0, Math.min(slash, back));
        if (cut.length > 0) {
          names.add(cut);
        }
      }
    }
    return [...names];
  }

  /** Registers a file at an absolute path. */
  addFile(absolutePath: string, content: string): void {
    this.files.set(absolutePath, content);
  }

  /** Sets the listing for a directory. */
  setListing(dir: string, names: string[]): void {
    this.listings.set(dir, names);
  }
}

/** Joins a directory and file name without Node path builtins. */
export function joinFactionPath(dir: string, name: string): string {
  const base = dir.replace(/[/\\]+$/, "");
  return `${base}/${name}`;
}
