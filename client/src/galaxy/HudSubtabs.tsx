// The subtab strip above a HUD tab's box (Campaign, Command).
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./HudSubtabs.css";

type Subtab<Id extends string> = { id: Id; label: string; disabled?: boolean };

type HudSubtabsProps<Id extends string> = {
  items: readonly Subtab<Id>[];
  selected: Id;
  onSelect: (id: Id) => void;
};

// Pipe-divided labels; the selected one is underlined and a disabled one is dimmed.
export function HudSubtabs<Id extends string>({ items, selected, onSelect }: HudSubtabsProps<Id>) {
  return (
    <div className="gx-subtabs gx-hit" role="tablist">
      {items.map((item, index) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === selected}
          disabled={item.disabled}
          className={`menu-enter-fade${item.id === selected ? " is-on" : ""}`}
          style={{ animationDelay: `${120 + index * 40}ms` }}
          onMouseEnter={item.disabled ? undefined : playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onSelect(item.id);
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
