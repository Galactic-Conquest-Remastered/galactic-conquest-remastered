// Battlefront II confirm dialog: dimmed menu, hairline panel, clipped actions.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DotRing } from "./DotRing";
import { playClickSound, playHoverSound } from "./sounds";
import type { IoiAbsence } from "../mods/catalog/supportedIoi.js";
import "./BfDialog.css";

const DIALOG_EXIT_MS = 180;

// Plays the 180ms modal exit animation before calling onClose.
export function useDialogClose(onClose: () => void): [boolean, () => void] {
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const dismiss = useCallback(() => {
    if (timer.current !== undefined) return;
    if (reduced) {
      onClose();
      return;
    }
    setClosing(true);
    timer.current = window.setTimeout(onClose, DIALOG_EXIT_MS);
  }, [onClose, reduced]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return [closing, dismiss];
}

type BfDialogProps = {
  aur: string;
  title: ReactNode;
  children: ReactNode;
  onCancel: () => void;
  // `menu` is a column of rows on the left of the screen, with no card around it.
  size?: "default" | "narrow" | "wide" | "menu";
  // When false, a click on the dim stays put; Escape still cancels.
  closeOnBackdrop?: boolean;
  // Controlled exit state when parent action buttons trigger close.
  closing?: boolean;
};

// Centers a BF II modal over a blurred, dimmed backdrop with enter and exit motion.
export function BfDialog({
  aur,
  title,
  children,
  onCancel,
  size = "default",
  closeOnBackdrop = true,
  closing: controlledClosing,
}: BfDialogProps) {
  const [internalClosing, internalDismiss] = useDialogClose(onCancel);
  const isClosing = controlledClosing ?? internalClosing;
  const triggerCancel = controlledClosing !== undefined ? onCancel : internalDismiss;

  useEffect(() => {
    // Escape closes the prompt the same way Cancel does.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        triggerCancel();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [triggerCancel]);

  const node = (
    <div
      className={`bf-dim${size === "menu" ? " bf-dim--menu" : ""}${isClosing ? " is-closing" : ""}`}
      role="presentation"
      onClick={closeOnBackdrop ? triggerCancel : undefined}
    >
      <div
        className={`bf-dlg${size === "default" ? "" : ` bf-dlg--${size}`}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bf-dlg-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="bf-dlg-aur">{aur}</div>
        <h1 id="bf-dlg-title">{title}</h1>
        {children}
      </div>
    </div>
  );
  // Topmost stage wins so dialogs open above full-screen overlays such as the map editor.
  const stages = document.querySelectorAll(".stage-scaler");
  const stage = stages[stages.length - 1];
  // That stage can leave in the same commit as this dialog opens (the Settings overlay closing); then pick again.
  const [, pickAgain] = useState(0);
  useLayoutEffect(() => {
    if (stage && !stage.isConnected) pickAgain((n) => n + 1);
  });
  return stage ? createPortal(node, stage) : node;
}

type BfButtonProps = {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  kind?: "plain" | "hot" | "bad";
  disabled?: boolean;
};

// Clipped-corner menu button used inside dialogs.
export function BfButton({
  children,
  onClick,
  type = "button",
  kind = "plain",
  disabled,
}: BfButtonProps) {
  return (
    <button
      type={type}
      className={`bf-btn${kind === "hot" ? " bf-btn--hot" : ""}${kind === "bad" ? " bf-btn--bad" : ""}`}
      disabled={disabled}
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}

export type JoinDialogPayload = {
  joinCode: string;
  password?: string;
  /** Set from the I'm hosting tab: signs this seat in as the campaign's host. */
  hostAccess?: { password: string; bootstrapToken?: string };
};

/** Join dialog tabs: join as a player, or rejoin the campaign you host. */
type JoinTab = "join" | "host";

type JoinDialogProps = {
  onCancel: () => void;
  onJoin: (payload: JoinDialogPayload) => void;
  busy?: boolean;
  errorMessage?: string | null;
  /** Puts focus in the join password field, e.g. after the server asked for one. */
  focusPassword?: boolean;
};

// Asks for a join code and join password (plus host password and bootstrap token when hosting), then hands off to JoinFlow.
export function JoinDialog({ onCancel, onJoin, busy, errorMessage, focusPassword }: JoinDialogProps) {
  const [tab, setTab] = useState<JoinTab>("join");
  const [joinCode, setJoinCode] = useState("");
  const [joinPassword, setJoinPassword] = useState("");
  const [hostPassword, setHostPassword] = useState("");
  const [bootstrapToken, setBootstrapToken] = useState("");
  const passwordFirst = Boolean(focusPassword);

  /** Submits the trimmed fields of the open tab. */
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = joinCode.trim();
    if (!code) return;
    const password = joinPassword.trim();
    const host = hostPassword.trim();
    const token = bootstrapToken.trim();
    onJoin({
      joinCode: code,
      ...(password ? { password } : {}),
      ...(tab === "host" && host ? { hostAccess: { password: host, ...(token ? { bootstrapToken: token } : {}) } } : {}),
    });
  }

  return (
    <BfDialog aur="Join campaign" title="Enter join code" size="narrow" closeOnBackdrop={false} onCancel={onCancel}>
      <div className="bf-dlg-tabs" role="tablist" aria-label="Join as">
        <DialogTab active={tab === "join"} onPick={() => setTab("join")}>
          Join
        </DialogTab>
        <DialogTab active={tab === "host"} onPick={() => setTab("host")}>
          I'm hosting
        </DialogTab>
      </div>
      <form className="bf-dlg-form bf-dlg-form--join" onSubmit={onSubmit}>
        {/* Remounted per tab so the old stack's whole (padded) area repaints; WebView2 left stale input edges. */}
        <div className="bf-dlg-fields" key={tab}>
          <DialogField label="Join code" value={joinCode} onChange={setJoinCode} autoFocus={!passwordFirst} />
          <DialogField
            label="Join password (optional)"
            secret
            value={joinPassword}
            onChange={setJoinPassword}
            autoFocus={passwordFirst}
          />
          {tab === "host" ? (
            <>
              <DialogField label="Host password" secret value={hostPassword} onChange={setHostPassword} />
              <DialogField label="Bootstrap token (first time only)" secret value={bootstrapToken} onChange={setBootstrapToken} />
            </>
          ) : null}
        </div>
        {errorMessage ? <p className="bf-dlg-detail">{errorMessage}</p> : null}
        <div className="bf-dlg-acts">
          <BfButton type="submit" disabled={busy}>
            Join campaign
          </BfButton>
          <BfButton onClick={onCancel} disabled={busy}>
            Cancel
          </BfButton>
        </div>
      </form>
    </BfDialog>
  );
}

type ListedJoinDialogProps = {
  /** Name of the campaign picked in the Lobbies tab. */
  campaignName: string;
  /** Join code built from the listing. */
  joinCode: string;
  onCancel: () => void;
  onJoin: (payload: JoinDialogPayload) => void;
  busy?: boolean;
  errorMessage?: string | null;
};

// Joins a campaign picked in the Lobbies tab: the code comes from the listing, so it asks only for the optional password.
export function ListedJoinDialog({ campaignName, joinCode, onCancel, onJoin, busy, errorMessage }: ListedJoinDialogProps) {
  const [joinPassword, setJoinPassword] = useState("");

  /** Submits the listing's code with the trimmed password. */
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = joinPassword.trim();
    onJoin({ joinCode, ...(password ? { password } : {}) });
  }

  return (
    <BfDialog aur="Join campaign" title={campaignName} size="narrow" closeOnBackdrop={false} onCancel={onCancel}>
      <form className="bf-dlg-form bf-dlg-form--join" onSubmit={onSubmit}>
        <div className="bf-dlg-fields bf-dlg-fields--single">
          <DialogField label="Join password (optional)" secret value={joinPassword} onChange={setJoinPassword} autoFocus />
        </div>
        {errorMessage ? <p className="bf-dlg-detail">{errorMessage}</p> : null}
        <div className="bf-dlg-acts">
          <BfButton type="submit" disabled={busy}>
            Join
          </BfButton>
          <BfButton onClick={onCancel} disabled={busy}>
            Cancel
          </BfButton>
        </div>
      </form>
    </BfDialog>
  );
}

type DialogTabProps = { active: boolean; onPick: () => void; children: ReactNode };

// Dialog header tab: muted idle, white with an underline when selected, amber on hover.
function DialogTab({ active, onPick, children }: DialogTabProps) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      className={`bf-dlg-tab${active ? " is-on" : ""}`}
      onMouseEnter={playHoverSound}
      onClick={() => {
        if (active) return;
        playClickSound("soft");
        onPick();
      }}
    >
      {children}
    </button>
  );
}

type DialogFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  secret?: boolean;
  autoFocus?: boolean;
};

// One dialog text field; the label is its placeholder and accessible name.
export function DialogField({ label, value, onChange, secret, autoFocus }: DialogFieldProps) {
  return (
    <input
      className="bf-dlg-tx"
      type={secret ? "password" : "text"}
      aria-label={label}
      placeholder={label}
      autoComplete="off"
      spellCheck={false}
      autoFocus={autoFocus}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export type UnsyncedPlayer = {
  id: string;
  name: string;
  synced: number;
  total: number;
};

type StartWithoutDialogProps = {
  players: UnsyncedPlayer[];
  total: number;
  onKick: (id: string) => void;
  onStart: () => void;
  onWait: () => void;
};

// Host start prompt when someone is still downloading mods.
export function StartWithoutDialog({ players, total, onKick, onStart, onWait }: StartWithoutDialogProps) {
  return (
    <BfDialog aur="Start campaign" title="Start without everyone?" size="wide" onCancel={onWait}>
      <p>
        {players.length} of {total} players have not finished syncing mods. They stay in the lobby and
        join once their mods are done.
      </p>
      <div className="bf-dlg-th">
        <span className="bf-c1">Player</span>
        <span className="bf-c2">Progress</span>
        <span className="bf-c4" />
      </div>
      {players.map((player) => (
        <div key={player.id} className="bf-dlg-rw">
          <span className="bf-c1">{player.name}</span>
          <span className="bf-c2">
            {player.synced}/{player.total} mods downloaded
          </span>
          <span className="bf-c4">
            <button type="button" className="bf-kick" onClick={() => onKick(player.id)}>
              Kick
            </button>
          </span>
        </div>
      ))}
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onStart}>
          Start without them
        </BfButton>
        <BfButton onClick={onWait}>Wait</BfButton>
      </div>
    </BfDialog>
  );
}

type ConfirmDialogProps = {
  aur: string;
  title: string;
  detail?: string;
  confirm: string;
  kind?: "plain" | "hot" | "bad";
  onConfirm: () => void;
  onCancel: () => void;
};

// Short confirm with an optional centered prompt line.
export function ConfirmDialog({
  aur,
  title,
  detail,
  confirm,
  kind = "hot",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <BfDialog aur={aur} title={title} size="narrow" onCancel={onCancel}>
      {detail ? <p>{detail}</p> : null}
      <div className="bf-dlg-acts">
        <BfButton kind={kind} onClick={onConfirm}>
          {confirm}
        </BfButton>
        <BfButton onClick={onCancel}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

type PauseDialogProps = {
  /** What the menu is headed; the map editor has nothing to pause and names itself. */
  title?: string;
  onSettings: () => void;
  /** Given only to the host. */
  onSave?: () => void;
  /** Given only to a singleplayer host: a campaign with others loads before it is hosted. */
  onLoad?: () => void;
  onQuit: () => void;
  onCancel: () => void;
};

// The Escape menu of the galaxy map and map editor: BF II's left stack of rows, Resume first and Quit set apart.
export function PauseDialog({ title = "Paused", onSettings, onSave, onLoad, onQuit, onCancel }: PauseDialogProps) {
  return (
    <BfDialog aur={title} title={title} size="menu" onCancel={onCancel}>
      <div className="bf-menu">
        <BfButton onClick={onCancel}>Resume</BfButton>
        {onSave ? <BfButton onClick={onSave}>Save</BfButton> : null}
        {onLoad ? <BfButton onClick={onLoad}>Load</BfButton> : null}
        <BfButton onClick={onSettings}>Settings</BfButton>
      </div>
      <div className="bf-menu">
        <BfButton onClick={onQuit}>Quit</BfButton>
      </div>
    </BfDialog>
  );
}

type NoticeDialogProps = {
  aur: string;
  title: string;
  // Error text from Kyber; shown only for failures the player has to read.
  detail?: string;
  onClose: () => void;
};

// One-button notice, same card as the other prompts.
type ConnectionDialogProps = {
  aur: string;
  title: string;
  detail?: string;
  onReconnect: () => void;
  onLeave: () => void;
};

// Disconnect prompt: retry resume or return to the hub.
export function ConnectionDialog({
  aur,
  title,
  detail,
  onReconnect,
  onLeave,
}: ConnectionDialogProps) {
  return (
    <BfDialog aur={aur} title={title} size={detail ? "wide" : "narrow"} onCancel={onLeave}>
      {detail ? <p className="bf-dlg-detail">{detail}</p> : null}
      <div className="bf-dlg-acts">
        <BfButton onClick={onReconnect}>Reconnect</BfButton>
        <BfButton onClick={onLeave}>Leave</BfButton>
      </div>
    </BfDialog>
  );
}

export function NoticeDialog({ aur, title, detail, onClose }: NoticeDialogProps) {
  return (
    <BfDialog aur={aur} title={title} size={detail ? "wide" : "narrow"} onCancel={onClose}>
      {detail && <p className="bf-dlg-detail">{detail}</p>}
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onClose}>
          Back
        </BfButton>
      </div>
    </BfDialog>
  );
}

type LoadingDialogProps = {
  aur: string;
  title: string;
  /** Escape abandons the wait; there is no Cancel button. */
  onCancel: () => void;
};

// Holds the screen behind a spinner while something slow starts.
export function LoadingDialog({ aur, title, onCancel }: LoadingDialogProps) {
  return (
    // `closing={false}`: the owner unmounts it, so Escape must not play the exit on its own.
    <BfDialog aur={aur} title={title} size="narrow" closeOnBackdrop={false} closing={false} onCancel={onCancel}>
      <div className="bf-dlg-spin" role="status" aria-label={title}>
        <DotRing />
      </div>
    </BfDialog>
  );
}

type RecommendedModDialogProps = {
  absence: IoiAbsence;
  onMods: () => void;
  onContinue: () => void;
  /** Escape closes the prompt without starting; there is no Cancel button. */
  onDismiss: () => void;
};

// What the IOI warning says for each way a campaign can lack it: the problem, then the player's next step.
const IOI_ABSENCE_COPY: Record<IoiAbsence, { state: string; problem: string; fix: string }> = {
  "not-installed": {
    state: "not installed",
    problem: "Instant Online Improvements is not installed.",
    fix: "Install it on the Mods page and add it to a collection, or select a Battlefront+ collection.",
  },
  "not-collected": {
    state: "not in a collection",
    problem: "Instant Online Improvements is installed, but campaigns only load mods from a collection.",
    fix: "Make a collection with it on the Mods page, then select that collection for this campaign.",
  },
  "not-selected": {
    state: "not selected",
    problem: "Instant Online Improvements is in a collection that is not selected for this campaign.",
    fix: "Select that collection, or one with Battlefront+.",
  },
};

// Warns before a campaign starts when its mods have neither IOI nor Battlefront+.
export function RecommendedModDialog({ absence, onMods, onContinue, onDismiss }: RecommendedModDialogProps) {
  const copy = IOI_ABSENCE_COPY[absence];
  return (
    <BfDialog
      aur="Recommended mods"
      title={`Instant Online Improvements ${copy.state}`}
      size="wide"
      closeOnBackdrop={false}
      onCancel={onDismiss}
    >
      <p>
        {copy.problem} Without it, gameplay breaks badly, especially in singleplayer. {copy.fix}
      </p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onMods}>
          Go to Mods
        </BfButton>
        <BfButton onClick={onContinue}>Confirm &amp; proceed</BfButton>
      </div>
    </BfDialog>
  );
}

type ExpandedMapsIoiDialogProps = {
  /** Version of the IOI release cross-era battles need. */
  supportedVersion: string;
  onMods: () => void;
  onNativeMaps: () => void;
  /** Escape closes the prompt without starting; there is no Cancel button. */
  onDismiss: () => void;
};

// Blocks a campaign start with cross-era battles on when the selected collection lacks the supported IOI; there is no way to proceed.
export function ExpandedMapsIoiDialog({ supportedVersion, onMods, onNativeMaps, onDismiss }: ExpandedMapsIoiDialogProps) {
  return (
    <BfDialog aur="Required mods" title="Cross-era battles need Instant Online Improvements" size="wide" closeOnBackdrop={false} onCancel={onDismiss}>
      <p>
        Cross-era battles are only compatible with Instant Online Improvements {supportedVersion}. Add it to the selected mod
        collection, or turn cross-era battles off.
      </p>
      <p className="bf-dlg-note">Battlefront+ is not compatible with Instant Online Improvements.</p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onMods}>
          Go to Mods
        </BfButton>
        <BfButton onClick={onNativeMaps}>Turn off cross-era battles</BfButton>
      </div>
    </BfDialog>
  );
}

type IoiVersionDialogProps = {
  /** Version of the IOI in the selected collection. */
  foundVersion: string;
  /** Version of the IOI release to download instead. */
  supportedVersion: string;
  supportedModId: number;
  onCancel: () => void;
  onContinue: () => void;
};

// Warns before a campaign starts when the selected collection has an IOI version other than the supported one.
export function IoiVersionDialog({ foundVersion, supportedVersion, supportedModId, onCancel, onContinue }: IoiVersionDialogProps) {
  return (
    <BfDialog aur="Recommended mods" title="Unsupported Instant Online Improvements version" size="wide" closeOnBackdrop={false} onCancel={onCancel}>
      <p>
        The selected mod collection has Instant Online Improvements {foundVersion}. Galactic Conquest supports only
        Instant Online Improvements {supportedVersion}. Download that version from Nexus Mods (mod {supportedModId}) and
        add it to the collection, or gameplay may break.
      </p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={onCancel}>
          Cancel
        </BfButton>
        <BfButton onClick={onContinue}>Confirm &amp; proceed</BfButton>
      </div>
    </BfDialog>
  );
}
