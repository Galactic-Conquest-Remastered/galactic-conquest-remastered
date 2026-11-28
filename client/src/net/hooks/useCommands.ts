// Returns the typed command senders of the active session.
import type { CampaignCommands } from "../CampaignCommands.js";
import { useConquestSession } from "./ConquestProvider.js";

/** Command senders for the connected session (throws if none). */
export function useCommands(): CampaignCommands {
  const session = useConquestSession();
  if (!session) throw new Error("useCommands requires an active session");
  return session.commands;
}
