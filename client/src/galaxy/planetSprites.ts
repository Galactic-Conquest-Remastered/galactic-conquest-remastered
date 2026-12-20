// Canvas-drawn sprite materials for planet callouts (hex and name), neutral and waypoint labels, and rings.
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace, SpriteMaterial } from "three";
import cisEmblem from "../assets/faction-cis.svg";
import empireEmblem from "../assets/faction-empire.svg";
import firstOrderEmblem from "../assets/faction-first-order.svg";
import rebelEmblem from "../assets/faction-rebel.svg";
import republicEmblem from "../assets/faction-republic.svg";
import type { Planet, RouteTier, Side } from "./galaxyData";
import { USERS_ICON_PATH } from "../ui/icons";
import { SidePresentation } from "./model/SidePresentation.js";
import { factionPalette } from "./model/presentation.js";
import { labelHex } from "./sceneShared";

const NAME_PX = 56;
const SUB_PX = 30;
const NAME_FONT = `700 ${NAME_PX}px "Roboto Condensed", sans-serif`;
const SUB_FONT = `400 ${SUB_PX}px "Roboto Condensed", sans-serif`;
const HEX_H = 92;
const HEX_W = HEX_H * 0.866;
const PAD = 12;
const RING_PX = 256;
const TITLE = "#ffffff";
const CAPITAL_TEXT = "CAPITAL";
const CAPITAL_TRACK = "7px";
const HAIRLINE = "#d2dce2";

export type EmblemKey = "rebel" | "empire" | "republic" | "cis" | "firstOrder";
export type SpriteAssets = Record<EmblemKey, HTMLImageElement>;
/** `heightScale` is how much taller the canvas is than a one-line name (1 when absent), so the name keeps its size. */
export type CalloutSprite = { material: SpriteMaterial; aspect: number; heightScale?: number };

// Loads one emblem SVG as a decoded image.
function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}

// Menu fonts are loaded before any canvas text is drawn, or it falls back to a system face.
export const MENU_FONTS_READY: Promise<unknown> = Promise.all([
  document.fonts.load(NAME_FONT),
  document.fonts.load(SUB_FONT),
]);

// Emblems and fonts every callout needs; resolve once and suspend on it.
export const SPRITE_ASSETS: Promise<SpriteAssets> = Promise.all([
  loadImage(rebelEmblem),
  loadImage(empireEmblem),
  loadImage(republicEmblem),
  loadImage(cisEmblem),
  loadImage(firstOrderEmblem),
  MENU_FONTS_READY,
]).then(([rebel, empire, republic, cis, firstOrder]) => ({
  rebel,
  empire,
  republic,
  cis,
  firstOrder,
}));

const calloutCache = new Map<string, CalloutSprite>();
const ringCache = new Map<string, SpriteMaterial>();
const WAYPOINT_NAME = "#9aa6ab";
const voteCache = new Map<string, CalloutSprite>();

// Hairline per tier: amber for the order, the ship tag's grey (#9aa6ab) for the rest.
const VOTE_EDGE: Record<RouteTier, string> = { order: "#ffb90a", lean: "#9aa6ab", open: "#9aa6ab" };
/** Players icon grey and stroke width on the vote chip; a touch brighter and heavier than the tag's #808a90 / 2 because sprite mipmapping thins and dims a 1px line. */
const VOTE_ICON_GREY = "#8c979d";
const VOTE_ICON_STROKE = 2.7;
/** ViewBox size of `UsersIcon`, so the vote chip scales the same glyph as the ship tag. */
const USERS_ICON_BOX = 24;

// Resolves which decoded emblem image to draw for a faction id or fallback side slot.
function emblemFor(assets: SpriteAssets, side: Side, factionId?: string | null): HTMLImageElement {
  switch (factionId) {
    case "galactic-republic":
      return assets.republic;
    case "separatist-alliance":
      return assets.cis;
    case "first-order":
      return assets.firstOrder;
    case "galactic-empire":
      return assets.empire;
    case "rebel-alliance":
    case "resistance":
      return assets.rebel;
    default:
      return assets[SidePresentation.instance.visualSkin(side)];
  }
}

// Wraps a canvas as an sRGB sprite material.
function spriteMaterial(canvas: HTMLCanvasElement, screenSized: boolean): SpriteMaterial {
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.minFilter = LinearMipmapLinearFilter;
  return new SpriteMaterial({
    map,
    transparent: true,
    depthTest: !screenSized,
    depthWrite: false,
    sizeAttenuation: !screenSized,
  });
}

// Traces a pointy-top hexagon centered at (cx, cy).
function hexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, h: number): void {
  const w = h * 0.866;
  ctx.beginPath();
  ctx.moveTo(cx, cy - h / 2);
  ctx.lineTo(cx + w / 2, cy - h / 4);
  ctx.lineTo(cx + w / 2, cy + h / 4);
  ctx.lineTo(cx, cy + h / 2);
  ctx.lineTo(cx - w / 2, cy + h / 4);
  ctx.lineTo(cx - w / 2, cy - h / 4);
  ctx.closePath();
}

// Draws the faction hex: colored edge, faction fill, white emblem.
function drawHex(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  side: Side,
  factionId: string | null | undefined,
  emblem: HTMLImageElement,
  opponentFactionId?: string | null,
): void {
  hexPath(ctx, cx, cy, HEX_H);
  ctx.fillStyle = labelHex(side, factionId, opponentFactionId);
  ctx.fill();
  hexPath(ctx, cx, cy, HEX_H - 12);
  ctx.fillStyle = factionPalette(side, factionId, opponentFactionId).hexFill;
  ctx.fill();
  const e = HEX_H * 0.46;
  ctx.drawImage(emblem, cx - e / 2, cy - e / 2, e, e);
}

// Name label to the right of a site: white or owner-tinted title, black contrast shadow, short underline.
// A capital adds a small tracked "CAPITAL" line under the rule, like a BF2 card's name, rule, stat line.
// A waypoint's name takes the side whose territory it sits in (`waypointSide`), else the muted grey.
export function calloutSprite(
  planet: Planet,
  ownerFactionId?: string | null,
  waypointSide: Side | null = null,
  opponentFactionId?: string | null,
): CalloutSprite {
  if (!planet.capturable) {
    return waypointSprite(
      planet.name,
      waypointSide === null ? WAYPOINT_NAME : labelHex(waypointSide, ownerFactionId, opponentFactionId),
    );
  }
  const name = planet.name.toUpperCase();
  const isCap = Boolean(planet.isCapital);
  const key = `${planet.owner ?? "neutral"}:${ownerFactionId ?? ""}:${opponentFactionId ?? ""}:${name}:${isCap ? "cap" : "std"}:ink`;
  const hit = calloutCache.get(key);
  if (hit) return hit;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = NAME_FONT;
  ctx.letterSpacing = "4px";
  const nameW = ctx.measureText(name).width;
  ctx.font = SUB_FONT;
  ctx.letterSpacing = CAPITAL_TRACK;
  const capW = isCap ? ctx.measureText(CAPITAL_TEXT).width : 0;
  const baseHeight = NAME_PX + PAD * 2 + 8;
  // The capital line hangs below the name; the same pad above keeps the name on the sprite's vertical center.
  const extra = isCap ? SUB_PX + 10 : 0;
  canvas.width = Math.ceil(PAD * 2 + Math.max(nameW, capW));
  canvas.height = baseHeight + extra * 2;
  const top = PAD + extra;

  const tint = labelHex(planet.owner, ownerFactionId, opponentFactionId);
  const fill = planet.owner === null ? TITLE : tint;
  ctx.textBaseline = "top";
  ctx.font = NAME_FONT;
  ctx.letterSpacing = "4px";
  ctx.fillStyle = fill;
  ctx.shadowColor = "rgba(0,0,0,1)";
  ctx.shadowBlur = 16;
  ctx.fillText(name, PAD, top);
  ctx.shadowBlur = 0;
  ctx.fillText(name, PAD, top);
  const lineY = top + NAME_PX + 1;
  ctx.strokeStyle = planet.owner === null ? HAIRLINE : tint;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, lineY);
  ctx.lineTo(PAD + nameW * 0.5, lineY);
  ctx.stroke();

  if (isCap) {
    // Secondary line: lighter weight and a step down from the name, same owner color, so it reads as a stat, not a badge.
    ctx.font = SUB_FONT;
    ctx.letterSpacing = CAPITAL_TRACK;
    ctx.fillStyle = fill;
    ctx.globalAlpha = 0.82;
    ctx.shadowColor = "rgba(0,0,0,1)";
    ctx.shadowBlur = 10;
    ctx.fillText(CAPITAL_TEXT, PAD, lineY + 11);
    ctx.shadowBlur = 0;
    ctx.fillText(CAPITAL_TEXT, PAD, lineY + 11);
    ctx.globalAlpha = 1;
  }

  const sprite = {
    material: spriteMaterial(canvas, true),
    aspect: canvas.width / canvas.height,
    heightScale: canvas.height / baseHeight,
  };
  calloutCache.set(key, sprite);
  return sprite;
}

// Faction hex: thick colored edge, faction fill, white emblem.
export function emblemSprite(
  owner: Side,
  assets: SpriteAssets,
  ownerFactionId?: string | null,
  opponentFactionId?: string | null,
): CalloutSprite {
  const key = `emblem:${owner}:${ownerFactionId ?? ""}:${opponentFactionId ?? ""}:hex`;
  const hit = calloutCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(HEX_W + PAD * 2);
  canvas.height = HEX_H + PAD * 2;
  const ctx = canvas.getContext("2d")!;
  drawHex(
    ctx,
    canvas.width / 2,
    canvas.height / 2,
    owner,
    ownerFactionId,
    emblemFor(assets, owner, ownerFactionId),
    opponentFactionId,
  );
  const sprite = { material: spriteMaterial(canvas, true), aspect: canvas.width / canvas.height };
  calloutCache.set(key, sprite);
  return sprite;
}

// Name only, smaller and muted, for a non-capturable waypoint.
function waypointSprite(rawName: string, fill: string): CalloutSprite {
  const name = rawName.toUpperCase();
  const key = `waypoint:${fill}:${name}`;
  const hit = calloutCache.get(key);
  if (hit) return hit;

  const px = 40;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = `500 ${px}px "Roboto Condensed", sans-serif`;
  ctx.letterSpacing = "3px";
  const nameW = ctx.measureText(name).width;
  canvas.width = Math.ceil(nameW + 28);
  canvas.height = px + 28;
  ctx.font = `500 ${px}px "Roboto Condensed", sans-serif`;
  ctx.letterSpacing = "3px";
  ctx.shadowColor = "rgba(0,0,0,0.95)";
  ctx.shadowBlur = 8;
  ctx.textBaseline = "middle";
  ctx.fillStyle = fill;
  ctx.fillText(name, 14, canvas.height / 2);

  const sprite = { material: spriteMaterial(canvas, true), aspect: canvas.width / canvas.height };
  calloutCache.set(key, sprite);
  return sprite;
}

/** Canvas pixels per CSS pixel of the ship tag, so the vote chip copies the tag's count cell at sprite resolution. */
const VOTE_PX = 2;

// Vote count tag beside a destination: the ship tag's count cell on its own (players icon, gap, count) in a hairline box.
export function voteBadgeSprite(count: number, tier: RouteTier): CalloutSprite {
  const key = `${tier}:${count}`;
  const hit = voteCache.get(key);
  if (hit) return hit;

  // Sizes in tag CSS pixels (GalaxyOverlayApp.css .gx-plan / .gx-fleet-badge-count), scaled to canvas.
  const rowH = 24 * VOTE_PX;
  const padX = 10 * VOTE_PX;
  const icon = 13 * VOTE_PX;
  const gap = 5 * VOTE_PX;
  const line = 1.5 * VOTE_PX;
  const margin = 4;
  const font = `700 ${14 * VOTE_PX}px "Roboto Condensed", sans-serif`;
  const text = String(count);

  const canvas = document.createElement("canvas");
  const measure = canvas.getContext("2d")!;
  measure.font = font;
  measure.letterSpacing = `${0.06 * 14 * VOTE_PX}px`;
  const textW = Math.ceil(measure.measureText(text).width);
  const w = padX + icon + gap + textW + padX;
  canvas.width = w + margin * 2;
  canvas.height = rowH + margin * 2;
  const ctx = canvas.getContext("2d")!;
  const edge = VOTE_EDGE[tier];
  const x0 = margin;
  const y0 = margin;
  const cy = y0 + rowH / 2;

  // Black plate with a hairline, square corners.
  ctx.fillStyle = "rgba(0,0,0,0.74)";
  ctx.fillRect(x0, y0, w, rowH);
  ctx.strokeStyle = edge;
  ctx.lineWidth = line;
  ctx.strokeRect(x0 + line / 2, y0 + line / 2, w - line, rowH - line);

  // Players glyph: the tag's outlined UsersIcon in its muted grey (amber for the order tier).
  const unit = icon / USERS_ICON_BOX;
  ctx.save();
  ctx.translate(x0 + padX, cy - icon / 2);
  ctx.scale(unit, unit);
  ctx.strokeStyle = tier === "order" ? edge : VOTE_ICON_GREY;
  ctx.lineWidth = VOTE_ICON_STROKE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(USERS_ICON_PATH));
  ctx.restore();

  ctx.font = font;
  ctx.letterSpacing = `${0.06 * 14 * VOTE_PX}px`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = tier === "order" ? edge : "#f0f6f8";
  ctx.fillText(text, x0 + padX + icon + gap, cy + VOTE_PX);

  const material = spriteMaterial(canvas, true);
  // Exact HTML colors: the map's ACES tone mapping would otherwise sink these greys toward black.
  material.toneMapped = false;
  // Plain bilinear, no mipmaps: mipmapping smeared the 1px hairline and icon strokes into dim, thick lines.
  const map = material.map!;
  map.generateMipmaps = false;
  map.minFilter = LinearFilter;
  const sprite = { material, aspect: canvas.width / canvas.height };
  voteCache.set(key, sprite);
  return sprite;
}

// Thin owner ring that hugs the site silhouette. Null owner draws the neutral grey ring.
export function ringMaterial(
  side: Side | null,
  factionId?: string | null,
  opponentFactionId?: string | null,
): SpriteMaterial {
  const key = `${side ?? "neutral"}:${factionId ?? ""}:${opponentFactionId ?? ""}`;
  const hit = ringCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = RING_PX;
  const ctx = canvas.getContext("2d")!;
  const c = RING_PX / 2;
  const hex = labelHex(side, factionId, opponentFactionId);
  ctx.strokeStyle = hex;
  ctx.shadowColor = hex;
  ctx.shadowBlur = 8;
  ctx.lineWidth = 5;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  ctx.arc(c, c, c - 10, 0, Math.PI * 2);
  ctx.stroke();
  const material = spriteMaterial(canvas, false);
  ringCache.set(key, material);
  return material;
}

// Ring texture radius as a fraction of the sprite's half-size, for sizing the ring to the planet.
export const RING_FILL = (RING_PX / 2 - 10) / (RING_PX / 2);
