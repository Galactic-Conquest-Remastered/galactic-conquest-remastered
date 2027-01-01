// Credit ledger pacing: spends at once, income after its action, one line per step, then the lines clear.
import { describe, expect, it } from "vitest";
import type { LedgerChangeView } from "../model/types.js";
import { CreditLedger, LEDGER_HOLD_MS, LEDGER_STEP_MS } from "./CreditLedger.js";

const spend = (seq: number, amount: number): LedgerChangeView => ({ seq, kind: "spend", amount: -amount, label: `Buy ${seq}` });
const income = (seq: number, amount: number): LedgerChangeView => ({ seq, kind: "income", amount, label: `Earn ${seq}` });

describe("CreditLedger", () => {
  it("never replays changes that were already in the log", () => {
    const old = [spend(1, 100), income(2, 50)];
    const ledger = new CreditLedger(old);
    ledger.ingest(old);
    ledger.advance(0);
    expect(ledger.visible()).toEqual([]);
    expect(ledger.uncounted()).toBe(0);
  });

  it("shows a spend at once and counts it as it enters", () => {
    const ledger = new CreditLedger([]);
    ledger.ingest([spend(1, 300)]);
    expect(ledger.uncounted()).toBe(-300);
    ledger.advance(1000);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Buy 1"]);
    expect(ledger.uncounted()).toBe(0);
  });

  it("holds income back until its action has played out", () => {
    const ledger = new CreditLedger([]);
    ledger.ingest([income(1, 500), income(2, 200)]);
    ledger.advance(1000);
    expect(ledger.visible()).toEqual([]);
    expect(ledger.uncounted()).toBe(700);
    ledger.release(() => true);
    ledger.advance(2000);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Earn 1"]);
    expect(ledger.uncounted()).toBe(200);
    ledger.advance(2000 + LEDGER_STEP_MS);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Earn 1", "Earn 2"]);
    expect(ledger.uncounted()).toBe(0);
  });

  it("holds a loss back with the turn's income and leaves the counter alone", () => {
    const loss: LedgerChangeView = { seq: 1, kind: "lost", count: 5, label: "Rocket Trooper" };
    const ledger = new CreditLedger([]);
    ledger.ingest([loss]);
    ledger.advance(1000);
    expect(ledger.visible()).toEqual([]);
    expect(ledger.uncounted()).toBe(0);
    ledger.release(() => true);
    ledger.advance(2000);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Rocket Trooper"]);
  });

  it("lines losses up after every credit line, whatever order they arrived in", () => {
    const loss: LedgerChangeView = { seq: 1, kind: "lost", count: 5, label: "Rocket Trooper" };
    const ledger = new CreditLedger([]);
    ledger.ingest([loss, income(2, 150)]);
    ledger.release(() => true);
    ledger.ingest([spend(3, 100)]);
    for (const step of [0, 1, 2]) ledger.advance(step * LEDGER_STEP_MS);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Earn 2", "Buy 3", "Rocket Trooper"]);
  });

  it("releases each battle's lines on their own", () => {
    const ledger = new CreditLedger([]);
    ledger.ingest([{ ...income(1, 500), planetId: "kuat" }, { ...income(2, 200), planetId: "hoth" }]);
    ledger.release((planetId) => planetId === "kuat");
    ledger.advance(0);
    ledger.advance(LEDGER_STEP_MS);
    expect(ledger.visible().map((row) => row.label)).toEqual(["Earn 1"]);
    expect(ledger.uncounted()).toBe(200);
    expect(ledger.waiting()).toBe(true);
  });

  it("clears the lines once the hold after the last one runs out", () => {
    const ledger = new CreditLedger([]);
    ledger.ingest([spend(1, 100)]);
    ledger.advance(0);
    expect(ledger.nextWakeAt()).toBe(LEDGER_HOLD_MS);
    ledger.advance(LEDGER_HOLD_MS - 1);
    expect(ledger.visible()).toHaveLength(1);
    ledger.advance(LEDGER_HOLD_MS);
    expect(ledger.visible()).toEqual([]);
    expect(ledger.nextWakeAt()).toBeNull();
  });
});
