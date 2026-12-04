// Two-card mode pickers for Play, Singleplayer, and Multiplayer flows.
import { listMultiplayerSaves, listSingleplayerSaves } from "../campaigns";
import { TwoCardChoiceScreen } from "./TwoCardChoiceScreen";
import { gameAsset } from "../ui/gameAssets";

const tileExisting = gameAsset("menu/multiplayer-existing.jpg");
const tileHeroShips = gameAsset("menu/singleplayer-new.jpg");
const tileStarfighter = gameAsset("menu/singleplayer-resume.jpg");
const tileNew = gameAsset("menu/multiplayer-new.jpg");
const tilePrequel = gameAsset("menu/mode-multiplayer.jpg");
const tileSequel = gameAsset("menu/mode-singleplayer.jpg");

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
          body: "Host a campaign for friends.",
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
  const saveCount = listSingleplayerSaves().length;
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

type HostChoiceScreenProps = {
  onBack: () => void;
  onExisting: () => void;
  onNew: () => void;
};

// Picks whether to reopen a multiplayer save or start a new multiplayer campaign; singleplayer saves stay singleplayer.
export function HostChoiceScreen({
  onBack,
  onExisting,
  onNew,
}: HostChoiceScreenProps) {
  const saveCount = listMultiplayerSaves().length;
  return (
    <TwoCardChoiceScreen
      crumbs={["Play", "Multiplayer"]}
      onBack={onBack}
      cards={[
        {
          id: "mp-new",
          title: "Host new",
          crumb: "New",
          body: "Start a new multiplayer campaign.",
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
          disabledReason: "You have no multiplayer saves",
          onOpen: onExisting,
        },
      ]}
    />
  );
}
