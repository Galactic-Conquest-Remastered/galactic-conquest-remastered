// React context for active conquest session role and leave helpers.
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { Play } from "@shared/game/play.js";
import type { ConquestSession } from "../net/ConquestSession.js";
import { SessionStore } from "../net/SessionStore.js";
import { MasterServerHost } from "./MasterServerHost.js";

export type AppSessionMeta = {
  role: "host" | "joiner";
  joinCode: string;
  campaignName: string;
  play?: Play;
  flowLabel?: "Host new" | "Host existing" | "New singleplayer" | "Resume";
};

type AppSessionContextValue = {
  session: ConquestSession | null;
  meta: AppSessionMeta | null;
  leaveCampaign: () => Promise<void>;
};

const AppSessionContext = createContext<AppSessionContextValue | null>(null);

export type AppSessionProviderProps = {
  session: ConquestSession | null;
  meta: AppSessionMeta | null;
  onSessionEnded: () => void;
  /** Runs before the session is torn down so the app can mark the leave as intentional. */
  beforeLeave?: () => void;
  children: ReactNode;
};

/** Tracks host/joiner role and exposes leaveCampaign for lobby screens. */
export function AppSessionProvider({
  session,
  meta,
  onSessionEnded,
  beforeLeave,
  children,
}: AppSessionProviderProps) {
  const leaveCampaign = useCallback(async () => {
    beforeLeave?.();
    session?.dispose();
    if (meta?.role === "host") {
      await MasterServerHost.instance.stop();
    }
    SessionStore.instance.clear();
    onSessionEnded();
  }, [session, meta, onSessionEnded, beforeLeave]);

  const value = useMemo(
    (): AppSessionContextValue => ({
      session,
      meta,
      leaveCampaign,
    }),
    [session, meta, leaveCampaign],
  );

  return (
    <AppSessionContext.Provider value={value}>
      {children}
    </AppSessionContext.Provider>
  );
}

/** True when the local seat connected as the spawned host. */
export function useIsHost(): boolean {
  return useContext(AppSessionContext)?.meta?.role === "host";
}

/** The active session's mode: what the server says, else what the app started or joined it as. */
export function usePlay(): Play {
  const context = useContext(AppSessionContext);
  const session = context?.session ?? null;
  const read = () => session?.getSnapshot().view?.hosting.play ?? null;
  const fromServer = useSyncExternalStore((listener) => session?.subscribe(listener) ?? (() => {}), read, read);
  if (import.meta.env.DEV && typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.has("mock") && params.get("singleplayer") === "1") return "singleplayer";
    if (params.has("mock") && params.get("coop") === "1") return "coop";
  }
  return fromServer ?? context?.meta?.play ?? "pvp";
}

/** True when one player plays the active session against the AI. */
export function useIsSingleplayer(): boolean {
  return usePlay() === "singleplayer";
}

/** Active join code for lobby display (empty until master start or join). */
export function useJoinCode(): string {
  return useContext(AppSessionContext)?.meta?.joinCode ?? "";
}

/** Disconnects socket and stops the local master when hosting. */
export function useLeaveCampaign(): () => Promise<void> {
  const ctx = useContext(AppSessionContext);
  return ctx?.leaveCampaign ?? (async () => {});
}
