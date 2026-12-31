// The server's reason for a panel's last refused command.
import { useCallback, useState } from "react";
import { CommandErrorText } from "../CommandErrorText.js";
import type { CommandTask } from "../PendingCommands.js";

/** The last refusal's text, and a reporter that clears it and records the next one. */
export function useCommandError(): [string | null, (task: CommandTask) => void] {
  const [error, setError] = useState<string | null>(null);
  const report = useCallback((task: CommandTask) => {
    setError(null);
    void task.then((result) => {
      if (result.isErr) setError(CommandErrorText.instance.of(result.error));
    });
  }, []);
  return [error, report];
}
