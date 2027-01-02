// Shared menu marks used across hub, host select, and lobby.
import { formatCredits } from "@shared/gameplay/creditDisplay.js";

// Small check for ready-status chips.
export function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 12l5 5L19 7"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Library mark for the saved-campaigns crate.
export function LibraryIcon() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 19.5A2.5 2.5 0 016.5 17H20"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

// Rebel Alliance mark (Font Awesome brands rebel).
export function RebelIcon({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="#fff" aria-hidden="true">
      <path d="M461.8 0H50.2C22.5 0 0 22.5 0 50.2v411.6C0 489.5 22.5 512 50.2 512h411.6c27.7 0 50.2-22.5 50.2-50.2V50.2C512 22.5 489.5 0 461.8 0zM256 96.1l96.4 48.2-96.4 48.2-96.4-48.2 96.4-48.2zM128 192.1l128 64 128-64v128l-128 64-128-64v-128zm0 160l128 64 128-64v128l-128 64-128-64v-128z" />
    </svg>
  );
}

// Galactic Empire mark (Font Awesome brands empire).
export function EmpireIcon({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="#fff" aria-hidden="true">
      <path d="M248.1 64.1 456 168.1v207.9L248.1 479.9 40.3 375.9V168.1l207.8-104zm0 48L88.3 168.1v167.9l159.8 79.9 159.8-79.9V168.1l-159.8-56zm0 96.1 96.4 48.2-96.4 48.2-96.4-48.2 96.4-48.2z" />
    </svg>
  );
}

/** SVG path of `UsersIcon` on its 24-unit viewBox; the planet vote chip strokes the same glyph on canvas. */
export const USERS_ICON_PATH =
  "M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 11a4 4 0 100-8 4 4 0 000 8zM22 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75";

// Users mark for the lobby player chip.
export function UsersIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d={USERS_ICON_PATH}
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Route mark for the galaxy map tab and ship move orders.
export function RouteIcon({ size = 20 }: { size?: number; active?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="6" cy="19" r="3" stroke="currentColor" strokeWidth="2" />
      <circle cx="18" cy="5" r="3" stroke="currentColor" strokeWidth="2" />
      <path d="M8.5 17.5L15.5 7.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// Gem mark for the galaxy bonuses tab.
export function GemIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6 3h12l4 7-10 11L2 10l4-7z"
        stroke="#9aa6ab"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Rank insignia for the galaxy command tab. Path is "military-rank" from Tabler Icons (MIT, see THIRD-PARTY-NOTICES.md).
export function CommandIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 7v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7l6-4z" />
        <path d="m10 13l2-1l2 1m-4 4l2-1l2 1m-4-8l2-1l2 1" />
      </g>
    </svg>
  );
}

// Flag mark for the galaxy campaign tab.
export function FlagIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 22V4M4 4h12l-2 4 2 4H4" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

// Galactic credit mark: slanted "7" crossed by two vertical ticks. Path is Wikimedia Commons "Republic credit symbol.svg" (public domain). `size` is the glyph height; use the digits' cap height (about 0.72 of the font size) to sit level with text. Inherits the text color.
export function CreditIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={(size * 300) / 510}
      height={size}
      viewBox="0 0 300 510"
      preserveAspectRatio="xMidYMid meet"
      fill="currentColor"
      aria-hidden="true"
      className="gx-credit-ico"
    >
      <g transform="translate(-78.375221,-195.29079)">
        <path d="m 127.51851,210.44302 0,92.55075 -26.48392,0 0,105.90712 26.76992,0 0,92.26476 19.64845,0 0,-92.26476 39.8689,0 0,92.80816 19.64844,0 0,-92.80816 46.36118,0 -117.67791,278.02646 73.08996,0.0262 151.06708,-383.9598 -152.84031,0 0,-92.55075 -19.64844,0 0,92.55075 -39.5829,0 0,-92.55075 -20.22045,0 z" />
      </g>
    </svg>
  );
}

// Credit amount: the credit mark as a prefix, then the number.
export function Credits({ amount, size = 14 }: { amount: number; size?: number }) {
  return (
    <span className="gx-credits">
      <CreditIcon size={size} />
      <span className="gx-credits-n">{formatCredits(amount)}</span>
    </span>
  );
}

// Star mark for hero-planet slots and starred campaigns (filled).
export function StarIcon({ size = 22, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 2l2.4 7.4H22l-6 4.6 2.3 7-6.3-4.6L5.7 21l2.3-7-6-4.6h7.6L12 2z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// User silhouette for locked hero slots.
export function UserRoundIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="2" />
      <path d="M5 21c0-4 3.5-6 7-6s7 2 7 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// Lock mark for hero slots not yet unlocked.
export function LockIcon({ size = 10 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" strokeWidth="2" />
      <path d="M8 11V8a4 4 0 118 0v3" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

// Folder mark for importing mods from this computer.
export function FolderIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3 7h6l2 2h10v10H3V7z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Trash mark for deleting installed mods or a collection.
export function TrashIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M9 7V5h6v2M6 7l1 13h10l1-13" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

// Pencil mark for host-editable lobby rows.
export function PencilIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 20h9M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4 12.5-12.5z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Plus mark for adding selected mods to a collection.
export function PlusIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

// X mark for removing a mod from a collection.
export function CloseIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

// Two stacked sheets for duplicating a collection.
export function CopyIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M9 9h11v11H9V9z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M15 9V4H4v11h5" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}

// Tray with downward arrow for importing a gameplay preset file.
export function ImportIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3v12m0 0l-4-4m4 4l4-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 16v4h16v-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Tray with upward arrow for exporting a gameplay preset file.
export function ExportIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 15V3m0 0L8 7m4-4l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 16v4h16v-4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Cog mark for the Galaxy Settings button.
export function GearIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Left chevron (Lucide chevron-left) for going back a page.
export function ChevronLeftIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m15 18-6-6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Right chevron (Lucide chevron-right) for going forward a page.
export function ChevronRightIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="m9 18 6-6-6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
