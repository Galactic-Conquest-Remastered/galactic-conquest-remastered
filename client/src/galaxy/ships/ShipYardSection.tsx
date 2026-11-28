// Planet-card shipyard: commander buys a new ship outright from the team treasury.
import { useState } from "react";
import { CommandErrorText } from "../../net/CommandErrorText.js";
import { useCommands } from "../../net/hooks/useCommands";
import { Credits } from "../../ui/icons";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { ShipYard } from "../model/ShipYard";
import type { GalaxyViewState } from "../model/types";
import "./ships.css";

export type ShipYardProps = {
  planetId: string;
  cost: number;
  affordable: boolean;
  fleetDone: boolean;
};

type YardPlanet = {
  id: string;
  owner: GalaxyViewState["planets"][number]["owner"];
  capturable: boolean;
};

/** Builds the shipyard block for an eligible owned planet when the viewer is commander. */
export function planetShipYard(state: GalaxyViewState, planet: YardPlanet): ShipYardProps | null {
  if (state.phase !== "planning" || !state.isCommander) return null;
  const side = state.viewerSide;
  if (!side || planet.owner !== side || !planet.capturable) return null;
  if (!ShipYard.instance.isEligiblePlanet(state, planet.id)) return null;
  const fleet = state.fleets.find((row) => row.side === side);
  if (!fleet) return null;
  return {
    planetId: planet.id,
    cost: fleet.shipCost,
    affordable: state.treasury.credits >= fleet.shipCost,
    fleetDone: fleet.done,
  };
}

/** Shipyard block on a planet card allowing the commander to buy a ship outright. */
export function ShipYardSection({ yard }: { yard: ShipYardProps }) {
  const commands = useCommands();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = pending || yard.fleetDone || !yard.affordable;
  // Buys the fleet once; a refusal shows why instead of leaving the button looking dead.
  const buy = async () => {
    setPending(true);
    setError(null);
    const result = await commands.buyShip(yard.planetId);
    setPending(false);
    if (result.isErr) setError(CommandErrorText.instance.of(result.error));
  };
  return (
    <div className="gx-yard">
      <div className="gx-lbl">Shipyard</div>
      <div className="gx-yard-amt">
        <span>Fleet cost</span>
        <b>
          <Credits amount={yard.cost} size={14} />
        </b>
      </div>
      <button
        type="button"
        className="gx-ship-btn"
        disabled={disabled}
        onMouseEnter={disabled ? undefined : playHoverSound}
        onClick={() => {
          playClickSound("hard");
          void buy();
        }}
      >
        Buy fleet
      </button>
      {error ? <div className="gx-yard-err" role="alert">{error}</div> : null}
    </div>
  );
}
