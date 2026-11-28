// Faction-tabbed card picker for the unit or upgrade a planet bonus targets, styled after the shop cards.
import { useMemo, useState } from "react";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { ShopArtLookup } from "../../galaxy/hud/ShopArtLookup.js";
import { BfButton, BfDialog, useDialogClose } from "../../ui/BfDialog";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import type { BonusItemOption } from "./galaxyDraft";

const UPGRADES_TAB = "upgrades";
// Same order as the shop tabs.
const GROUP_ORDER = ["reinforcements", "vehicles", "heroes", "upgrades"];

type BonusItemPickerModalProps = {
  title: string;
  items: readonly BonusItemOption[];
  /** Key of the item picked when the modal opens. */
  current: string;
  onSelect: (key: string) => void;
  onClose: () => void;
};

// Sort rank of an item's shop group; unknown groups go last.
function groupRank(group: string): number {
  const rank = GROUP_ORDER.indexOf(group);
  return rank === -1 ? GROUP_ORDER.length : rank;
}

// Opens on the current item's faction; a card click picks, Confirm (or a double click) applies.
export function BonusItemPickerModal({ title, items, current, onSelect, onClose }: BonusItemPickerModalProps) {
  const [closing, dismiss] = useDialogClose(onClose);
  const factions = useMemo(() => ShippedCatalog.instance.listFactions(), []);
  const tabs = useMemo(
    () => [...factions.map((f) => ({ id: f.id, label: f.name })), { id: UPGRADES_TAB, label: "Upgrades" }],
    [factions],
  );
  const [picked, setPicked] = useState(current);
  const [tab, setTab] = useState(
    () => items.find((i) => i.key === current)?.factionId ?? factions[0]?.id ?? UPGRADES_TAB,
  );
  const cards = useMemo(
    () =>
      items
        .filter((i) => (tab === UPGRADES_TAB ? i.factionId === null : i.factionId === tab))
        .sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.name.localeCompare(b.name)),
    [items, tab],
  );
  const pickedItem = items.find((i) => i.key === picked);
  const pickedFaction = pickedItem?.factionId
    ? (factions.find((f) => f.id === pickedItem.factionId)?.name ?? pickedItem.factionId)
    : "Upgrade";

  // Applies a pick and closes.
  function confirm(key: string) {
    onSelect(key);
    dismiss();
  }

  return (
    <BfDialog aur="REQUISITION" title={title} size="wide" closing={closing} onCancel={dismiss}>
      <div className="me-ip-wrap">
        <div className="me-bp-cats">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`me-bp-pill${tab === t.id ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setTab(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="me-ip-grid">
          {cards.map((item) => {
            const art = ShopArtLookup.instance.portraitUrl(item.id, item.factionId ?? undefined);
            return (
              <button
                key={item.key}
                type="button"
                className={`me-ip-card${picked === item.key ? " is-on" : ""}`}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  setPicked(item.key);
                }}
                onDoubleClick={() => confirm(item.key)}
              >
                {art ? (
                  <img
                    className={`me-ip-art${item.factionId === null ? " me-ip-art--upgrade" : ""}`}
                    src={art}
                    alt=""
                    draggable={false}
                  />
                ) : (
                  <div className="me-ip-art me-ip-art--empty" />
                )}
                <div className="me-ip-fade">
                  <b>{item.name}</b>
                </div>
              </button>
            );
          })}
        </div>

        <div className="me-bp-foot">
          <div className="me-bp-summary">
            {pickedItem ? (
              <>
                <b>{pickedItem.name}</b>
                <span>{pickedFaction}</span>
              </>
            ) : (
              <em>Select a card</em>
            )}
          </div>
          <div className="bf-dlg-acts">
            <BfButton onClick={dismiss}>Cancel</BfButton>
            <BfButton kind="hot" disabled={!pickedItem} onClick={() => pickedItem && confirm(pickedItem.key)}>
              Confirm
            </BfButton>
          </div>
        </div>
      </div>
    </BfDialog>
  );
}
