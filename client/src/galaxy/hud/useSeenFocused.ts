// Holds a notice back until the app window has been focused, so a player in the match finds it on return.
import { useState } from "react";
import { useAppFocused } from "../../ui/appFocus";

/** True once the window has been focused while `key` was current; it stays true after focus leaves. */
export function useSeenFocused(key: string | null): boolean {
  const focused = useAppFocused();
  const [seenKey, setSeenKey] = useState<string | null>(null);
  if (focused && key !== null && seenKey !== key) setSeenKey(key);
  return key !== null && seenKey === key;
}
