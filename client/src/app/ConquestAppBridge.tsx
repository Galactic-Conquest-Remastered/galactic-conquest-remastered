// Conquest-side effects mounted under ConquestProvider from App.tsx.
import { useEffect, useRef } from "react";
import { joinerNeedsLobby } from "./ModLobbyGate.js";
import type { AppSessionMeta } from "./AppSession.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import { OUTDATED } from "../net/version.js";

type ConquestPhaseSyncProps = {
  phase: { kind: string; campaignName?: string; gameId?: string };
  meta: AppSessionMeta | null;
  onEnterMatch: (role: "host" | "joiner", campaignName: string, gameId: string) => void;
};

/**
 * Switches lobby screens to the galaxy when the campaign leaves the lobby phase. A joiner without the mods or a
 * side stays in the lobby, decided once per lobby visit, and so does one who joined after the start; they enter
 * later with the lobby Join button.
 */
export function ConquestPhaseSync({ phase, meta, onEnterMatch }: ConquestPhaseSyncProps) {
  const view = useCampaignView();
  const waiting = useRef(false);
  // True once this joiner's lobby saw the pre-start lobby, so the host's start (not a late join) moves them on.
  const sawLobby = useRef(false);

  useEffect(() => {
    if (phase.kind !== "join-lobby" || !view || view.phase === "lobby") waiting.current = false;
    if (phase.kind !== "join-lobby") sawLobby.current = false;
    else if (view?.phase === "lobby") sawLobby.current = true;
    if (!view || view.phase === "lobby") return;
    if (phase.kind === "host-lobby" && phase.campaignName) {
      onEnterMatch("host", phase.campaignName, meta?.joinCode ?? "");
      return;
    }
    if (phase.kind === "join-lobby" && phase.campaignName && phase.gameId) {
      if (waiting.current || !sawLobby.current) return;
      if (joinerNeedsLobby(view)) {
        waiting.current = true;
        return;
      }
      onEnterMatch("joiner", phase.campaignName, phase.gameId);
    }
  }, [view?.phase, phase, meta, onEnterMatch]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

type SessionDisconnectMonitorProps = {
  /** `known` is false for a plain drop with no close reason from the server. */
  onDisconnected: (message: string, known: boolean) => void;
  onHostEnded?: (message: string) => void;
};

/** Messages for the server's final close reasons. */
const CLOSED_MESSAGES: Record<string, string> = {
  removed: "You were removed from the campaign.",
  shutdown: "The campaign server shut down.",
  unauthorized: "The campaign server no longer accepts this seat.",
  "client-outdated": OUTDATED.client.detail,
  "host-outdated": OUTDATED.host.detail,
  replaced: "This seat connected again from somewhere else, so this window was disconnected.",
};

/** Final closes after which Reconnect would only fail again (or steal the seat back from another window). */
const NO_RECONNECT = new Set(["removed", "replaced", "unauthorized", "shutdown", "client-outdated", "host-outdated"]);

/** Notifies App when the session closes for good or the local host ended the campaign. */
export function SessionDisconnectMonitor({ onDisconnected, onHostEnded }: SessionDisconnectMonitorProps) {
  const { status, closedReason } = useConquestStatus();
  const ended = useCampaignView((view) => view?.ended ?? null);
  const previous = useRef(status);
  const hostEndedHandled = useRef(false);

  const session = useConquestSession();
  useEffect(() => {
    hostEndedHandled.current = false;
    previous.current = "connecting";
  }, [session]);

  useEffect(() => {
    if (!ended || hostEndedHandled.current) return;
    hostEndedHandled.current = true;
    onHostEnded?.(`${ended.by || "The host"} left and ended the Galactic Conquest.`);
  }, [ended, onHostEnded]);

  useEffect(() => {
    const dropped = previous.current !== "disconnected" && status === "disconnected";
    previous.current = status;
    // No session reads as "disconnected", but a session the app removed (a leave) is not a lost connection.
    if (!session) return;
    if (!dropped || hostEndedHandled.current || closedReason === "ended" || closedReason === "stopped") return;
    if (closedReason === "unreachable") {
      hostEndedHandled.current = true;
      onHostEnded?.("The host left, so the campaign is over for now.");
      return;
    }
    // Reconnecting cannot help after these, so the player is told and sent back instead of offered Reconnect.
    if (closedReason && NO_RECONNECT.has(closedReason)) {
      onHostEnded?.(CLOSED_MESSAGES[closedReason] ?? "You were disconnected from the campaign.");
      return;
    }
    const known = CLOSED_MESSAGES[closedReason ?? ""];
    onDisconnected(known ?? "You disconnected from the campaign.", known !== undefined);
  }, [status, closedReason, onDisconnected, session]);

  return null;
}
