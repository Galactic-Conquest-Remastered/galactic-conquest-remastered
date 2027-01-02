// The Escape menu's Save and Load dialogs: the running campaign's saves, and the confirms before anything is lost.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { defaultSaveName, MAX_SAVE_NAME, overriddenSaveName } from "../app/saveFormat";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import type { SaveAction, SaveSummary } from "../net/wire/http.js";
import { BfButton, BfDialog, ConfirmDialog, useDialogClose } from "../ui/BfDialog";
import { PlusIcon } from "../ui/icons";
import { NameDialog } from "../ui/NameDialog";
import { SaveRow } from "../ui/SaveRow";
import "./SaveFilesDialog.css";

export type SaveFilesMode = "save" | "load";

type SaveFilesDialogProps = {
  mode: SaveFilesMode;
  campaignName: string;
  turn: number;
  /** Back or Escape. */
  onClose: () => void;
  /** A save was loaded, so there is nothing to go back to. */
  onLoaded: () => void;
};

/** The prompt over the list, about one save. */
type Prompt = { kind: "override" | "delete" | "load" | "rename"; save: SaveSummary } | null;

// Save makes, overrides, renames and deletes saves; Load loads and deletes them.
export function SaveFilesDialog({ mode, campaignName, turn, onClose, onLoaded }: SaveFilesDialogProps) {
  const { saves, error, busy, send } = useSaves();
  const [picked, setPicked] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<Prompt>(null);
  // Null until the player types, so the offered name follows the turn and the saves already there.
  const [typed, setTyped] = useState<string | null>(null);
  const [closing, dismiss] = useDialogClose(onClose);
  const names = (saves ?? []).map((save) => save.name);
  const name = typed ?? defaultSaveName(campaignName, turn, names);
  const title = mode === "save" ? "Save game" : "Load game";

  /** Saves the running game under the name in the box. */
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy || !saves) return;
    const made = await send({ type: "create", name: name.trim() });
    if (!made) return;
    setTyped(null);
    setPicked(made[0]?.id ?? null);
  }

  /** Does what the confirm on screen asked about. */
  async function confirmed() {
    if (!prompt) return;
    const { kind, save } = prompt;
    setPrompt(null);
    if (kind === "delete") await send({ type: "delete", saveId: save.id });
    if (kind === "override") {
      const others = (saves ?? []).filter((row) => row.id !== save.id).map((row) => row.name);
      await send({ type: "overwrite", saveId: save.id, name: overriddenSaveName(save, campaignName, turn, others) });
    }
    if (kind === "load" && (await send({ type: "load", saveId: save.id }))) onLoaded();
  }

  /** The buttons of the selected row. */
  function actions(save: SaveSummary) {
    const ask = (kind: NonNullable<Prompt>["kind"]) => () => setPrompt({ kind, save });
    return (
      <>
        {mode === "save" ? (
          <>
            <BfButton disabled={busy} onClick={ask("override")}>
              Override
            </BfButton>
            <BfButton disabled={busy} onClick={ask("rename")}>
              Rename
            </BfButton>
          </>
        ) : (
          <BfButton disabled={busy} onClick={ask("load")}>
            Load
          </BfButton>
        )}
        <BfButton kind="bad" disabled={busy} onClick={ask("delete")}>
          Delete
        </BfButton>
      </>
    );
  }

  return (
    <>
      <BfDialog
        aur={title}
        title={title}
        closeOnBackdrop={false}
        closing={closing}
        // Escape leaves the prompt on top first, then the dialog.
        onCancel={() => (prompt ? setPrompt(null) : dismiss())}
      >
        {mode === "save" ? (
          <form className="sf-new" onSubmit={(event) => void create(event)}>
            <span className="sf-plus" aria-hidden="true">
              <PlusIcon size={20} />
            </span>
            <input
              className="sf-name"
              aria-label="New save name"
              autoComplete="off"
              spellCheck={false}
              maxLength={MAX_SAVE_NAME}
              value={name}
              onChange={(event) => setTyped(event.target.value)}
            />
            <BfButton type="submit" disabled={busy || !saves || !name.trim()}>
              Save
            </BfButton>
          </form>
        ) : null}
        {error ? (
          <p className="sf-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="sf-list">
          {!saves ? (
            error ? null : <div className="sf-note">Reading saves</div>
          ) : saves.length === 0 ? (
            <div className="sf-note">No saves yet</div>
          ) : (
            saves.map((save) => (
              <SaveRow
                key={save.id}
                name={save.name}
                turn={save.turn}
                savedAt={save.savedAt}
                selected={picked === save.id}
                onSelect={() => setPicked(save.id)}
              >
                {actions(save)}
              </SaveRow>
            ))
          )}
        </div>
        <div className="bf-dlg-acts">
          <BfButton onClick={dismiss}>Back</BfButton>
        </div>
      </BfDialog>
      {prompt?.kind === "override" ? (
        <ConfirmDialog
          aur="Override save"
          title="Override save?"
          detail={`${prompt.save.name} is replaced by the current game.`}
          confirm="Override"
          kind="bad"
          onCancel={() => setPrompt(null)}
          onConfirm={() => void confirmed()}
        />
      ) : null}
      {prompt?.kind === "delete" ? (
        <ConfirmDialog
          aur="Delete save"
          title="Delete save?"
          detail={`${prompt.save.name} cannot be brought back.`}
          confirm="Delete"
          kind="bad"
          onCancel={() => setPrompt(null)}
          onConfirm={() => void confirmed()}
        />
      ) : null}
      {prompt?.kind === "load" ? (
        <ConfirmDialog
          aur="Load save"
          title="Load save?"
          detail="Progress that is not in a save is lost."
          confirm="Load"
          onCancel={() => setPrompt(null)}
          onConfirm={() => void confirmed()}
        />
      ) : null}
      {prompt?.kind === "rename" ? (
        <NameDialog
          aur="Rename save"
          title="Rename save"
          initial={prompt.save.name}
          onCancel={() => setPrompt(null)}
          onRename={(next) => {
            const saveId = prompt.save.id;
            setPrompt(null);
            void send({ type: "rename", saveId, name: next });
          }}
        />
      ) : null}
    </>
  );
}

/** The campaign's saves as the server holds them; `send` changes them and answers with the new list, or null on failure. */
function useSaves() {
  const session = useConquestSession();
  const [saves, setSaves] = useState<SaveSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = useCallback(
    async (action: SaveAction): Promise<SaveSummary[] | null> => {
      if (!session) return null;
      setBusy(true);
      setError(null);
      const result = await session.saves(action);
      setBusy(false);
      if (result.isErr) {
        setError(result.error);
        return null;
      }
      setSaves(result.value.saves);
      return result.value.saves;
    },
    [session],
  );

  useEffect(() => {
    void send({ type: "list" });
  }, [send]);

  return { saves, error, busy, send };
}
