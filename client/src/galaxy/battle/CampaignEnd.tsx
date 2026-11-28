// Campaign end-state UI: the end summary dialog and the leave-campaign confirmation copy.
import { BfButton, BfDialog } from "../../ui/BfDialog";
import type { GalaxyViewState } from "../model/types.js";

/** Inputs that decide what leaving a campaign means for the local player. */
export type QuitCopyInput = {
  singleplayer: boolean;
  isHost: boolean;
  /** True once the campaign has a winner. */
  ended: boolean;
  /** Other connected players the local host would disconnect. */
  displaced: number;
};

/** Title, detail line, and confirm label for the leave-campaign confirmation. */
export function quitCampaignCopy(input: QuitCopyInput): { title: string; detail: string; confirm: string } {
  const { singleplayer, isHost, ended, displaced } = input;
  if (ended) {
    return {
      title: "Exit campaign?",
      detail: isHost && !singleplayer && displaced > 0
        ? `The lobby will close and ${displaced} ${displaced === 1 ? "player" : "players"} will be displaced. The finished campaign stays saved.`
        : "The finished campaign stays saved with its result.",
      confirm: "Exit",
    };
  }
  if (singleplayer) {
    return {
      title: "Leave this campaign?",
      detail: "Your progress is saved. You can resume it from Home.",
      confirm: "Leave",
    };
  }
  if (isHost) {
    return {
      title: "End the lobby?",
      detail:
        displaced > 0
          ? `You are hosting this campaign. The lobby will die and ${displaced} ${displaced === 1 ? "player" : "players"} will be displaced.`
          : "You are hosting this campaign. The lobby will close.",
      confirm: "Close lobby",
    };
  }
  return {
    title: "Leave this campaign?",
    detail: "Your team keeps playing. You can rejoin while the campaign is running.",
    confirm: "Leave",
  };
}

/** How the campaign ended for the viewer: victory, defeat, or a spectator view. */
export type CampaignOutcome = "victory" | "defeat" | "spectator";

/** Outcome and the headline, result row, and closing line shown for it. */
export function campaignOutcomeCopy(
  viewerSide: "a" | "b" | null,
  winner: "a" | "b",
  winnerName: string,
): { outcome: CampaignOutcome; title: string; result: string; closing: string } {
  if (viewerSide == null) {
    return {
      outcome: "spectator",
      title: `${winnerName} wins`,
      result: "Spectated",
      closing: "The campaign is over. You can look around the galaxy, but no more turns will be played.",
    };
  }
  if (viewerSide === winner) {
    return {
      outcome: "victory",
      title: "Campaign victory",
      result: "Victory",
      closing: "The galaxy is yours. You can look around the map, but no more turns will be played.",
    };
  }
  return {
    outcome: "defeat",
    title: "Campaign defeat",
    result: "Defeat",
    closing: `${winnerName} has won the galaxy. You can look around the map, but no more turns will be played.`,
  };
}

/** Counts the sides' owned worlds from the view. */
function ownedBy(state: GalaxyViewState, side: "a" | "b"): number {
  return state.planets.filter((planet) => planet.owner === side).length;
}

type SummaryProps = {
  state: GalaxyViewState;
  onViewGalaxy: () => void;
  onExit: () => void;
};

/** End-of-campaign summary: result rows, then roam the finished map or exit. */
export function CampaignSummaryDialog({ state, onViewGalaxy, onExit }: SummaryProps) {
  const winner = state.winner;
  if (!winner) return null;
  const copy = campaignOutcomeCopy(state.viewerSide, winner, state.factions[winner].name);
  const title = copy.title;
  const rows: Array<[string, string]> = [
    ["Result", copy.result],
    ["Winner", state.factions[winner].name],
    ["Turns played", String(state.turn)],
    ["Battles fought", String(state.battle.historyCount)],
    [`${state.factions.a.name} worlds`, String(ownedBy(state, "a"))],
    [`${state.factions.b.name} worlds`, String(ownedBy(state, "b"))],
  ];
  return (
    <BfDialog aur="Campaign summary" title={title} size="wide" closeOnBackdrop={false} onCancel={onViewGalaxy}>
      {rows.map(([label, value]) => (
        <div key={label} className="bf-dlg-kv">
          <span>{label}</span>
          {value}
        </div>
      ))}
      <p>{copy.closing}</p>
      <div className="bf-dlg-acts">
        <BfButton onClick={onExit}>
          Exit campaign
        </BfButton>
        <BfButton onClick={onViewGalaxy}>View galaxy</BfButton>
      </div>
    </BfDialog>
  );
}
