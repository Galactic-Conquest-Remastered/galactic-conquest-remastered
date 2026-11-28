// Holds one optional left-stack notice and lets it slide out after its condition turns off.
import { cloneElement, type ReactElement } from "react";
import { usePresence } from "./hud/usePresence.js";

type LeavingProps = { leaving?: boolean };

type NoticeSlotProps = {
  /** The notice while it should show; null to slide it out. */
  children: ReactElement<LeavingProps> | null;
};

/** Renders the notice, then its last version with `leaving` set until the slide-out ends. */
export function NoticeSlot({ children }: NoticeSlotProps) {
  const entries = usePresence(children ? [children] : NO_NOTICE, slotKey);
  return <>{entries.map((entry) => cloneElement(entry.item, { key: entry.key, leaving: entry.leaving }))}</>;
}

const NO_NOTICE: ReactElement<LeavingProps>[] = [];

// Every slot holds one notice, so one key.
function slotKey(): string {
  return "notice";
}
