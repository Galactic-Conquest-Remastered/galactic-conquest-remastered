// Costs modal: per-faction unit, upgrade, and misc prices.
import { Fragment, useState } from "react";
import type { FactionItemCategory } from "@shared/faction/sharedRules.js";
import type { GameplayConfig } from "@shared/game/settings.js";
import { Economy } from "@shared/gameplay/economy.js";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import shopRules from "@content/factions/shop-rules.json" with { type: "json" };
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import { StarCardUnlockInfo } from "../galaxy/starCards/StarCardUnlockInfo.js";
import { UpgradeExplainer } from "../galaxy/UpgradeExplainer.js";
import { BfButton, BfDialog, useDialogClose } from "../ui/BfDialog.js";
import { PaneTransit } from "../ui/PaneTransit.js";
import { ScrollFadeBox } from "../ui/ScrollFadeBox.js";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import {
  NumberField,
  SettingRow,
  TIER_ROWS,
  type TierRowDef,
} from "./CampaignSettingsScreen.js";
import { STAR_UNLOCK_RANKS } from "./StartingKitModal.js";
import "./StartingKitModal.css";

type FactionSubId = "reinforcements" | "vehicles" | "heroes" | "upgrades" | "misc";

const FACTION_SUBS: readonly { id: FactionSubId; label: string }[] = [
  { id: "reinforcements", label: "Reinforcements" },
  { id: "vehicles", label: "Vehicles" },
  { id: "heroes", label: "Heroes" },
  { id: "upgrades", label: "Upgrades" },
  { id: "misc", label: "Misc" },
];

// Faction override fields this window edits; Reset faction clears only these, keeping treasury and reward overrides.
const PRICE_FIELDS = ["shipCost", "categoryDefaults", "itemCosts", "unlockCategoryDefaults", "unlockCosts", "tiers"] as const;

type CostsPaneId = `${0 | 1}:${FactionSubId}`;

const COSTS_PANES: readonly CostsPaneId[] = [
  "0:reinforcements",
  "0:vehicles",
  "0:heroes",
  "0:upgrades",
  "0:misc",
  "1:reinforcements",
  "1:vehicles",
  "1:heroes",
  "1:upgrades",
  "1:misc",
];

const UPGRADE_HEADINGS: Record<TierRowDef["tier"], string> = {
  "gun-tier": "Weapon tiers",
  "gun-attachments": "Attachments",
  "star-level": "Star card rarity",
  "star-unlocks": "Star card unlocks",
};

const STAR_RARITY_LABELS =
  shopRules.tiered
    .find((row) => row.id === "star-level")
    ?.tiers.map((tier) => tier.label) ?? ["Common", "Uncommon", "Rare", "Epic"];

// Readable label for one rung inside an upgrade price ladder.
function upgradeRungLabel(row: TierRowDef, index: number): string {
  if (row.tier === "star-level") {
    return `${row.label} · ${STAR_RARITY_LABELS[index] ?? index}`;
  }
  return `${row.label} ${index}`;
}

export type CostsModalProps = {
  sides: readonly { key: "a" | "b"; faction: { id: string; name: string } }[];
  gp: GameplayConfig;
  /** True when the campaign mods include Battlefront+: its items are listed and the gun and star-card page is gone. */
  battlefrontPlus: boolean;
  onApplyGameplay: (patch: Record<string, unknown>) => void;
  onClose: () => void;
};

// Modal editor for per-faction unit, upgrade, and misc unit costs.
export function CostsModal({
  sides,
  gp,
  battlefrontPlus,
  onApplyGameplay,
  onClose,
}: CostsModalProps) {
  const factionSubs = battlefrontPlus ? FACTION_SUBS.filter((sub) => sub.id !== "upgrades") : FACTION_SUBS;
  // 0 = Side A, 1 = Side B.
  const [pageIdx, setPageIdx] = useState(0);
  const [subPage, setSubPage] = useState<FactionSubId>("reinforcements");
  const [focus, setFocus] = useState("");
  const [focusDesc, setFocusDesc] = useState<{ label: string; text: string } | null>(null);
  const [infoRow, setInfoRow] = useState<TierRowDef | null>(null);
  const [closing, dismiss] = useDialogClose(onClose);

  // Focuses one modal row and updates the bottom description bar.
  function focusItem(id: string, label: string, text: string) {
    setFocus(id);
    setFocusDesc({ label, text });
  }

  const activeSide = sides[pageIdx] ?? sides[0]!;

  // Patches a single faction's default economy overrides.
  function applyFaction(factionId: string, patch: Record<string, unknown>) {
    onApplyGameplay({ factionDefaults: { [factionId]: patch } });
  }

  // Renders unit cost rows for one faction unit category.
  function renderUnitCosts(
    factionId: string,
    category: "reinforcements" | "vehicles" | "heroes",
  ) {
    const items = ShippedCatalog.instance
      .factionItems(factionId, { battlefrontPlus })
      .filter((item) => item.category === category);
    const subLabel = FACTION_SUBS.find((s) => s.id === category)?.label ?? category;
    const override = gp.factionDefaults[factionId];
    const hasOverride = PRICE_FIELDS.some((field) => override?.[field] !== undefined);
    const unlock = Economy.instance.isUnlock(category, gp);
    const costField = unlock ? "unlockCosts" : "itemCosts";
    const costDesc = unlock
      ? "Cost in gameplay units to unlock this unit permanently for the side (1 unit equals a capture payout)."
      : "Cost in gameplay units per purchase of shared stock (1 unit equals a capture payout).";

    return (
      <>
        <div className="cs-sec cs-sec--row">
          <span>{subLabel}</span>
          <span className="skm-sec-end">
            <small className="skm-mode">{unlock ? "Permanent unlock" : "Shared stock"}</small>
            {hasOverride ? (
              <button
                type="button"
                className="cs-sec-btn"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  onApplyGameplay({
                    factionDefaults: { [factionId]: Object.fromEntries(PRICE_FIELDS.map((field) => [field, null])) },
                  });
                }}
              >
                Reset faction
              </button>
            ) : null}
          </span>
        </div>
        {items.length === 0 ? (
          <div className="skm-empty">No units in this category.</div>
        ) : (
          items.map((item) => {
            const units = Economy.instance.purchaseUnits(
              factionId,
              item.id,
              item.category as FactionItemCategory,
              gp,
              undefined,
              { battlefrontPlus },
            );
            const cr = Economy.instance.creditsForItem(
              factionId,
              item.id,
              item.category as FactionItemCategory,
              gp,
              undefined,
              { battlefrontPlus },
            );
            return (
              <SettingRow
                key={item.id}
                id={`cost:${factionId}:${item.id}`}
                label={item.name}
                focus={focus}
                onFocus={(id) => focusItem(id, item.name, costDesc)}
              >
                <div className="skm-cost-ctl">
                  <small className="skm-cr">{formatCredits(cr)} cr</small>
                  <NumberField
                    value={units}
                    onCommit={(v) =>
                      applyFaction(factionId, { [costField]: { [item.id]: v } })
                    }
                  />
                </div>
              </SettingRow>
            );
          })
        )}
      </>
    );
  }

  // Renders ship cost for one faction under Misc.
  function renderMiscCosts(factionId: string) {
    const shipUnits = Economy.instance.shipUnits(gp, factionId);
    const shipCr = Economy.instance.creditsForShip(gp, factionId);

    return (
      <>
        <div className="cs-sec cs-sec--row">
          <span>Fleets</span>
          <small className="skm-mode">
            1 unit = {formatCredits(gp.scale)} cr
          </small>
        </div>
        <SettingRow
          id={`cost:${factionId}:ship`}
          label="Fleet cost"
          focus={focus}
          onFocus={(id) =>
            focusItem(
              id,
              "Fleet cost",
              "Cost in gameplay units to build one fleet at a shipyard.",
            )
          }
        >
          <div className="skm-cost-ctl">
            <small className="skm-cr">{formatCredits(shipCr)} cr</small>
            <NumberField
              value={shipUnits}
              onCommit={(v) => applyFaction(factionId, { shipCost: v })}
            />
          </div>
        </SettingRow>
      </>
    );
  }

  // Renders the four upgrade price sections (weapon tiers, attachments, rarity, unlocks) for one faction.
  function renderUpgradeCosts(factionId: string) {
    return (
      <>
        {TIER_ROWS.map((row, rowIndex) => {
          const ladder = Economy.instance.tierLadder(row.tier, gp, factionId);
          const heading = UPGRADE_HEADINGS[row.tier];
          return (
            <Fragment key={row.tier}>
              <div className="cs-sec cs-sec--row">
                <span className="skm-sec-title">
                  <span>{heading}</span>
                  <button
                    type="button"
                    className="skm-info skm-info--hd"
                    aria-label={`About ${heading}`}
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      setInfoRow(row);
                    }}
                  >
                    i
                  </button>
                </span>
                {rowIndex === 0 ? (
                  <small className="skm-mode">
                    1 unit = {formatCredits(gp.scale)} cr
                  </small>
                ) : null}
              </div>
              {ladder.map((units, index) => {
                if (index === 0) return null;
                const cr = Economy.instance.creditsForTier(row.tier, index, gp, factionId);
                return (
                  <SettingRow
                    key={`${row.tier}:${index}`}
                    id={`tcost:${factionId}:${row.tier}:${index}`}
                    label={upgradeRungLabel(row, index)}
                    focus={focus}
                    onFocus={(id) =>
                      focusItem(
                        id,
                        upgradeRungLabel(row, index),
                        "Cost in gameplay units to unlock this upgrade tier for the faction.",
                      )
                    }
                  >
                    <div className="skm-cost-ctl">
                      <small className="skm-cr">{formatCredits(cr)} cr</small>
                      <NumberField
                        value={units}
                        onCommit={(v) =>
                          applyFaction(factionId, {
                            tiers: {
                              [row.tier]: ladder.map((p, i) => (i === index ? v : p)),
                            },
                          })
                        }
                      />
                    </div>
                  </SettingRow>
                );
              })}
            </Fragment>
          );
        })}
      </>
    );
  }

  return (
    <>
      <BfDialog
        aur="Costs"
        title="Costs"
        size="wide"
        closing={closing}
        closeOnBackdrop={infoRow === null}
        onCancel={() => {
          if (infoRow === null) dismiss();
        }}
      >
        <div
          className="skm-factions"
          role="tablist"
          aria-label="Costs sections"
        >
          {sides.map((side, index) => (
            <button
              key={side.key}
              type="button"
              role="tab"
              aria-selected={pageIdx === index}
              className={`skm-faction${pageIdx === index ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setPageIdx(index);
                setFocus("");
                setFocusDesc(null);
              }}
            >
              {side.faction.name}
            </button>
          ))}
        </div>

        <div className="skm-subs menu-enter-fade" role="tablist" aria-label="Faction cost categories">
          {factionSubs.map((sub) => (
            <button
              key={sub.id}
              type="button"
              role="tab"
              aria-selected={sub.id === subPage}
              className={`skm-sub${sub.id === subPage ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setSubPage(sub.id);
                setFocus("");
                setFocusDesc(null);
              }}
            >
              {sub.label}
            </button>
          ))}
        </div>

        <div className="skm-body">
          <PaneTransit
            pane={`${pageIdx === 1 ? 1 : 0}:${subPage}`}
            order={COSTS_PANES}
            mode="tabs"
          >
            {(pane) => (
              <ScrollFadeBox className="skm-scroll">
                {(() => {
                  const [idxText, paneSub] = pane.split(":") as ["0" | "1", FactionSubId];
                  const paneSide = sides[idxText === "1" ? 1 : 0] ?? sides[0]!;
                  if (paneSub === "upgrades") return renderUpgradeCosts(paneSide.faction.id);
                  if (paneSub === "misc") return renderMiscCosts(paneSide.faction.id);
                  return renderUnitCosts(paneSide.faction.id, paneSub);
                })()}
              </ScrollFadeBox>
            )}
          </PaneTransit>
        </div>

        <div className="skm-desc">
          {focusDesc ? (
            <>
              <b>{focusDesc.label}:</b> {focusDesc.text}
            </>
          ) : (
            "Hover or select a setting to view its description."
          )}
        </div>

        <div className="bf-dlg-acts">
          <BfButton onClick={dismiss}>Done</BfButton>
        </div>
      </BfDialog>

      {infoRow && infoRow.tier === "star-unlocks" ? (
        <StarCardUnlockInfo
          crumb="Costs"
          tierRanks={STAR_UNLOCK_RANKS}
          tier={gp.loadout[activeSide.key].starUnlocks}
          starLevel={gp.loadout[activeSide.key].starLevel}
          onBack={() => setInfoRow(null)}
        />
      ) : null}
      {infoRow && infoRow.tier !== "star-unlocks" ? (
        <UpgradeExplainer
          id={infoRow.tier}
          name={UPGRADE_HEADINGS[infoRow.tier]}
          onClose={() => setInfoRow(null)}
        />
      ) : null}
    </>
  );
}
