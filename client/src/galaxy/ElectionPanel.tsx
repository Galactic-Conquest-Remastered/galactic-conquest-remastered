// Election tab: standing call, then timed commander ballot.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CommandErrorText } from "../net/CommandErrorText.js";
import { useCommands } from "../net/hooks/useCommands.js";
import type { CommandTask } from "../net/PendingCommands.js";
import { ServerClock } from "../net/ServerClock.js";
import { playClickSound, playHoverSound } from "../ui/sounds";
import { callTooLate, callWait } from "./model/electionNotices.js";
import type { ElectionViewState } from "./model/types.js";
import { ScreenBackdrop } from "./ScreenBackdrop";
import "../ui/menuMotion.css";
import "./ElectionPanel.css";

type ElectionPanelProps = {
  election: ElectionViewState;
  canCallElection: boolean;
  /** True when the viewer currently commands their side (cannot stand or call elections). */
  isCommander?: boolean;
  /** Current campaign turn, for the turns left on a call cooldown. */
  turn: number;
  /** Seconds left on the turn clock, for the late-turn call cutoff. */
  turnSecondsLeft: number;
  /** Optional: Escape leaves elections. No Back button is rendered. */
  onBack?: () => void;
};

// Formats seconds as mm:ss for ballot countdown.
function formatRemain(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

// Full-screen election call and ballot over the galaxy stage.
export function ElectionPanel({
  election,
  canCallElection,
  isCommander = false,
  turn,
  turnSecondsLeft,
  onBack,
}: ElectionPanelProps) {
  const commands = useCommands();
  const [selectedId, setSelectedId] = useState(
    election.myBallotCandidateId ?? election.candidates[0]?.id ?? "",
  );
  const [ballotSeconds, setBallotSeconds] = useState(election.ballotSecondsLeft);
  const [moveError, setMoveError] = useState<string | null>(null);

  const candidateIds = election.candidates.map((candidate) => candidate.id).join(",");
  useEffect(() => {
    setSelectedId((current) =>
      election.myBallotCandidateId ?? (candidateIds.split(",").includes(current) ? current : election.candidates[0]?.id ?? ""),
    );
  }, [candidateIds, election.myBallotCandidateId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (election.status !== "ballot") return;
    const tick = () => {
      setBallotSeconds(
        ServerClock.instance.secondsUntil(election.ballotEndsAtMs),
      );
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [election.ballotEndsAtMs, election.status]);

  // Escape returns to Move fleet; HUD tabs also leave.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onBack?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  /** Shows the server's reason when a command is refused. */
  function report(task: CommandTask) {
    setMoveError(null);
    void task.then((result) => {
      if (result.isErr) setMoveError(CommandErrorText.instance.of(result.error));
    });
  }

  /** Starts a commander election petition for the viewer's side. */
  function callElection() {
    report(commands.callElection());
  }

  /** Adds the viewer to the standing petition, or to the running ballot. */
  function stand() {
    report(commands.stand());
  }

  /** Casts a secret ballot for the selected candidate. */
  function vote() {
    if (!selectedId) return;
    report(commands.castBallot(selectedId));
  }

  return (
    <section className="gx-elec" aria-label="Election">
      <ScreenBackdrop />
      {moveError ? <div className="gx-elec-err gx-hit">{moveError}</div> : null}
      <div className="gx-elec-stage">
        {election.status === "petition" ? (
          <CallCard election={election} isCommander={isCommander} onStand={stand} />
        ) : null}
        {election.status === "ballot" ? (
          <BallotCard
            election={election}
            isCommander={isCommander}
            seconds={ballotSeconds}
            totalSeconds={election.ballotTotalSeconds}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onVote={vote}
            onJoin={stand}
          />
        ) : null}
        {election.status === "idle" ? (
          <IdleCard
            election={election}
            canCallElection={canCallElection}
            isCommander={isCommander}
            turn={turn}
            tooLate={callTooLate(election, turnSecondsLeft)}
            onCall={callElection}
          />
        ) : null}
      </div>
    </section>
  );
}

type CallCardProps = {
  election: ElectionViewState;
  isCommander: boolean;
  onStand: () => void;
};

// Centered petition card before the ballot opens.
function CallCard({ election, isCommander, onStand }: CallCardProps) {
  return (
    <div className="gx-elec-box gx-elec-box--call gx-hit menu-enter-fade">
      <header className="gx-elec-hd">
        <div>
          <div className="gx-elec-live">
            <i aria-hidden="true" />
            Call in progress
          </div>
          <div className="gx-elec-aur">Petition</div>
          <h2>Election call</h2>
        </div>
      </header>
      <div className="gx-elec-call-body">
        <div className="gx-elec-k">Standing</div>
        <div className="gx-elec-big">
          <b>{election.standingCount}</b>
          <span>of {election.standingNeed}</span>
        </div>
        <div className="gx-elec-seg" aria-hidden="true">
          {Array.from({ length: election.standingNeed }, (_, index) => (
            <i key={index} className={index < election.standingCount ? "is-on" : ""} />
          ))}
        </div>
        <div className="gx-elec-foot">
          <div className="gx-elec-note">Ballot opens at {election.standingNeed}</div>
          <button
            type="button"
            className="gx-elec-act"
            disabled={isCommander}
            onMouseEnter={isCommander ? undefined : playHoverSound}
            onClick={isCommander ? undefined : withClick(onStand)}
          >
            Stand
          </button>
        </div>
      </div>
    </div>
  );
}

type IdleCardProps = {
  election: ElectionViewState;
  canCallElection: boolean;
  isCommander: boolean;
  turn: number;
  /** The turn ends before a full ballot plus the margin could finish. */
  tooLate: boolean;
  onCall: () => void;
};

// Wraps a button action with the menu soft click.
function withClick(action: () => void): () => void {
  return () => {
    playClickSound("soft");
    action();
  };
}


// Explains why a petition cannot be called from the resting election screen.
function callBlockedNote(election: ElectionViewState, tooLate: boolean, isCommander: boolean): string {
  if (isCommander) return "Commanders cannot call elections";
  if (tooLate || election.callBlockReason === "too-late") {
    return `Calls close ${election.callCutoffSeconds ?? election.ballotTotalSeconds} s before the turn ends`;
  }
  switch (election.callBlockReason) {
    case "team-too-small":
      return `Requires at least ${election.petitionMinimum} players on your side (${election.teamPlayerCount}/${election.petitionMinimum})`;
    case "immunity":
      return `Calls reopen on turn ${election.immuneUntilTurn}`;
    case "cooldown":
      return `Calls reopen on turn ${election.cooldownUntilTurn}`;
    default:
      return "Petition for a new commander";
  }
}

// Resting state with the call action and any call cooldown; commander info stays out of menus.
function IdleCard({ election, canCallElection, isCommander, turn, tooLate, onCall }: IdleCardProps) {
  const blocked = isCommander || !canCallElection || election.callBlockReason !== null || tooLate;
  const wait = callWait(election, turn);
  return (
    <div className="gx-elec-box gx-elec-box--call gx-hit menu-enter-fade">
      <header className="gx-elec-hd">
        <div>
          <div className="gx-elec-aur">Commander office</div>
          <h2>No active election</h2>
        </div>
      </header>
      <div className="gx-elec-call-body">
        {wait ? (
          <div className="gx-elec-wait">
            <div className="gx-elec-k">{wait.label}</div>
            <div className="gx-elec-big">
              <b>{wait.turnsLeft}</b>
              <span>{wait.turnsLeft === 1 ? "turn left" : "turns left"}</span>
            </div>
          </div>
        ) : null}
        <div className={`gx-elec-foot${wait ? "" : " gx-elec-foot--flush"}`}>
          <div className={`gx-elec-note${blocked ? " is-blocked" : ""}`}>
            {callBlockedNote(election, tooLate, isCommander)}
          </div>
          <button
            type="button"
            className="gx-elec-act"
            disabled={blocked}
            onMouseEnter={blocked ? undefined : playHoverSound}
            onClick={blocked ? undefined : withClick(onCall)}
          >
            Call election
          </button>
        </div>
      </div>
    </div>
  );
}

type BallotCardProps = {
  election: ElectionViewState;
  /** The commander watches the ballot but has no vote. */
  isCommander: boolean;
  seconds: number;
  totalSeconds: number;
  selectedId: string;
  onSelect: (id: string) => void;
  onVote: () => void;
  /** Puts the viewer's name on the running ballot. */
  onJoin: () => void;
};

// Timed vote between ballot candidates.
function BallotCard({
  election,
  isCommander,
  seconds,
  totalSeconds,
  selectedId,
  onSelect,
  onVote,
  onJoin,
}: BallotCardProps) {
  const selected = election.candidates.find((row) => row.id === selectedId);
  const ranked = [...election.candidates].sort((a, b) => {
    const av = a.votesVisible ?? 0;
    const bv = b.votesVisible ?? 0;
    return bv - av || a.name.localeCompare(b.name);
  });
  const top = Math.max(
    1,
    ...ranked.map((row) => row.votesVisible ?? 0),
  );
  const remain = formatRemain(seconds);
  const barRef = useRef<HTMLElement>(null);

  // Redraws the bar every frame against server time, so it drains smoothly while the digits step by the second.
  useLayoutEffect(() => {
    let raf = 0;
    const tick = () => {
      const leftMs = election.ballotEndsAtMs - ServerClock.instance.nowMs();
      const share = totalSeconds > 0 ? Math.min(1, Math.max(0, leftMs / (totalSeconds * 1000))) : 0;
      if (barRef.current) barRef.current.style.width = `${share * 100}%`;
      if (leftMs > 0) raf = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(raf);
  }, [election.ballotEndsAtMs, totalSeconds]);

  return (
    <div className="gx-elec-box gx-elec-box--ballot gx-hit menu-enter-fade">
      <header className="gx-elec-hd">
        <div>
          <div className="gx-elec-live">
            <i aria-hidden="true" />
            Ballot open
          </div>
          <div className="gx-elec-aur">Commander</div>
          <h2>Election</h2>
        </div>
        <div className="gx-elec-clock">
          <small>Closes in</small>
          <b>{remain}</b>
        </div>
      </header>
      <div className="gx-elec-tl" aria-hidden="true">
        <i ref={barRef} />
      </div>
      <div className="gx-elec-ballot-body">
        <div className="gx-elec-left">
          <div className="gx-elec-k">Your vote</div>
          <div className="gx-elec-sel">
            {selected?.name ?? "—"}
            {election.showLiveTallies && selected ? (
              <span>{selected.votesVisible ?? 0}</span>
            ) : null}
          </div>
          <div className="gx-elec-acts">
            <button
              type="button"
              className="gx-elec-act"
              disabled={isCommander}
              onMouseEnter={isCommander ? undefined : playHoverSound}
              onClick={isCommander ? undefined : withClick(onVote)}
            >
              {election.myBallotCandidateId === selectedId ? "Voted" : "Vote"}
            </button>
            {election.canJoinBallot ? (
              <button type="button" className="gx-elec-act" onMouseEnter={playHoverSound} onClick={withClick(onJoin)}>
                Join ballot
              </button>
            ) : null}
          </div>
        </div>
        <div className="gx-elec-right">
          <div className="gx-elec-list" role="listbox" aria-label="Nominees">
            <div className="gx-elec-cols gx-elec-cols--head">
              <span>Player</span>
              <span>{election.showLiveTallies ? "Votes" : "—"}</span>
              <span>Elims</span>
              <span>Deaths</span>
            </div>
            {ranked.map((row, index) => (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={row.id === selectedId}
                className={`gx-elec-cols gx-elec-row menu-enter-fade${row.id === selectedId ? " is-on" : ""}`}
                style={{ animationDelay: `${120 + Math.min(index, 12) * 35}ms` }}
                onMouseEnter={playHoverSound}
                onClick={withClick(() => onSelect(row.id))}
              >
                <span className="gx-elec-nm">
                  <em>{index + 1}</em>
                  {row.name}
                  {row.isIncumbent ? " · Cmd" : ""}
                </span>
                <span className="gx-elec-v">
                  {election.showLiveTallies ? (
                    <>
                      <b>{row.votesVisible ?? 0}</b>
                      <u>
                        <i style={{ width: `${((row.votesVisible ?? 0) / top) * 100}%` }} />
                      </u>
                    </>
                  ) : (
                    <b>—</b>
                  )}
                </span>
                <span className="gx-elec-s">{row.eliminations}</span>
                <span className="gx-elec-s">{row.deaths}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
