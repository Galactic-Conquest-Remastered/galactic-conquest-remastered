// Starting kit modal: two faction pages, each with reinforcements, vehicles, heroes, and upgrades sub-pages.
import { useState } from "react";
import type { GameplayConfig } from "@shared/game/settings.js";
import type { SpawnMode } from "@shared/gameplay/schema.js";
import shopRules from "@content/factions/shop-rules.json" with { type: "json" };
import { ShippedCatalog } from "../app/ShippedCatalog.js";
import { StarCardUnlockInfo } from "../galaxy/starCards/StarCardUnlockInfo.js";
import { UpgradeExplainer } from "../galaxy/UpgradeExplainer.js";
import { BfButton, BfDialog, useDialogClose } from "../ui/BfDialog.js";
import { PaneTransit } from "../ui/PaneTransit.js";
import { ScrollFadeBox } from "../ui/ScrollFadeBox.js";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import {
  Segment,
  SettingRow,
  Slider,
  TIER_ROWS,
  type TierRowDef,
} from "./CampaignSettingsScreen.js";
import "./StartingKitModal.css";

type SubPageId = "reinforcements" | "vehicles" | "heroes" | "upgrades";
type UnitCategory = "reinforcements" | "vehicles" | "heroes";

const SUB_PAGES: readonly { id: SubPageId; label: string }[] = [
  { id: "reinforcements", label: "Reinforcements" },
  { id: "vehicles", label: "Vehicles" },
  { id: "heroes", label: "Heroes" },
  { id: "upgrades", label: "Upgrades" },
];

type KitPaneId = `${0 | 1}:${SubPageId}`;

const KIT_PANES: readonly KitPaneId[] = [
  "0:reinforcements",
  "0:vehicles",
  "0:heroes",
  "0:upgrades",
  "1:reinforcements",
  "1:vehicles",
  "1:heroes",
  "1:upgrades",
];

const CATEGORY_TO_MODE: Record<UnitCategory, keyof GameplayConfig["modes"]> = {
  reinforcements: "reinforcement",
  vehicles: "vehicle",
  heroes: "hero",
};

const STAR_RARITY_LABELS =
  shopRules.tiered
    .find((row) => row.id === "star-level")
    ?.tiers.map((tier) => tier.label) ?? ["Common", "Uncommon", "Rare", "Epic"];

export const STAR_UNLOCK_RANKS =
  shopRules.tiered
    .find((row) => row.id === "star-unlocks")
    ?.tiers.map((tier) => ("unlockRank" in tier ? tier.unlockRank : 0)) ?? [0, 1, 5, 10, 20];

const UPGRADE_DESCRIPTIONS: Record<TierRowDef["tier"], string> = {
  "gun-tier":
    "Starting blaster tier for all trooper classes. Higher tiers unlock stronger primary weapons.",
  "gun-attachments":
    "Starting blaster attachment tier unlocked for troopers at campaign start.",
  "star-level":
    "Starting rarity (Common to Epic) applied to equipped star cards.",
  "star-unlocks":
    "Starting star card unlock tier gating which cards can be equipped in battle.",
};

// Formats a starting upgrade slider value into a clear label.
function formatTierValue(tierId: TierRowDef["tier"], value: number): string {
  if (tierId === "star-level") {
    return STAR_RARITY_LABELS[value] ?? `Tier ${value}`;
  }
  return `Tier ${value}`;
}

export type StartingKitModalProps = {
  sides: readonly { key: "a" | "b"; faction: { id: string; name: string } }[];
  gp: GameplayConfig;
  /** True when the campaign mods include Battlefront+: its items are listed and the gun and star-card page is gone. */
  battlefrontPlus: boolean;
  onApplyLoadout: (side: "a" | "b", patch: Record<string, unknown>) => void;
  onClose: () => void;
};

// Two-faction starting kit editor modal opened from the Forces settings tab.
export function StartingKitModal({
  sides,
  gp,
  battlefrontPlus,
  onApplyLoadout,
  onClose,
}: StartingKitModalProps) {
  const subPages = battlefrontPlus ? SUB_PAGES.filter((page) => page.id !== "upgrades") : SUB_PAGES;
  const [sideIdx, setSideIdx] = useState(0);
  const [subPage, setSubPage] = useState<SubPageId>("reinforcements");
  const [focus, setFocus] = useState("");
  const [focusDesc, setFocusDesc] = useState<{ label: string; text: string } | null>(null);
  const [infoRow, setInfoRow] = useState<TierRowDef | null>(null);
  const [closing, dismiss] = useDialogClose(onClose);

  const activeSide = sides[sideIdx] ?? sides[0]!;
  const load = gp.loadout[activeSide.key];

  // Renders unit count sliders or unlock toggles for a specific side and category.
  function renderUnits(
    side: (typeof sides)[number],
    category: UnitCategory,
  ) {
    const sideLoad = gp.loadout[side.key];
    const modeKey = CATEGORY_TO_MODE[category];
    const mode: SpawnMode = gp.modes[modeKey];
    const items = ShippedCatalog.instance
      .factionItems(side.faction.id, { battlefrontPlus })
      .filter((item) => item.category === category);
    const subLabel = SUB_PAGES.find((p) => p.id === category)?.label ?? category;
    // Counted reinforcements and vehicles start both the players' pool and the bots' pool; heroes have one stock.
    const botsToo = mode !== "unlock" && category !== "heroes";

    return (
      <>
        <div className="cs-sec cs-sec--row">
          <span>{subLabel}</span>
          <small className="skm-mode">
            {mode === "unlock" ? "Permanent unlock" : botsToo ? "Player and bot pools" : "Shared stock"}
          </small>
        </div>
        {items.length === 0 ? (
          <div className="skm-empty">No units in this category.</div>
        ) : (
          items.map((item) => {
            const rowId = `kit:${side.key}:${item.id}`;
            const unlocked = sideLoad.unlocked.includes(item.id);
            const desc =
              mode === "unlock"
                ? "Start the campaign with this unit locked or permanently unlocked."
                : botsToo
                  ? "Starting count for this unit, given to both the players' pool and the bots' pool."
                  : "Starting shared stock pool for this unit at campaign start.";
            return (
              <SettingRow
                key={item.id}
                id={rowId}
                label={item.name}
                focus={focus}
                onFocus={(id) => {
                  setFocus(id);
                  setFocusDesc({ label: item.name, text: desc });
                }}
              >
                {mode === "unlock" ? (
                  <Segment
                    value={unlocked ? "on" : "off"}
                    options={[
                      { id: "off", label: "Locked" },
                      { id: "on", label: "Unlocked" },
                    ]}
                    onChange={(v) =>
                      onApplyLoadout(side.key, {
                        unlocked:
                          v === "on"
                            ? [...sideLoad.unlocked, item.id]
                            : sideLoad.unlocked.filter((id) => id !== item.id),
                      })
                    }
                  />
                ) : (
                  <Slider
                    min={0}
                    max={category === "heroes" ? 3 : 20}
                    value={sideLoad.counts[item.id] ?? 0}
                    onChange={(v) =>
                      onApplyLoadout(side.key, { counts: { [item.id]: v } })
                    }
                  />
                )}
              </SettingRow>
            );
          })
        )}
      </>
    );
  }

  // Renders starting upgrade sliders with GC-style info buttons for one side.
  function renderUpgrades(side: (typeof sides)[number]) {
    const sideLoad = gp.loadout[side.key];
    return (
      <>
        <div className="cs-sec">Starting upgrades</div>
        {TIER_ROWS.map((row) => {
          const rowId = `kit-tier:${side.key}:${row.field}`;
          const val = sideLoad[row.field];
          return (
            <SettingRow
              key={row.tier}
              id={rowId}
              label={row.label}
              focus={focus}
              onFocus={(id) => {
                setFocus(id);
                setFocusDesc({
                  label: row.label,
                  text: UPGRADE_DESCRIPTIONS[row.tier],
                });
              }}
            >
              <div className="skm-upg-ctl">
                <button
                  type="button"
                  className="skm-info"
                  aria-label={`About ${row.label}`}
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    setInfoRow(row);
                  }}
                >
                  i
                </button>
                <Slider
                  min={0}
                  max={Math.max(0, gp.tiers[row.tier].length - 1)}
                  value={val}
                  valueLabel={formatTierValue(row.tier, val)}
                  onChange={(v) => onApplyLoadout(side.key, { [row.field]: v })}
                />
              </div>
            </SettingRow>
          );
        })}
      </>
    );
  }

  const activePane: KitPaneId = `${sideIdx === 1 ? 1 : 0}:${subPage}`;

  return (
    <>
      <BfDialog
        aur="Starting kit"
        title="Starting kit"
        size="wide"
        closing={closing}
        closeOnBackdrop={infoRow === null}
        onCancel={() => {
          if (infoRow === null) dismiss();
        }}
      >
        <div className="skm-factions" role="tablist" aria-label="Faction starting kit">
          {sides.map((side, index) => (
            <button
              key={side.key}
              type="button"
              role="tab"
              aria-selected={index === sideIdx}
              className={`skm-faction${index === sideIdx ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setSideIdx(index);
                setFocus("");
                setFocusDesc(null);
              }}
            >
              {side.faction.name}
            </button>
          ))}
        </div>

        <div className="skm-subs" role="tablist" aria-label="Starting kit categories">
          {subPages.map((page) => (
            <button
              key={page.id}
              type="button"
              role="tab"
              aria-selected={page.id === subPage}
              className={`skm-sub${page.id === subPage ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setSubPage(page.id);
                setFocus("");
                setFocusDesc(null);
              }}
            >
              {page.label}
            </button>
          ))}
        </div>

        <div className="skm-body">
          <PaneTransit pane={activePane} order={KIT_PANES} mode="tabs">
            {(pane) => {
              const [idxText, paneSub] = pane.split(":") as ["0" | "1", SubPageId];
              const paneSide = sides[idxText === "1" ? 1 : 0] ?? sides[0]!;
              return (
                <ScrollFadeBox className="skm-scroll">
                  {paneSub === "upgrades"
                    ? renderUpgrades(paneSide)
                    : renderUnits(paneSide, paneSub)}
                </ScrollFadeBox>
              );
            }}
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
          crumb="Starting kit"
          tierRanks={STAR_UNLOCK_RANKS}
          tier={load.starUnlocks}
          starLevel={load.starLevel}
          onBack={() => setInfoRow(null)}
        />
      ) : null}
      {infoRow && infoRow.tier !== "star-unlocks" ? (
        <UpgradeExplainer
          id={infoRow.tier}
          name={infoRow.label}
          onClose={() => setInfoRow(null)}
        />
      ) : null}
    </>
  );
}
