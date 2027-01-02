// Right-hand context menu for the selected world: identity, surface noise knobs, matchup-aware control, distributed matches, and bonuses.
import { useMemo, useState } from "react";
import { packCount, pluralName, soldInPacks, type PlanetBonus } from "@shared/galaxy/bonuses.js";
import type { GalaxySide } from "@shared/galaxy/schema.js";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import { Economy } from "@shared/gameplay/economy.js";
import { DEFAULT_GAMEPLAY } from "@shared/gameplay/schema.js";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { factionPalette } from "../../galaxy/model/presentation.js";
import { PlanetIcon } from "../../galaxy/planets/planetThumbnails";
import { recipeForLook } from "../../galaxy/planets/recipes";
import { hashId } from "../../galaxy/sceneShared";
import { CreditIcon, GemIcon, LockIcon, PlusIcon, RouteIcon, StarIcon, UsersIcon } from "../../ui/icons";
import { BfButton, BfDialog, useDialogClose } from "../../ui/BfDialog";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { PLANET_LOOKS, lookInfo } from "./biomeMap";
import { BonusItemPickerModal } from "./BonusItemPickerModal";
import {
  FALLBACK_ERAS,
  eraAllows,
  hasIncompatibleMatchup,
  matchCompatibility,
  nativeMapsCompatible,
} from "./eraLockCompat";
import { FactionScopeSelect } from "./FactionScopeSelect";
import {
  battleOptionsList,
  equalizeBattleOptions,
  findBonusConflict,
  getEffectiveFleetStart,
  getEffectivePlanetControl,
  matchKey,
  isFleetStartPlanet,
  listBonusItemOptions,
  optionsToBattleSpec,
  removeBattleOption,
  resolveBonusAutoScope,
  resolveMatchupKeyDescriptor,
  round4,
  validateBattleProbabilities,
  type EditorGalaxyDraft,
  type EditorPlanet,
} from "./galaxyDraft";
import { MatchCompatModal } from "./MatchCompatModal";
import type { Era } from "@shared/galaxy/schema.js";
import { MatchupSelector, MeStepper } from "./MatchupSelector";
import { MeNumberField } from "./MeNumberField";
import { MeSlider } from "./MeSlider";
import type { NumberRule } from "./numberRule";

type Tab = "world" | "surface" | "control" | "match" | "bonus";

const TABS: { id: Tab; label: string }[] = [
  { id: "world", label: "World" },
  { id: "surface", label: "Surface" },
  { id: "control", label: "Control" },
  { id: "match", label: "Match" },
  { id: "bonus", label: "Bonus" },
];

// Number field of each bonus type that takes one: label, schema bounds (`@shared/galaxy/bonuses`), and starting value.
const BONUS_NUMBER: Partial<Record<PlanetBonus["type"], { label: string; rule: NumberRule; initial: number }>> = {
  "battle-income": { label: "Battle pay %", rule: { integer: true, min: 1, max: 100 }, initial: 25 },
  shipyard: { label: "Ships % off", rule: { integer: true, min: 0, max: 100 }, initial: 0 },
  "trade-hub": { label: "Captures / turn", rule: { positive: true }, initial: 0.25 },
  "recruitment-center": { label: "Extra / pack", rule: { integer: true, min: 1 }, initial: 1 },
  "shop-discount": { label: "Discount %", rule: { integer: true, min: 1, max: 100 }, initial: 20 },
  grant: { label: "Quantity", rule: { integer: true, min: 1 }, initial: 1 },
};

// The number field for a bonus of `type` on a shop item of `category`: units sold in packs take percents and packs.
function numberFieldFor(type: PlanetBonus["type"], category: string): (typeof BONUS_NUMBER)["grant"] {
  if (type === "recruitment-center" && soldInPacks(category)) return { label: "Pack size +%", rule: { integer: true, min: 1, max: 100 }, initial: 25 };
  if (type === "grant" && soldInPacks(category)) return { ...BONUS_NUMBER.grant!, label: "Packs" };
  return BONUS_NUMBER[type];
}

// Credits a trade hub of `units` pays per turn at the default credit scale and rounding.
function tradeHubCredits(units: number): number {
  return Economy.instance.round(units, DEFAULT_GAMEPLAY);
}

// Trade hub pay as a percent of the default base capture payout.
function tradeHubWinPercent(units: number): number {
  return Math.round((units / DEFAULT_GAMEPLAY.winReward) * 1000) / 10;
}

// Win and loss multipliers: the schema only requires non-negative.
const MULTIPLIER_RULE: NumberRule = { min: 0 };

// Weighted battle option weight: the schema requires above 0.
const WEIGHT_RULE: NumberRule = { positive: true };

// Bonus types that target one shop row.
const ITEM_BONUS_TYPES: ReadonlySet<PlanetBonus["type"]> = new Set([
  "recruitment-center",
  "shop-discount",
  "unlock",
  "grant",
]);

// Item picker titles per item-targeting bonus type.
const ITEM_PICKER_TITLES: Partial<Record<PlanetBonus["type"], string>> = {
  "recruitment-center": "Recruitment center",
  "shop-discount": "Shop discount",
  unlock: "Unlock",
  grant: "Grant",
};

type PlanetInspectorProps = {
  draft: EditorGalaxyDraft;
  planet: EditorPlanet;
  matchupKey: string;
  onChangeMatchupKey: (key: string) => void;
  linking: boolean;
  onToggleLinking: () => void;
  onUpdate: (id: string, patch: Partial<EditorPlanet>) => void;
  onSetOwner: (id: string, owner: GalaxySide | null) => void;
  onSetCapital: (id: string, capital: GalaxySide | undefined) => void;
  onResetPlanetOverride: (id: string) => void;
  onSetFleetStart: (side: GalaxySide, id: string) => void;
  onSetWaypoint: (id: string, waypoint: boolean) => void;
  onEditBattleSlot: (planetId: string, index: number) => void;
  fallbackEra: Era;
  onPickFallbackEra: (era: Era) => void;
  onEditEraFallback: (planetId: string, index: number, era: Era) => void;
  onClearEraFallback: (planetId: string, match: { map: string; gamemode: string }, era: Era) => void;
  onAddBattleSlot: (planetId: string) => void;
  onUnlink: (a: string, b: string) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
};

// One BF2-style segmented control row with optional faction swatch indicator.
export function Seg<T extends string>({
  value,
  options,
  onPick,
}: {
  value: T;
  options: { id: T; label: string; color?: string; disabled?: boolean; title?: string }[];
  onPick: (id: T) => void;
}) {
  return (
    <div className="me-seg" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((option) => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            disabled={option.disabled}
            title={option.title}
            className={active ? "is-on" : ""}
            style={
              active && option.color
                ? {
                    color: option.color,
                    background: "var(--panel-hi)",
                    boxShadow: `inset 0 -2px 0 ${option.color}`,
                  }
                : undefined
            }
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onPick(option.id);
            }}
          >
            {option.color ? <i className="me-seg-dot" style={{ background: option.color }} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

// Renders the distinct monochrome icon for a planet bonus type.
function BonusTypeIcon({ type }: { type: PlanetBonus["type"] }) {
  if (type === "battle-income") return <CreditIcon size={16} />;
  if (type === "trade-hub") return <GemIcon size={16} />;
  if (type === "shipyard") return <RouteIcon size={16} />;
  if (type === "recruitment-center") return <UsersIcon />;
  if (type === "unlock") return <LockIcon size={14} />;
  if (type === "grant") return <StarIcon size={16} />;
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M19 5L5 19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="7.5" cy="7.5" r="2.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="16.5" cy="16.5" r="2.5" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

// Explains what a fallback is; Back or Escape closes.
function AboutFallbacksDialog({ onClose }: { onClose: () => void }) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog aur="Fallbacks" title="Fallbacks" size="narrow" closing={closing} onCancel={dismiss}>
      <p>
        With cross-era battles off, a match from another era than the campaign's factions cannot be played. Its
        fallback for that preset is played instead. With none set, a random map that suits the planet is used.
      </p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={dismiss}>
          Back
        </BfButton>
      </div>
    </BfDialog>
  );
}

// Edits one selected world on the right; keeps BF2 hairline discipline across World, Surface, Control, Match, and Bonus.
export function PlanetInspector(props: PlanetInspectorProps) {
  const {
    draft,
    planet,
    matchupKey,
    onChangeMatchupKey,
    linking,
    onToggleLinking,
    onUpdate,
    onSetOwner,
    onSetCapital,
    onResetPlanetOverride,
    onSetFleetStart,
    onSetWaypoint,
    onEditBattleSlot,
    fallbackEra: era,
    onPickFallbackEra,
    onEditEraFallback,
    onClearEraFallback,
    onAddBattleSlot,
    onUnlink,
    onSelect,
    onDelete,
  } = props;
  const items = useMemo(() => listBonusItemOptions(), []);
  const catalogFactions = useMemo(() => ShippedCatalog.instance.listFactions(), []);
  const [tab, setTab] = useState<Tab>("world");
  const [bonusType, setBonusType] = useState<PlanetBonus["type"]>("battle-income");
  const [bonusItemKey, setBonusItemKey] = useState<string>(
    () => items.find((i) => i.id === "empire-death-trooper")?.key ?? items[0]?.key ?? "all:star-level",
  );
  const [bonusNum, setBonusNum] = useState(BONUS_NUMBER["battle-income"]!.initial);
  const [pickingItem, setPickingItem] = useState(false);
  const [bonusFree, setBonusFree] = useState(false);
  const [bonusManualFactions, setBonusManualFactions] = useState<string[]>([]);
  const pickerItems = useMemo(
    () => (bonusType === "recruitment-center" ? items.filter((i) => i.factionId !== null) : items),
    [bonusType, items],
  );
  const selectedItem = pickerItems.find((i) => i.key === bonusItemKey) ?? pickerItems[0];
  const bonusItemId = selectedItem?.id ?? "star-level";
  const inPacks = soldInPacks(selectedItem?.group ?? "");
  const autoScope = useMemo(
    () => resolveBonusAutoScope(bonusType, selectedItem?.key ?? bonusItemKey, items),
    [bonusItemKey, bonusType, items, selectedItem],
  );
  const effectiveBonusFactions = autoScope.locked
    ? autoScope.factions
    : bonusManualFactions.length > 0
      ? bonusManualFactions
      : undefined;
  const activeMatchup = useMemo(() => resolveMatchupKeyDescriptor(matchupKey), [matchupKey]);
  const colorA = factionPalette("a", activeMatchup.factions?.a.id, activeMatchup.factions?.b.id).labelHex;
  const colorB = factionPalette("b", activeMatchup.factions?.b.id, activeMatchup.factions?.a.id).labelHex;
  const effControl = useMemo(
    () => getEffectivePlanetControl(draft, planet, matchupKey),
    [draft, matchupKey, planet],
  );
  const effFleetStart = useMemo(
    () => getEffectiveFleetStart(draft, matchupKey),
    [draft, matchupKey],
  );
  const names = useMemo(() => new Map(draft.planets.map((p) => [p.id, p.name])), [draft.planets]);
  const links = draft.lanes
    .filter(([a, b]) => a === planet.id || b === planet.id)
    .map(([a, b]) => (a === planet.id ? b : a));
  const matchOptions = useMemo(() => battleOptionsList(planet.battle), [planet.battle]);
  const probCheck = useMemo(() => validateBattleProbabilities(matchOptions), [matchOptions]);
  // Fallback controls are hidden until asked for.
  const [showFallbacks, setShowFallbacks] = useState(false);
  const [aboutFallbacks, setAboutFallbacks] = useState(false);
  const eraIndex = FALLBACK_ERAS.findIndex((row) => row.id === era);
  const presetName = resolveMatchupKeyDescriptor(FALLBACK_ERAS[eraIndex]!.matchupKey).presetName ?? "";
  // The matches the shown era cannot play, each needing a fallback.
  const stranded = matchOptions
    .map((option, index) => ({ option, index }))
    .filter(({ option }) => !eraAllows(era, option.map, option.gamemode));

  // Shows the previous or next preset's fallbacks, without touching the map's preset.
  function stepEra(dir: -1 | 1) {
    onPickFallbackEra(FALLBACK_ERAS[(eraIndex + dir + FALLBACK_ERAS.length) % FALLBACK_ERAS.length]!.id);
  }
  const matchCompat = useMemo(
    () =>
      matchOptions.map((o) => ({
        matchups: matchCompatibility(o.map, o.gamemode),
        nativeMaps: nativeMapsCompatible(o.map, o.gamemode),
      })),
    [matchOptions],
  );
  const [compatIndex, setCompatIndex] = useState<number | null>(null);
  const compatOpen = compatIndex !== null ? matchOptions[compatIndex] : undefined;
  const live = planet.capturable;
  // A waypoint has only the World tab: no type, surface, owner, battle, or bonuses.
  const activeTab: Tab = live ? tab : "world";

  // Surface defaults come from the world type's recipe; a waypoint has no type, so no recipe and no Surface tab.
  const recipe = useMemo(() => (planet.look ? recipeForLook(planet.look) : null), [planet.look]);
  const defaultSeed = useMemo(
    () => Math.round((recipe?.defaultSeed ?? hashId(planet.id)) * 100) / 100,
    [planet.id, recipe?.defaultSeed],
  );
  const curSeed = planet.seed ?? defaultSeed;
  const curRelief = planet.relief ?? recipe?.reliefScale ?? 0;
  const curErosionColor = planet.erosionColor ?? 0;
  const curClouds = planet.clouds ?? recipe?.clouds.opacity ?? 0.72;
  const curLights = planet.lights ?? recipe?.lights.power ?? 0;
  const curTilt = planet.tilt ?? recipe?.axisTilt ?? 0;
  const hasCustomSurface =
    planet.seed !== undefined ||
    planet.relief !== undefined ||
    planet.erosionColor !== undefined ||
    planet.clouds !== undefined ||
    planet.lights !== undefined ||
    planet.tilt !== undefined;

  const previewBonus = useMemo((): PlanetBonus => {
    const scope = effectiveBonusFactions?.length ? { factions: [...effectiveBonusFactions] } : {};
    if (bonusType === "battle-income") return { type: "battle-income", percent: bonusNum, ...scope };
    if (bonusType === "shipyard") return { type: "shipyard", percent: bonusNum, ...scope };
    if (bonusType === "trade-hub") return { type: "trade-hub", units: bonusNum, ...scope };
    if (bonusType === "recruitment-center") {
      return { type: "recruitment-center", itemId: bonusItemId, ...(inPacks ? { percent: bonusNum } : { amount: bonusNum }), ...scope };
    }
    if (bonusType === "shop-discount") return { type: "shop-discount", itemId: bonusItemId, percent: bonusNum, ...scope };
    if (bonusType === "unlock") return { type: "unlock", itemId: bonusItemId, ...(bonusFree ? { free: true } : {}), ...scope };
    return { type: "grant", itemId: bonusItemId, ...(inPacks ? { packs: bonusNum } : { qty: bonusNum }), ...scope };
  }, [bonusItemId, bonusNum, bonusType, bonusFree, inPacks, effectiveBonusFactions]);

  const previewItemLabel = selectedItem?.label ?? bonusItemId;
  const bonusConflict = useMemo(
    () => findBonusConflict(planet.bonuses, previewBonus, previewItemLabel),
    [planet.bonuses, previewBonus, previewItemLabel],
  );

  // Toggles one faction in manual scope; clearing all returns to default unscoped (all factions).
  function toggleManualFaction(factionId: string) {
    if (autoScope.locked) return;
    setBonusManualFactions((cur) =>
      cur.includes(factionId) ? cur.filter((id) => id !== factionId) : [...cur, factionId],
    );
  }

  // Formats a bonus faction scope array into compact readable faction names.
  function formatScopeLabel(factions: readonly string[] | undefined): string {
    if (!factions || factions.length === 0) return "All factions";
    return factions
      .map((id) => catalogFactions.find((f) => f.id === id)?.name ?? id)
      .join(" · ");
  }

  // Appends the bonus chosen in the form when it does not duplicate an existing planet bonus.
  function addBonus() {
    if (bonusConflict) return;
    onUpdate(planet.id, { bonuses: [...planet.bonuses, previewBonus] });
  }

  // Writes one committed match option weight onto the draft.
  function commitWeight(index: number, weight: number) {
    const updated = matchOptions.map((o, idx) => (idx === index ? { ...o, weight } : o));
    onUpdate(planet.id, { battle: optionsToBattleSpec(updated) });
  }

  // Returns title, description, and faction scope label for one planet bonus.
  function describeBonus(bonus: PlanetBonus): { title: string; desc: string; scope: string } {
    const scope = formatScopeLabel(bonus.factions);
    if (bonus.type === "battle-income") {
      return {
        title: `Battle income +${bonus.percent}%`,
        desc: `While held, every ground battle the owning faction fights anywhere pays ${bonus.percent}% more credits, win or lose.`,
        scope,
      };
    }
    if (bonus.type === "shipyard") {
      return {
        title: bonus.percent > 0 ? `Shipyard −${bonus.percent}%` : "Shipyard",
        desc: `While held, the owning faction can buy ships here${bonus.percent > 0 ? `, and every ship it buys costs ${bonus.percent}% less` : ""}. A lost last ship respawns at whichever of the capital and held shipyards is fewest jumps from where it died.`,
        scope,
      };
    }
    if (bonus.type === "trade-hub") {
      return {
        title: `Trade hub +${bonus.units} wins / turn`,
        desc: `While held, pays the owning faction ${tradeHubWinPercent(bonus.units)}% of a base capture reward at the end of every turn (${formatCredits(tradeHubCredits(bonus.units))} credits by default).`,
        scope,
      };
    }
    const matched =
      items.find(
        (i) =>
          i.id === bonus.itemId &&
          (!bonus.factions?.length || (i.factionId !== null && bonus.factions.includes(i.factionId))),
      ) ?? items.find((i) => i.id === bonus.itemId);
    const item = matched?.label ?? bonus.itemId;
    if (bonus.type === "recruitment-center") {
      const more = bonus.percent === undefined ? `${bonus.amount}` : `${bonus.percent}%`;
      return {
        title: `+${more} ${bonus.amount === 1 ? item : pluralName(item)} per pack`,
        desc: `While held, every ${item} pack the owning faction buys holds ${more} more.`,
        scope,
      };
    }
    if (bonus.type === "shop-discount") {
      return {
        title: `${item} −${bonus.percent}%`,
        desc: `Reduces the owning faction's shop price for ${item} by ${bonus.percent}% while held.`,
        scope,
      };
    }
    if (bonus.type === "unlock") {
      return {
        title: bonus.free ? `Free unlock ${item}` : `Unlocks ${item}`,
        desc: bonus.free
          ? `Keeps ${item} locked in the shop until a faction holds this world. In permanent unlock mode, holding it unlocks ${item} for good.`
          : `Keeps ${item} locked in the shop until a faction captures and holds this world.`,
        scope,
      };
    }
    const amount = bonus.packs === undefined ? `${bonus.qty ?? 1}× ${item}` : packCount(bonus.packs, item);
    const gift = bonus.packs === undefined ? `${bonus.qty ?? 1} free ${item}` : `${packCount(bonus.packs, item)} free`;
    return {
      title: `Grants ${amount}`,
      desc: `Only on conquest: a faction that captures this world gets ${gift} while it holds it. A faction that owns it from the start gets nothing until it loses and retakes it.`,
      scope,
    };
  }

  const needsItem = ITEM_BONUS_TYPES.has(bonusType);
  const numberField = numberFieldFor(bonusType, selectedItem?.group ?? "");

  return (
    <aside className="me-panel me-right me-insp" key={planet.id}>
      <div className="me-insp-head">
        <span className="me-aur">{planet.look ? lookInfo(planet.look).label : "Waypoint"}</span>
        <input
          className="me-insp-name"
          value={planet.name}
          spellCheck={false}
          onChange={(event) => onUpdate(planet.id, { name: event.currentTarget.value })}
        />
      </div>

      {live ? (
        <div className="me-subs">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`me-sub${tab === t.id ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                // Linking shows only on the World tab, so leaving it ends linking: a later planet click must not add a lane.
                if (linking && t.id !== "world") onToggleLinking();
                setTab(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      ) : null}

      <ScrollFadeBox className="me-insp-body">
        {activeTab === "world" ? (
          <>
            <div className="me-row">
              <span>Kind</span>
              <Seg
                value={planet.capturable ? "world" : "waypoint"}
                options={[
                  { id: "world", label: "World" },
                  {
                    id: "waypoint",
                    label: "Waypoint",
                    disabled: planet.capturable && isFleetStartPlanet(draft, planet.id),
                    title:
                      planet.capturable && isFleetStartPlanet(draft, planet.id)
                        ? "Fleets start here. Move the fleet start first."
                        : undefined,
                  },
                ]}
                onPick={(id) => onSetWaypoint(planet.id, id === "waypoint")}
              />
            </div>
            {live ? (
              <div className="me-row me-row--col">
                <span>Type</span>
                <div className="me-looks">
                  {PLANET_LOOKS.map((look) => (
                    <button
                      key={look.id}
                      type="button"
                      className={planet.look === look.id ? "is-on" : ""}
                      onMouseEnter={playHoverSound}
                      onClick={() => {
                        playClickSound("soft");
                        onUpdate(planet.id, { look: look.id });
                      }}
                    >
                      <PlanetIcon look={look.id} />
                      {look.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="me-row">
              <span>Size</span>
              <MeSlider
                min={0.25}
                max={1.6}
                step={0.05}
                value={planet.radius}
                label={planet.radius.toFixed(2)}
                ariaLabel="World size"
                onChange={(radius) => onUpdate(planet.id, { radius })}
              />
            </div>
            <div className="me-row">
              <span>Description</span>
              <input
                className="me-input me-input--plain"
                value={planet.blurb}
                onChange={(event) => onUpdate(planet.id, { blurb: event.currentTarget.value })}
              />
            </div>
            <div className="me-row me-row--col me-row--last">
              <div className="me-links-head">
                <span>Hyperlanes</span>
                <button
                  type="button"
                  className={`me-inline-act${linking ? " is-on" : ""}`}
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    onToggleLinking();
                  }}
                >
                  {linking ? "Linking..." : "Link lanes"}
                </button>
              </div>
              {links.length === 0 ? (
                <em className="me-none">No linked worlds</em>
              ) : (
                <div className="me-chips">
                  {links.map((id) => (
                    <span key={id} className="me-chip">
                      <button type="button" onMouseEnter={playHoverSound} onClick={() => onSelect(id)}>
                        {names.get(id) ?? id}
                      </button>
                      <button
                        type="button"
                        aria-label="Unlink"
                        onMouseEnter={playHoverSound}
                        onClick={() => onUnlink(planet.id, id)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}

        {activeTab === "surface" ? (
          <>
            <div className="me-row">
              <span>Noise seed</span>
              <MeSlider
                min={0}
                max={1}
                step={0.01}
                value={curSeed}
                label={curSeed.toFixed(2)}
                ariaLabel="Noise seed"
                onChange={(seed) => onUpdate(planet.id, { seed })}
              />
            </div>
            <div className="me-row">
              <span>Relief</span>
              <MeSlider
                min={0}
                max={0.45}
                step={0.01}
                value={curRelief}
                label={curRelief.toFixed(2)}
                ariaLabel="Terrain relief"
                onChange={(relief) => onUpdate(planet.id, { relief })}
              />
            </div>
            <div className="me-row">
              <span>Erosion color</span>
              <MeSlider
                min={0}
                max={1}
                step={0.05}
                value={curErosionColor}
                label={`${Math.round(curErosionColor * 100)}%`}
                ariaLabel="Erosion color"
                onChange={(erosionColor) => onUpdate(planet.id, { erosionColor })}
              />
            </div>
            <div className="me-row">
              <span>Clouds</span>
              <MeSlider
                min={0}
                max={1}
                step={0.02}
                value={curClouds}
                label={`${Math.round(curClouds * 100)}%`}
                ariaLabel="Cloud cover"
                onChange={(clouds) => onUpdate(planet.id, { clouds })}
              />
            </div>
            <div className="me-row">
              <span>Surface glow</span>
              <MeSlider
                min={0}
                max={2.5}
                step={0.05}
                value={curLights}
                label={curLights.toFixed(2)}
                ariaLabel="Surface lights and glow"
                onChange={(lights) => onUpdate(planet.id, { lights })}
              />
            </div>
            <div className={`me-row${hasCustomSurface ? "" : " me-row--last"}`}>
              <span>Axial tilt</span>
              <MeSlider
                min={-1.2}
                max={1.2}
                step={0.05}
                value={curTilt}
                label={`${Math.round((curTilt * 180) / Math.PI)}°`}
                ariaLabel="Axial tilt"
                onChange={(tilt) => onUpdate(planet.id, { tilt })}
              />
            </div>
            {hasCustomSurface ? (
              <div className="me-foot-act">
                <button
                  type="button"
                  className="me-btn"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    onUpdate(planet.id, {
                      seed: undefined,
                      relief: undefined,
                      erosionColor: undefined,
                      clouds: undefined,
                      lights: undefined,
                      tilt: undefined,
                    });
                  }}
                >
                  Reset to default {planet.look} look
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        {activeTab === "control" ? (
          <>
            <MatchupSelector
              matchupKey={matchupKey}
              onChangeMatchupKey={onChangeMatchupKey}
              showLegend
            />
            <div className="me-row">
              <span>Starts as</span>
              <Seg
                value={effControl.owner ?? "none"}
                options={[
                  { id: "a", label: "Faction A", color: colorA },
                  { id: "none", label: "Neutral" },
                  { id: "b", label: "Faction B", color: colorB },
                ]}
                onPick={(id) => onSetOwner(planet.id, id === "none" ? null : (id as GalaxySide))}
              />
            </div>
            <div className="me-row">
              <span>Capital</span>
              <Seg
                value={effControl.capital ?? "none"}
                options={[
                  { id: "none", label: "None" },
                  { id: "a", label: "Faction A", color: colorA },
                  { id: "b", label: "Faction B", color: colorB },
                ]}
                onPick={(id) => onSetCapital(planet.id, id === "none" ? undefined : (id as GalaxySide))}
              />
            </div>
            <div className="me-row">
              <span>Fleet start</span>
              <Seg
                value={
                  effFleetStart.a === planet.id
                    ? "a"
                    : effFleetStart.b === planet.id
                      ? "b"
                      : "none"
                }
                options={[
                  { id: "a", label: "Faction A", color: colorA },
                  { id: "none", label: "Neither" },
                  { id: "b", label: "Faction B", color: colorB },
                ]}
                onPick={(id) => {
                  if (id === "a" || id === "b") onSetFleetStart(id, planet.id);
                }}
              />
            </div>
            <div className="me-row">
              <span>Capture multiplier</span>
              <MeNumberField
                value={planet.winMultiplier}
                rule={MULTIPLIER_RULE}
                ariaLabel="Capture multiplier"
                onCommit={(winMultiplier) => onUpdate(planet.id, { winMultiplier })}
              />
            </div>
            <div className={`me-row${effControl.customized ? "" : " me-row--last"}`}>
              <span>Loss multiplier</span>
              <MeNumberField
                value={planet.lossMultiplier}
                rule={MULTIPLIER_RULE}
                ariaLabel="Loss multiplier"
                onCommit={(lossMultiplier) => onUpdate(planet.id, { lossMultiplier })}
              />
            </div>
            {effControl.customized ? (
              <div className="me-foot-act">
                <button
                  type="button"
                  className="me-btn"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    onResetPlanetOverride(planet.id);
                  }}
                >
                  Inherit Any faction defaults
                </button>
              </div>
            ) : null}
          </>
        ) : null}

        {activeTab === "match" ? (
          <div className="me-matches">
            <div className="me-matches-head">
              <span className={matchOptions.length > 1 && !probCheck.valid ? "is-bad" : undefined}>
                {matchOptions.length === 1
                  ? "Match"
                  : `${matchOptions.length} matches · Sum ${probCheck.sum.toFixed(2)}`}
              </span>
              <div className="me-matches-acts">
                {matchOptions.length > 1 ? (
                  <button
                    type="button"
                    className="me-inline-act"
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      const eq = equalizeBattleOptions(matchOptions);
                      onUpdate(planet.id, { battle: optionsToBattleSpec(eq) });
                    }}
                  >
                    Equalize
                  </button>
                ) : null}
                <button
                  type="button"
                  className="me-inline-act"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    onAddBattleSlot(planet.id);
                  }}
                >
                  <PlusIcon size={12} /> Add match
                </button>
              </div>
            </div>

            {matchOptions.length > 1 && !probCheck.valid && probCheck.error ? (
              <div className="me-inline-err" role="alert">
                {probCheck.error}
              </div>
            ) : null}

            {matchOptions.map((opt, idx) => (
              <div
                key={`${opt.map}::${opt.gamemode}::${idx}`}
                className={`me-match-row${idx === matchOptions.length - 1 ? " is-last" : ""}`}
              >
                <div className="me-match-line">
                  <button
                    type="button"
                    className="me-match-pick"
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      onEditBattleSlot(planet.id, idx);
                    }}
                  >
                    <b>{opt.map}</b>
                    <span>{opt.gamemode}</span>
                  </button>
                  {hasIncompatibleMatchup(matchCompat[idx]?.matchups ?? []) || matchCompat[idx]?.nativeMaps === false ? (
                    <button
                      type="button"
                      className="me-match-info"
                      aria-label={`${opt.map} ${opt.gamemode} compatibility`}
                      onMouseEnter={playHoverSound}
                      onClick={() => {
                        playClickSound("soft");
                        setCompatIndex(idx);
                      }}
                    >
                      i
                    </button>
                  ) : null}
                  {matchOptions.length > 1 ? (
                    <>
                      <MeNumberField
                        className={`me-prob-input${!probCheck.valid || opt.weight <= 0 ? " is-bad" : ""}`}
                        ariaLabel={`${opt.map} ${opt.gamemode} probability`}
                        value={round4(opt.weight)}
                        rule={WEIGHT_RULE}
                        onCommit={(weight) => commitWeight(idx, weight)}
                      />
                      <button
                        type="button"
                        className="me-match-del"
                        aria-label="Remove match"
                        onMouseEnter={playHoverSound}
                        onClick={() => {
                          playClickSound("soft");
                          const nextOpts = removeBattleOption(matchOptions, idx);
                          onUpdate(planet.id, { battle: optionsToBattleSpec(nextOpts) });
                        }}
                      >
                        ×
                      </button>
                    </>
                  ) : null}
                </div>
              </div>
            ))}
            <div className="me-fallbacks">
              <div className="me-row me-row--last">
                <span>
                  Fallbacks
                  <button
                    type="button"
                    className="me-about"
                    aria-label="About fallbacks"
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      setAboutFallbacks(true);
                    }}
                  >
                    i
                  </button>
                </span>
                <Seg
                  value={showFallbacks ? "show" : "hide"}
                  options={[
                    { id: "hide", label: "Hide" },
                    { id: "show", label: "Show" },
                  ]}
                  onPick={(id) => setShowFallbacks(id === "show")}
                />
              </div>
              {showFallbacks ? (
                <>
                  <div className="me-row me-row--last">
                    <span>Preset</span>
                    <MeStepper
                      value={presetName}
                      prevLabel="Previous fallback preset"
                      nextLabel="Next fallback preset"
                      onPrev={() => stepEra(-1)}
                      onNext={() => stepEra(1)}
                    />
                  </div>
                  {stranded.length === 0 ? <em className="me-none">Every match works with this preset.</em> : null}
                  {stranded.map(({ option, index }) => {
                    const set = planet.eraFallbacks?.[matchKey(option.map, option.gamemode)]?.[era];
                    return (
                      <div key={`${option.map}::${option.gamemode}::${index}`} className="me-fallback">
                        <span>
                          {option.map}, {option.gamemode}
                        </span>
                        <div className="me-match-line">
                          <button
                            type="button"
                            className="me-match-pick"
                            onMouseEnter={playHoverSound}
                            onClick={() => {
                              playClickSound("soft");
                              onEditEraFallback(planet.id, index, era);
                            }}
                          >
                            <b>{set?.map ?? "Random"}</b>
                            <span>{set?.gamemode}</span>
                          </button>
                          {set ? (
                            <button
                              type="button"
                              className="me-match-del"
                              aria-label="Remove fallback"
                              onMouseEnter={playHoverSound}
                              onClick={() => {
                                playClickSound("soft");
                                onClearEraFallback(planet.id, option, era);
                              }}
                            >
                              ×
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </>
              ) : null}
            </div>
            {aboutFallbacks ? <AboutFallbacksDialog onClose={() => setAboutFallbacks(false)} /> : null}
            {compatOpen && compatIndex !== null ? (
              <MatchCompatModal
                map={compatOpen.map}
                gamemode={compatOpen.gamemode}
                rows={matchCompat[compatIndex]?.matchups ?? []}
                nativeMaps={matchCompat[compatIndex]?.nativeMaps ?? true}
                onClose={() => setCompatIndex(null)}
              />
            ) : null}
          </div>
        ) : null}

        {activeTab === "bonus" ? (
          <div className="me-bonus-tab">
            <section className="me-bonus-section" aria-label="Applied bonuses">
              <div className="me-sec-head">
                <span>Applied on world</span>
                <em>{planet.bonuses.length}</em>
              </div>
              {planet.bonuses.length === 0 ? (
                <div className="me-bonus-empty">No bonuses assigned yet.</div>
              ) : (
                <div className="me-bonus-list">
                  {planet.bonuses.map((bonus, index) => {
                    const info = describeBonus(bonus);
                    return (
                      <div key={index} className="me-bonus-row">
                        <span className="me-bonus-ico">
                          <BonusTypeIcon type={bonus.type} />
                        </span>
                        <div className="me-bonus-copy">
                          <div className="me-bonus-head">
                            <b>{info.title}</b>
                            <span className={`me-bonus-tag${bonus.factions?.length ? " is-scoped" : ""}`}>
                              {info.scope}
                            </span>
                          </div>
                          <p>{info.desc}</p>
                        </div>
                        <button
                          type="button"
                          className="me-bonus-del"
                          aria-label="Remove bonus"
                          onMouseEnter={playHoverSound}
                          onClick={() =>
                            onUpdate(planet.id, {
                              bonuses: planet.bonuses.filter((_, i) => i !== index),
                            })
                          }
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="me-bonus-builder" aria-label="Add new bonus">
              <div className="me-sec-head">
                <span>Add new bonus</span>
                <em>Draft</em>
              </div>
              <select
                className="me-select"
                aria-label="Bonus type"
                value={bonusType}
                onChange={(e) => {
                  const nextType = e.currentTarget.value as PlanetBonus["type"];
                  setBonusType(nextType);
                  const pool = nextType === "recruitment-center" ? items.filter((i) => i.factionId !== null) : items;
                  const item = pool.find((i) => i.key === bonusItemKey) ?? pool[0];
                  const spec = numberFieldFor(nextType, item?.group ?? "");
                  if (spec) setBonusNum(spec.initial);
                }}
              >
                <option value="battle-income">Battle income</option>
                <option value="shipyard">Shipyard</option>
                <option value="trade-hub">Trade hub</option>
                <option value="recruitment-center">Recruitment center</option>
                <option value="shop-discount">Shop discount</option>
                <option value="unlock">Unlock</option>
                <option value="grant">Grant</option>
              </select>
              {needsItem ? (
                <button
                  type="button"
                  className="me-select me-ip-open"
                  aria-label="Bonus target item"
                  onMouseEnter={playHoverSound}
                  onClick={() => {
                    playClickSound("soft");
                    setPickingItem(true);
                  }}
                >
                  {selectedItem?.name ?? "Choose"}
                  <span>
                    {selectedItem?.factionId
                      ? (catalogFactions.find((f) => f.id === selectedItem.factionId)?.name ?? "")
                      : "Upgrade"}
                  </span>
                </button>
              ) : null}
              {pickingItem ? (
                <BonusItemPickerModal
                  title={ITEM_PICKER_TITLES[bonusType] ?? "Shop item"}
                  items={pickerItems}
                  current={selectedItem?.key ?? bonusItemKey}
                  onSelect={(key) => {
                    setBonusItemKey(key);
                    const spec = numberFieldFor(bonusType, pickerItems.find((i) => i.key === key)?.group ?? "");
                    if (spec && spec.label !== numberField?.label) setBonusNum(spec.initial);
                  }}
                  onClose={() => setPickingItem(false)}
                />
              ) : null}
              {bonusType === "unlock" ? (
                <div className="me-bonus-num-row">
                  <span>Free unlock</span>
                  <Seg
                    value={bonusFree ? "yes" : "no"}
                    options={[
                      { id: "no", label: "No" },
                      { id: "yes", label: "Yes" },
                    ]}
                    onPick={(id) => setBonusFree(id === "yes")}
                  />
                </div>
              ) : null}
              {numberField ? (
                <div className="me-bonus-num-row">
                  <span>{numberField.label}</span>
                  <MeNumberField
                    key={bonusType}
                    value={bonusNum}
                    rule={numberField.rule}
                    ariaLabel={numberField.label}
                    onCommit={setBonusNum}
                  />
                </div>
              ) : null}
              <FactionScopeSelect
                factions={catalogFactions}
                selected={effectiveBonusFactions}
                locked={autoScope.locked}
                onToggle={toggleManualFaction}
                onClear={() => setBonusManualFactions([])}
              />
              <div className="me-bonus-preview">
                <BonusTypeIcon type={bonusType} />
                <div>
                  <div className="me-bonus-head">
                    <b>{describeBonus(previewBonus).title}</b>
                    <span className={`me-bonus-tag${previewBonus.factions?.length ? " is-scoped" : ""}`}>
                      {describeBonus(previewBonus).scope}
                    </span>
                  </div>
                  <p>{describeBonus(previewBonus).desc}</p>
                </div>
              </div>
              {bonusConflict ? (
                <div className="me-inline-err" role="alert">
                  {bonusConflict}
                </div>
              ) : null}
              <button
                type="button"
                className="me-btn"
                disabled={Boolean(bonusConflict)}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  addBonus();
                }}
              >
                Add bonus
              </button>
            </section>
          </div>
        ) : null}
      </ScrollFadeBox>

      <div className="me-insp-foot">
        <button
          type="button"
          className="me-btn me-btn--bad"
          disabled={draft.planets.length <= 2}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onDelete(planet.id);
          }}
        >
          Delete
        </button>
      </div>
    </aside>
  );
}
