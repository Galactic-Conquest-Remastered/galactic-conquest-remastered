// Card click transit: one white frame grows out of the card, chrome fades, next menu mounts.
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { playClickSound } from "./sounds";
import "./menuMotion.css";
import "./cardTransit.css";

const AMBER_OUT_MS = 90;
const HOLD_MS = 90;
const RECT_OUT_MS = 70;
const RECT_FADE_AT_MS = AMBER_OUT_MS + HOLD_MS + 28;
const LEAVE_MS = 240;
// Next menu waits until the frame is gone and the old chrome has finished fading.
export const CARD_BURST_MS = Math.max(
  RECT_FADE_AT_MS + RECT_OUT_MS,
  AMBER_OUT_MS + HOLD_MS + LEAVE_MS,
);

type Rect = { left: number; top: number; width: number; height: number };
type BurstOpts = { fadeUi?: boolean };
type BurstThen = (el: HTMLElement, then: () => void, opts?: BurstOpts) => void;
type TransitPhase = "off" | "grow" | "out";

type CardTransitApi = {
  burstThen: BurstThen;
  backThen: (then: () => void) => void;
  takeDecode: () => boolean;
};

const BACK_OUT_MS = 170;
const BACK_IN_MS = 520;

const CardTransitContext = createContext<CardTransitApi | null>(null);

// Maps an element box into a positioned ancestor's local pixels.
export function localRect(el: HTMLElement, root: HTMLElement): Rect {
  const rr = root.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  const sx = root.offsetWidth / rr.width;
  const sy = root.offsetHeight / rr.height;
  return {
    left: (er.left - rr.left) * sx,
    top: (er.top - rr.top) * sy,
    width: er.width * sx,
    height: er.height * sy,
  };
}

// Aims far past the card so the hairline would grow forever if it did not fade first.
function grownRect(start: Rect): Rect {
  const pad = Math.round(Math.max(start.width, start.height) * 1.15);
  return {
    left: start.left - pad,
    top: start.top - pad,
    width: start.width + pad * 2,
    height: start.height + pad * 2,
  };
}

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type ProviderProps = { children: ReactNode };

// Holds the growing frame above remounting screens.
export function CardTransitProvider({ children }: ProviderProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [phase, setPhase] = useState<TransitPhase>("off");
  const [armed, setArmed] = useState(false);
  const decode = useRef(false);
  const timers = useRef<number[]>([]);
  const raf = useRef(0);
  // True while a burst or back transit runs; later clicks are dropped until it ends.
  const busy = useRef(false);

  const clearTimers = useCallback(() => {
    for (const id of timers.current) window.clearTimeout(id);
    timers.current = [];
    if (raf.current) window.cancelAnimationFrame(raf.current);
    raf.current = 0;
  }, []);

  const burstThen = useCallback<BurstThen>(
    (el, then, opts) => {
      if (busy.current) return;
      playClickSound("hard");
      const fadeUi = opts?.fadeUi !== false;
      const root = stageRef.current;
      if (!root || reducedMotion()) {
        then();
        return;
      }
      clearTimers();
      busy.current = true;
      el.classList.add("is-card-fire");
      const start = localRect(el, root);
      const show = window.setTimeout(() => {
        el.classList.add("is-card-swapped");
        setRect(start);
        setArmed(false);
        setPhase("grow");
      }, AMBER_OUT_MS);
      const grow = window.setTimeout(() => {
        if (fadeUi) {
          el.closest("[data-card-root]")?.classList.add("is-card-leave");
          decode.current = true;
        }
        setArmed(true);
      }, AMBER_OUT_MS + HOLD_MS);
      const fade = window.setTimeout(() => setPhase("out"), RECT_FADE_AT_MS);
      const swap = window.setTimeout(() => then(), CARD_BURST_MS);
      const done = window.setTimeout(() => {
        el.classList.remove("is-card-fire", "is-card-swapped");
        el.closest("[data-card-root]")?.classList.remove("is-card-leave");
        setPhase("off");
        setRect(null);
        setArmed(false);
        decode.current = false;
        busy.current = false;
      }, CARD_BURST_MS + 30);
      timers.current = [show, grow, fade, swap, done];
    },
    [clearTimers],
  );

  const takeDecode = useCallback(() => {
    const next = decode.current;
    decode.current = false;
    return next;
  }, []);

  // Back: old chrome fades out fast, then the previous menu mounts big and shrinks in.
  const backThen = useCallback(
    (then: () => void) => {
      if (busy.current) return;
      playClickSound("soft");
      const root = stageRef.current;
      const chrome = root?.querySelector<HTMLElement>(".menu-chrome");
      if (!root || !chrome || reducedMotion()) {
        then();
        return;
      }
      clearTimers();
      busy.current = true;
      chrome.classList.add("is-back-leave");
      const swap = window.setTimeout(() => {
        then();
        root.classList.add("is-back-in");
      }, BACK_OUT_MS);
      const done = window.setTimeout(() => {
        root.classList.remove("is-back-in");
        busy.current = false;
      }, BACK_OUT_MS + BACK_IN_MS);
      timers.current = [swap, done];
    },
    [clearTimers],
  );

  const api = useMemo(() => ({ burstThen, backThen, takeDecode }), [burstThen, backThen, takeDecode]);
  const box = rect ? (armed || phase === "out" ? grownRect(rect) : rect) : null;
  const rectClass =
    phase === "out"
      ? "card-transit-rect card-transit-rect--out"
      : armed
        ? "card-transit-rect card-transit-rect--grow"
        : "card-transit-rect";

  return (
    <CardTransitContext.Provider value={api}>
      <div className="card-transit-stage" ref={stageRef}>
        {children}
        {box && phase !== "off" ? (
          <div
            className={rectClass}
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            aria-hidden="true"
          />
        ) : null}
      </div>
    </CardTransitContext.Provider>
  );
}

// Reads the card-transit API; missing provider skips motion.
export function useCardTransit(): CardTransitApi {
  const ctx = useContext(CardTransitContext);
  const fallbackThen = useCallback<BurstThen>((_el, then) => {
    playClickSound("hard");
    then();
  }, []);
  const fallbackTake = useCallback(() => false, []);
  const fallbackBack = useCallback((then: () => void) => then(), []);
  return ctx ?? { burstThen: fallbackThen, backThen: fallbackBack, takeDecode: fallbackTake };
}

// Kept for screens that still pass a root ref; the stage overlay owns the box.
export function useCardBurst(_rootRef?: RefObject<HTMLElement | null>) {
  const { burstThen } = useCardTransit();
  return { burstRect: null as Rect | null, burstThen };
}

// Overlay now lives on CardTransitProvider.
export function CardBurstLayer(_props: { rect: Rect | null }) {
  return null;
}
