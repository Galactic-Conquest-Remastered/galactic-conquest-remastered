// Hooks that feed the chat window: the session to talk on and the chat it currently holds.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChatNotice } from "../net/ChatHistory.js";
import { ServerClock } from "../net/ServerClock.js";
import type { ConquestSessionPort } from "../net/ConquestSessionPort.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import type { ChatLine } from "../net/wire/chat.js";
import { createDevMockSessionIfRequested, isDevMockQuery } from "../galaxy/model/devMock.js";
import { ChatPeek, type PeekPhase, type PeekState } from "./ChatPeek.js";
import { ChatRows, type ChatViewer, type PresenceLine } from "./ChatRows.js";

/** What the chat window reads from the session. */
export type ChatState = {
  lines: readonly ChatLine[];
  /** Players who joined while this window was open. */
  presence: readonly PresenceLine[];
  notice: ChatNotice | null;
  viewer: ChatViewer;
  /** The viewer's own player id, or null before the first view. */
  selfId: string | null;
};

/** The provided session, or in a DEV `?mock` build without one (the mock lobby) a mock session. */
export function useChatSession(): ConquestSessionPort | null {
  const provided = useConquestSession();
  const [mock, setMock] = useState<ConquestSessionPort | null>(null);
  useEffect(() => {
    if (provided || !isDevMockQuery()) return;
    let live = true;
    void createDevMockSessionIfRequested().then((session) => {
      if (live) setMock(session);
    });
    return () => {
      live = false;
    };
  }, [provided]);
  return provided ?? mock;
}

/** The session's chat and the viewer's side and host, kept current. */
export function useChatState(session: ConquestSessionPort): ChatState {
  const subscribe = useCallback((listener: () => void) => session.subscribe(listener), [session]);
  const snapshot = useSyncExternalStore(subscribe, () => session.getSnapshot());
  const hostId = snapshot.view?.players.find((player) => player.isHost)?.id ?? null;
  const presence = usePresence(snapshot.view?.players, snapshot.chat.lines);
  return {
    lines: snapshot.chat.lines,
    presence,
    notice: snapshot.chat.notice,
    viewer: { side: snapshot.localPlayer?.side ?? null, hostId },
    selfId: snapshot.localPlayer?.playerID ?? null,
  };
}

/**
 * How the closed chat shows: opened by any new line or join, fading 6 s after the last one. Closing the input after a send
 * keeps it open the same way (call the returned `sent` before closing); closing it without a send ends the peek.
 */
export function useChatPeek(lines: readonly ChatLine[], joins: readonly PresenceLine[], typing: boolean): [PeekPhase, () => void] {
  const peek = ChatPeek.instance;
  const [state, setState] = useState<PeekState>(() => peek.seed(lines));
  const [tick, setTick] = useState(0);
  const justSent = useRef(false);
  useEffect(() => {
    setState((prev) => peek.next(prev, lines, Date.now(), ServerClock.instance.nowMs(), joins));
  }, [peek, lines, joins]);
  // Opening the chat by hand, or closing it without a send, ends the peek, so lines read while typing do not reopen it.
  useEffect(() => {
    const held = justSent.current && !typing;
    justSent.current = false;
    setState((prev) => (held ? peek.hold(prev, Date.now()) : peek.dismiss(prev)));
  }, [peek, typing]);
  useEffect(() => {
    const wait = peek.untilChange(state, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setTick((n) => n + 1), wait);
    return () => clearTimeout(timer);
  }, [peek, state, tick]);
  const sent = useCallback(() => {
    justSent.current = true;
  }, []);
  return [typing ? "hidden" : peek.phase(state, Date.now()), sent];
}

/** Most presence lines kept; older ones drop off like old chat. */
const PRESENCE_KEEP = 20;

/** "X joined" lines for players who appear after the first roster this window saw. */
function usePresence(players: readonly { id: string; name: string }[] | undefined, lines: readonly ChatLine[]): PresenceLine[] {
  const known = useRef<Set<string> | null>(null);
  const nextId = useRef(1);
  const [presence, setPresence] = useState<PresenceLine[]>([]);
  useEffect(() => {
    if (!players) return;
    const ids = new Set(players.map((player) => player.id));
    const seen = known.current;
    known.current = ids;
    // The first roster is who was already here, not who joined.
    if (!seen) return;
    const names = ChatRows.instance.joined(seen, players);
    if (names.length === 0) return;
    const afterSeq = lines[lines.length - 1]?.seq ?? 0;
    const added = names.map((name) => ({ id: nextId.current++, name, afterSeq }));
    setPresence((prev) => [...prev, ...added].slice(-PRESENCE_KEEP));
  }, [players, lines]);
  return presence;
}
