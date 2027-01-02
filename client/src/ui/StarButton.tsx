// Star toggle for one campaign, saved in the starred list.
import { useState } from "react";
import { StarredCampaigns, type StarredCampaign } from "../app/StarredCampaigns.js";
import { StarIcon } from "./icons";
import { playClickSound, playHoverSound } from "./sounds";

type StarButtonProps = {
  star: StarredCampaign;
  className: string;
  /** Shows Star or Starred beside the icon. */
  labelled?: boolean;
};

// Stars or unstars one campaign.
export function StarButton({ star, className, labelled = false }: StarButtonProps) {
  const [, setChanged] = useState(0);
  const on = StarredCampaigns.instance.find(star.matchID) !== undefined;

  return (
    <button
      type="button"
      className={`${className}${on ? " is-on" : ""}`}
      aria-pressed={on}
      aria-label={on ? `Unstar ${star.name}` : `Star ${star.name}`}
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        if (on) StarredCampaigns.instance.remove(star.matchID);
        else StarredCampaigns.instance.add(star);
        setChanged((count) => count + 1);
      }}
    >
      <StarIcon filled={on} size={labelled ? 16 : 22} />
      {labelled ? <span>{on ? "Starred" : "Star"}</span> : null}
    </button>
  );
}
