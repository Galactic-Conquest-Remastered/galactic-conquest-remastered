// Campaign chat window, under the lobby team cards or above End turn on the map: opened with Enter or by any new line or join.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type { ChatNotice } from "../net/ChatHistory.js";
import type { ConquestSessionPort } from "../net/ConquestSessionPort.js";
import { MAX_CHAT_CHARS, type ChatChannel } from "../net/wire/chat.js";
import { isTextField } from "../ui/inputGuards.js";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import { ChatRows, type ChatRow } from "./ChatRows.js";
import { useChatPeek, useChatSession, useChatState } from "./useChat.js";
import "./CampaignChat.css";

/** Where the window sits; in both places it shows only while typing or for a while after someone else's new line. */
export type ChatPlacement = "lobby" | "map";

/** Rows visible before the lines scroll: the lobby reference shows four, the map reference five or six. */
const ROWS: Record<ChatPlacement, number> = { lobby: 4, map: 6 };
/** How long a refusal or offline note stays in the bar. */
const NOTICE_MS = 4000;

/** The chat window, once a session (or the DEV mock) is there to talk on. */
export function CampaignChat({ placement }: { placement: ChatPlacement }) {
  const session = useChatSession();
  return session ? <ChatWindow session={session} placement={placement} /> : null;
}

/** The window itself: lines, channel tabs, and the input or key hints. */
function ChatWindow({ session, placement }: { session: ConquestSessionPort; placement: ChatPlacement }) {
  const chat = useChatState(session);
  const [tab, setTab] = useState<ChatChannel>("all");
  const [typing, setTyping] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [notice, showNotice] = useBarNotice(chat.notice);
  // The last line sent, given back to the input when the server refuses it (too long, too fast) so it is not lost.
  const lastSent = useRef<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  useEffect(() => {
    if (!chat.notice || lastSent.current === null) return;
    setRestored(lastSent.current);
    lastSent.current = null;
    setTyping(true);
  }, [chat.notice]);
  const start = useCallback((channel?: ChatChannel) => {
    if (channel) setTab(channel);
    setTyping(true);
  }, []);
  useChatHotkeys(placement, typing, start);
  const [peek, peekAfterSend] = useChatPeek(chat.lines, chat.presence, typing);
  useEffect(() => {
    if (typing) inputRef.current?.focus();
  }, [typing]);

  if (!typing && peek === "hidden") return null;
  const rows = ChatRows.instance.withPresence(chat.lines, ChatRows.instance.build(chat.lines, chat.viewer, tab), chat.presence);
  const pickTab = (channel: ChatChannel) => {
    playClickSound("soft");
    start(channel);
  };
  const send = (text: string) => {
    const sent = session.say(tab, text);
    if (!sent) showNotice("Not connected");
    else peekAfterSend();
    lastSent.current = sent ? text : null;
    setRestored(null);
    return sent;
  };
  const tabs = <ChatTabs tab={tab} onPick={pickTab} />;
  const state = typing ? " is-typing" : peek === "fading" ? " is-peek is-fading" : peek === "shown" ? " is-peek" : "";
  return (
    <div className={`cc cc--${placement}${state}`} aria-label="Chat">
      {placement === "map" && typing ? tabs : null}
      <ChatLines rows={rows} visible={ROWS[placement]} empty={placement === "lobby"} onClick={() => start()} />
      <div className={`cc-bar${notice ? " has-notice" : ""}`}>
        {typing ? <ChatInput key={restored ?? ""} inputRef={inputRef} tab={tab} initial={restored ?? ""} onSend={send} onDone={() => setTyping(false)} /> : null}
        {notice ? <span className="cc-notice">{notice}</span> : null}
        {!typing && !notice ? <span className="cc-hint">Enter to chat</span> : null}
      </div>
      {placement === "lobby" && typing ? tabs : null}
    </div>
  );
}

/** The held lines, scrollable past `visible` rows, or an empty note in the lobby. */
function ChatLines(props: { rows: ChatRow[]; visible: number; empty: boolean; onClick: () => void }) {
  const { rows, visible, empty, onClick } = props;
  const [ref, onScroll] = useStickToBottom(rows.at(-1)?.key ?? "");
  return (
    <div
      ref={ref}
      className="cc-ms"
      style={{ "--cc-rows": visible } as CSSProperties}
      onScroll={onScroll}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {rows.length === 0 && empty ? <div className="cc-m is-empty">No messages yet</div> : null}
      {rows.map((row) => (
        <div key={row.key} className={`cc-m${row.system ? " cc-m--sys" : ""}`}>
          {row.tag ? <span className="cc-tag">[{row.tag}]</span> : null}
          <span className={`cc-n cc-n--${row.tone}`}>{row.name}</span>
          <span className="cc-t">{row.text}</span>
        </div>
      ))}
    </div>
  );
}

/** Keeps the lines on the newest one as they arrive, unless the reader scrolled back. Keyed by the newest line, so
 * it re-pins even once the history is full and its length stops changing. */
function useStickToBottom(newest: string): [RefObject<HTMLDivElement | null>, () => void] {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [newest]);
  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  }, []);
  return [ref, onScroll];
}

/** The All and Team tabs; the open tab is the channel you send on. */
function ChatTabs({ tab, onPick }: { tab: ChatChannel; onPick: (channel: ChatChannel) => void }) {
  const channels: [ChatChannel, string][] = [
    ["all", "All"],
    ["team", "Team"],
  ];
  return (
    <div className="cc-tabs" role="tablist">
      {channels.map(([channel, label]) => (
        <button
          key={channel}
          type="button"
          role="tab"
          aria-selected={tab === channel}
          className={tab === channel ? "is-on" : ""}
          onMouseEnter={playHoverSound}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(channel)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** The text field: Enter sends, Escape or Enter on an empty line stops typing. */
function ChatInput(props: {
  inputRef: RefObject<HTMLInputElement | null>;
  tab: ChatChannel;
  onSend: (text: string) => boolean;
  onDone: () => void;
  /** A refused line to edit and send again. */
  initial?: string;
}) {
  const [draft, setDraft] = useState(props.initial ?? "");
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Tab") event.preventDefault();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onDone();
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (draft.trim() !== "" && !props.onSend(draft)) return;
    setDraft("");
    props.onDone();
  };
  return (
    <input
      ref={props.inputRef}
      className="cc-in"
      value={draft}
      maxLength={MAX_CHAT_CHARS}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={props.onDone}
      placeholder={props.tab === "team" ? "Message team" : "Message all"}
      aria-label="Chat message"
    />
  );
}

/** The bar note: the server's latest refusal, or a local one, for a few seconds each. */
function useBarNotice(server: ChatNotice | null): [string | null, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (server && Date.now() - server.at < NOTICE_MS) setText(ChatRows.instance.refusal(server.reason));
  }, [server]);
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setText(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, setText];
}

/** Enter starts typing (and T on the map, on the Team tab) when no control or dialog has the key. */
function useChatHotkeys(placement: ChatPlacement, typing: boolean, start: (channel?: ChatChannel) => void): void {
  useEffect(() => {
    if (typing) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      if (!keyIsFree(event.target)) return;
      if (event.key === "Enter") {
        event.preventDefault();
        start();
      } else if (placement === "map" && event.key.toLowerCase() === "t") {
        event.preventDefault();
        start("team");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [placement, typing, start]);
}

/** True when the key is not meant for a field, a focused control, or an open dialog. */
function keyIsFree(target: EventTarget | null): boolean {
  if (isTextField(target)) return false;
  if (target instanceof Element && target.closest("button, a, select, [role='dialog']")) return false;
  return document.querySelector(".bf-dim") === null;
}
