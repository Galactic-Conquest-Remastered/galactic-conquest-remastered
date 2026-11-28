// Resilient loader for GalaxyOverlayApp: preloads in lobby and retries transient module fetch errors.
import { useEffect, useState, type ComponentType } from "react";

export type GalaxyOverlayProps = { onReady?: () => void };
export type GalaxyOverlayComponent = ComponentType<GalaxyOverlayProps>;
export type GalaxyOverlayImporter = () => Promise<{ GalaxyOverlayApp: GalaxyOverlayComponent }>;

const DEFAULT_RETRY_DELAYS_MS = [150, 400, 900] as const;

const defaultImporter: GalaxyOverlayImporter = () => import("./GalaxyOverlayApp");

/** Returns true when an import rejection looks like a transient module/chunk fetch error. */
export function isTransientModuleFetchError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error ?? "");
  const lower = message.toLowerCase();
  return (
    lower.includes("failed to fetch dynamically imported module") ||
    lower.includes("importing a module script failed") ||
    lower.includes("error loading dynamically imported module") ||
    lower.includes("loading chunk") ||
    lower.includes("outdated optimize dep")
  );
}

/** Loads GalaxyOverlayApp with automatic retry on transient fetch errors and without caching rejections. */
export class GalaxyOverlayLoader {
  private loaded: GalaxyOverlayComponent | null = null;
  private inflight: Promise<GalaxyOverlayComponent> | null = null;

  constructor(
    private readonly importer: GalaxyOverlayImporter = defaultImporter,
    private readonly retryDelaysMs: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  get cached(): GalaxyOverlayComponent | null {
    return this.loaded;
  }

  /** Loads the component, sharing an active attempt and clearing failed state so retries remain possible. */
  load(): Promise<GalaxyOverlayComponent> {
    if (this.loaded) return Promise.resolve(this.loaded);
    if (this.inflight) return this.inflight;
    const attempt = this.loadWithRetries().then(
      (component) => {
        this.loaded = component;
        this.inflight = null;
        return component;
      },
      (error) => {
        this.inflight = null;
        throw error;
      },
    );
    this.inflight = attempt;
    return attempt;
  }

  /** Preloads in the background without leaving an unhandled rejection on transient failures. */
  preload(): void {
    void this.load().catch(() => undefined);
  }

  /** Clears cached state (intended for tests). */
  reset(): void {
    this.loaded = null;
    this.inflight = null;
  }

  private async loadWithRetries(): Promise<GalaxyOverlayComponent> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      try {
        const mod = await this.importer();
        return mod.GalaxyOverlayApp;
      } catch (error) {
        lastError = error;
        if (!isTransientModuleFetchError(error) || attempt === this.retryDelaysMs.length) {
          throw error;
        }
        await this.sleep(this.retryDelaysMs[attempt]);
      }
    }
    throw lastError;
  }
}

export const defaultGalaxyOverlayLoader = new GalaxyOverlayLoader();

/** Starts fetching GalaxyOverlayApp early so Start never stalls on a cold Vite graph. */
export function preloadGalaxyOverlayApp(): void {
  defaultGalaxyOverlayLoader.preload();
}

/** Mounts GalaxyOverlayApp via GalaxyOverlayLoader instead of React.lazy's permanent rejection cache. */
export function ResilientGalaxyOverlayApp({ onReady }: GalaxyOverlayProps) {
  const [Component, setComponent] = useState<GalaxyOverlayComponent | null>(
    () => defaultGalaxyOverlayLoader.cached,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (Component) return;
    let active = true;
    setErrorMessage(null);
    void defaultGalaxyOverlayLoader.load().then(
      (loaded) => {
        if (active) setComponent(() => loaded);
      },
      (err: unknown) => {
        if (!active) return;
        const message = err instanceof Error ? err.message : "Could not load the galaxy map.";
        setErrorMessage(message);
      },
    );
    return () => {
      active = false;
    };
  }, [Component, attempt]);

  if (errorMessage) {
    return (
      <div className="gx-app-msg" style={{ flexDirection: "column", gap: "18px" }}>
        <div>{errorMessage}</div>
        <div style={{ display: "flex", gap: "12px" }}>
          <button
            type="button"
            onClick={() => {
              setErrorMessage(null);
              setAttempt((n) => n + 1);
            }}
            style={{
              padding: "10px 20px",
              background: "transparent",
              color: "#dde7ec",
              border: "1px solid rgba(221, 231, 236, 0.45)",
              font: "600 14px/1 'Roboto Condensed', sans-serif",
              letterSpacing: "0.08em",
              cursor: "pointer",
            }}
          >
            RETRY
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: "10px 20px",
              background: "transparent",
              color: "#dde7ec",
              border: "1px solid rgba(221, 231, 236, 0.45)",
              font: "600 14px/1 'Roboto Condensed', sans-serif",
              letterSpacing: "0.08em",
              cursor: "pointer",
            }}
          >
            RELOAD
          </button>
        </div>
      </div>
    );
  }

  if (!Component) return null;
  return <Component onReady={onReady} />;
}
