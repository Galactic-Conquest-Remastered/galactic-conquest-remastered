// Undo/redo history for the map editor draft: snapshots of the immutable draft, with quick edits merged into one step.
import { useCallback, useReducer, type SetStateAction } from "react";

/** Edits closer together than this (ms) merge into one undo step, so a drag or a typing burst undoes at once. */
const COALESCE_MS = 500;
/** Steps kept before the oldest drop off. */
const HISTORY_LIMIT = 200;

/** Draft plus the snapshots before and after it. */
type History<T> = {
  past: T[];
  present: T;
  future: T[];
  /** Time of the last edit, or 0 after undo, redo, or reset (so the next edit starts a fresh step). */
  lastEditAt: number;
};

type Action<T> =
  | { kind: "edit"; at: number; update: (current: T) => T }
  | { kind: "undo" }
  | { kind: "redo" };

// Applies one action to the history; pure, so React may replay it.
export function historyReducer<T>(state: History<T>, action: Action<T>): History<T> {
  if (action.kind === "edit") {
    const next = action.update(state.present);
    if (Object.is(next, state.present)) return state;
    const merge = state.past.length > 0 && action.at - state.lastEditAt < COALESCE_MS;
    if (merge) return { ...state, present: next, future: [], lastEditAt: action.at };
    return {
      past: [...state.past, state.present].slice(-HISTORY_LIMIT),
      present: next,
      future: [],
      lastEditAt: action.at,
    };
  }
  if (action.kind === "undo") {
    const previous = state.past[state.past.length - 1];
    if (previous === undefined) return state;
    return {
      past: state.past.slice(0, -1),
      present: previous,
      future: [state.present, ...state.future],
      lastEditAt: 0,
    };
  }
  const next = state.future[0];
  if (next === undefined) return state;
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
    lastEditAt: 0,
  };
}

/** Draft state with undo and redo; `setDraft` takes the same updater or value as a `useState` setter. */
export function useDraftHistory<T>(initial: T) {
  const [state, dispatch] = useReducer(historyReducer<T>, {
    past: [],
    present: initial,
    future: [],
    lastEditAt: 0,
  } as History<T>);

  const setDraft = useCallback((update: SetStateAction<T>) => {
    dispatch({
      kind: "edit",
      at: Date.now(),
      update: (current) => (typeof update === "function" ? (update as (c: T) => T)(current) : update),
    });
  }, []);
  const undo = useCallback(() => dispatch({ kind: "undo" }), []);
  const redo = useCallback(() => dispatch({ kind: "redo" }), []);

  return {
    draft: state.present,
    setDraft,
    undo,
    redo,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
