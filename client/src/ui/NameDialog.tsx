// A narrow prompt that renames a campaign or a save.
import { useState, type FormEvent } from "react";
import { MAX_SAVE_NAME } from "../app/saveFormat";
import { BfButton, BfDialog } from "./BfDialog";

type NameDialogProps = {
  aur: string;
  title: string;
  initial: string;
  /** Why a name cannot be used, or null when it can. */
  problem?: (name: string) => string | null;
  onRename: (name: string) => void;
  onCancel: () => void;
};

// Enter or Rename sends the trimmed name; an empty or refused one stays in the box.
export function NameDialog({ aur, title, initial, problem, onRename, onCancel }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const refused = trimmed ? (problem?.(trimmed) ?? null) : null;

  /** Submits a usable name. */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (trimmed && !refused) onRename(trimmed);
  }

  return (
    <BfDialog aur={aur} title={title} size="narrow" closeOnBackdrop={false} onCancel={onCancel}>
      <form className="bf-dlg-form" onSubmit={submit}>
        <input
          className="bf-dlg-tx bf-dlg-tx--name"
          aria-label="Name"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          maxLength={MAX_SAVE_NAME}
          value={name}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
        {refused ? <p className="bf-dlg-refused">{refused}</p> : null}
        <div className="bf-dlg-acts">
          <BfButton type="submit" disabled={!trimmed || refused !== null}>
            Rename
          </BfButton>
          <BfButton onClick={onCancel}>Cancel</BfButton>
        </div>
      </form>
    </BfDialog>
  );
}
