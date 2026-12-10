// Checks that the battle config's Lua literal reads back as the JSON gc-battle rendered it from.
import { describe, expect, it } from "vitest";
import { parseLuaLiteral } from "./LuaLiteral.js";

describe("parseLuaLiteral", () => {
  it("reads gc-battle's nested tables, arrays and nil", () => {
    expect(parseLuaLiteral('return { ["a"] = { 1, true, nil } }\n')).toEqual({ a: [1, true, null] });
  });

  it("reads every escape gc-battle writes", () => {
    expect(parseLuaLiteral('"a\\"b\\\\c\\nd\\000e]]"')).toBe('a"b\\c\nd\u0000e]]');
  });

  it("reads an empty table as an empty list and keeps negative and decimal numbers", () => {
    expect(parseLuaLiteral('{ ["x"] = {}, ["y"] = -3, ["z"] = 0.5 }')).toEqual({ x: [], y: -3, z: 0.5 });
  });

  it("refuses text after the literal", () => {
    expect(() => parseLuaLiteral("{ 1 } junk")).toThrow(/unexpected text/);
  });
});
