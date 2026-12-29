// Two-card mode pickers for Play, Singleplayer, Multiplayer, Co-op, and PvP flows.
import { PLAY_LABELS, type TeamPlay } from "@shared/game/play.js";
import { listSaves } from "../campaigns";
import { TwoCardChoiceScreen } from "./TwoCardChoiceScreen";
import { gameAsset } from "../ui/gameAssets";

const tileExisting = gameAsset("menu/multiplayer-existing.jpg");
const tileHeroShips = gameAsset("menu/singleplayer-new.jpg");
const tileStarfighter = gameAsset("menu/singleplayer-resume.jpg");
const tileNew = gameAsset("menu/multiplayer-new.jpg");
const tilePrequel = gameAsset("menu/mode-multiplayer.jpg");
const tileSequel = gameAsset("menu/mode-singleplayer.jpg");
const tileCoop = gameAsset("menu/mode-coop.jpg");
const tilePvp = gameAsset("menu/mode-pvp.jpg");

type PlayChoiceScreenProps = {
  onBack: () => void;
  onSingleplayer: () => void;
  onMultiplayer: () => void;
};

// Picks between Singleplayer (vs AI) and Multiplayer (Host).
export function PlayChoiceScreen({
  onBack,
  onSingleplayer,
  onMultiplayer,
}: PlayChoiceScreenProps) {
  return (
    <TwoCardChoiceScreen
      crumbs={["Play"]}
      onBack={onBack}
      cards={[
        {
          id: "singleplayer",
          title: "Singleplayer",
          body: "Fight an AI commander solo.",
          stat: "Solo · vs AI",
          art: tileSequel,
          onOpen: onSingleplayer,
        },
        {
          id: "multiplayer",
          title: "Multiplayer",
          body: "Play online with friends.",
          stat: "Online",
          art: tilePrequel,
          onOpen: onMultiplayer,
        },
      ]}
    />
  );
}

type SingleplayerChoiceScreenProps = {
  onBack: () => void;
  onNew: () => void;
  onResume: () => void;
};

// Picks between starting a fresh singleplayer campaign or resuming a save.
export function SingleplayerChoiceScreen({
  onBack,
  onNew,
  onResume,
}: SingleplayerChoiceScreenProps) {
  const saveCount = listSaves("singleplayer").length;
  return (
    <TwoCardChoiceScreen
      crumbs={["Play", "Singleplayer"]}
      onBack={onBack}
      cards={[
        {
          id: "sp-new",
          title: "New singleplayer",
          crumb: "New",
          body: "Start a fresh solo campaign.",
          stat: "Solo · vs AI",
          art: tileHeroShips,
          onOpen: onNew,
        },
        {
          id: "sp-resume",
          title: "Resume",
          body: "Continue a saved campaign.",
          stat: `${saveCount} saved`,
          art: tileStarfighter,
          disabled: saveCount === 0,
          disabledReason: "You have no singleplayer saves",
          onOpen: onResume,
        },
      ]}
    />
  );
}

type MultiplayerChoiceScreenProps = {
  onBack: () => void;
  onPick: (play: TeamPlay) => void;
};

// Picks between a team against the AI (co-op) and team against team (PvP).
export function MultiplayerChoiceScreen({ onBack, onPick }: MultiplayerChoiceScreenProps) {
  return (
    <TwoCardChoiceScreen
      crumbs={["Play", "Multiplayer"]}
      onBack={onBack}
      cards={[
        {
          id: "coop",
          title: PLAY_LABELS.coop,
          body: "Fight the AI as one team.",
          stat: "Online · vs AI",
          art: tileCoop,
          onOpen: () => onPick("coop"),
        },
        {
          id: "pvp",
          title: PLAY_LABELS.pvp,
          body: "Team against team.",
          stat: "Online · vs players",
          art: tilePvp,
          onOpen: () => onPick("pvp"),
        },
      ]}
    />
  );
}

type HostChoiceScreenProps = {
  play: TeamPlay;
  onBack: () => void;
  onExisting: () => void;
  onNew: () => void;
};

// Picks whether to reopen a save of this mode or start a new campaign; a save keeps the mode it was made in.
export function HostChoiceScreen({
  play,
  onBack,
  onExisting,
  onNew,
}: HostChoiceScreenProps) {
  const saveCount = listSaves(play).length;
  const label = PLAY_LABELS[play];
  return (
    <TwoCardChoiceScreen
      crumbs={["Play", "Multiplayer", label]}
      onBack={onBack}
      cards={[
        {
          id: "mp-new",
          title: "Host new",
          crumb: "New",
          body: `Start a new ${label} campaign.`,
          stat: "This PC",
          art: tileNew,
          onOpen: onNew,
        },
        {
          id: "mp-existing",
          title: "Host existing",
          crumb: "Existing",
          body: "Open a saved campaign online.",
          stat: `${saveCount} saved`,
          art: tileExisting,
          disabled: saveCount === 0,
          disabledReason: `You have no ${label} saves`,
          onOpen: onExisting,
        },
      ]}
    />
  );
}
