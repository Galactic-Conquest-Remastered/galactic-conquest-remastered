// The standing comeback row on ship tags.
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FleetBadgeView, ShipDiamondView } from "./MoveButton.js";

describe("comeback marker", () => {
  const elRef = createRef<HTMLDivElement>();

  it("tags a ship that has only its diamond while its side holds the bonus, and not otherwise", () => {
    expect(renderToStaticMarkup(createElement(ShipDiamondView, { elRef, hex: "#f00", comeback: true }))).toContain("Comeback bonus");
    expect(renderToStaticMarkup(createElement(ShipDiamondView, { elRef, hex: "#f00" }))).not.toContain("gx-tag");
  });

  it("joins a ship's plan tag", () => {
    const markup = renderToStaticMarkup(createElement(FleetBadgeView, { elRef, rows: [], comeback: true }));
    expect(markup).toContain("Comeback bonus");
    expect(markup).toContain("Needs orders");
  });
});
