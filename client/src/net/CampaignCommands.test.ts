// Every seat command has a typed sender that sends exactly that command; server-only commands have none.
import { describe, expect, it } from "vitest";
import { Task } from "true-myth/task";
import { CampaignCommands, CommandSink, SERVER_ONLY_COMMANDS } from "./CampaignCommands.js";
import type { CommandTask } from "./PendingCommands.js";
import { CommandSchema, type Command } from "./wire/commands.js";

/** Records commands and acks them. */
class RecordingSink extends CommandSink {
  readonly sent: Command[] = [];

  /** Records and acks. */
  send(command: Command): CommandTask {
    this.sent.push(command);
    return Task.resolve<void, never>(undefined) as CommandTask;
  }
}

/** Calls every sender once with sample arguments. */
function sendAll(commands: CampaignCommands): void {
  const report = { durationSeconds: 60, players: [], used: { a: {}, b: {} } };
  void commands.switchSide("b");
  void commands.leave();
  void commands.setKyberIdentity("1", "Persona");
  void commands.reportModSync({ synced: 0, total: 1, status: "missing" });
  void commands.editSettings({ name: "x" });
  void commands.kick("2");
  void commands.ban("2");
  void commands.assignSide("2", null);
  void commands.setCoopSide("b");
  void commands.setMods([]);
  void commands.start();
  void commands.pauseClock();
  void commands.resumeClock();
  void commands.setOrder("1", "naboo");
  void commands.clearOrder("1");
  void commands.buyShip("hoth");
  void commands.buyItem("trooper");
  void commands.confirmTurn();
  void commands.skipTurn();
  void commands.reopenTurn();
  void commands.shopVote("trooper");
  void commands.clearShopVote();
  void commands.fleetVote("1", "naboo");
  void commands.holdVote();
  void commands.callElection();
  void commands.stand();
  void commands.castBallot("3");
  void commands.handOver("3");
  void commands.surrender();
  void commands.winBattle();
  void commands.reportBattle("a", report);
  void commands.retryBattleServer();
}

describe("CampaignCommands", () => {
  it("covers every command a seat may send, each as a valid wire command", () => {
    const sink = new RecordingSink();
    sendAll(new CampaignCommands(sink));
    for (const command of sink.sent) expect(CommandSchema.safeParse(command).success, command.type).toBe(true);
    const wireTypes = CommandSchema.options.flatMap((option) => [
      ...((option as unknown as { _zod: { propValues: { type: Set<string> } } })._zod.propValues.type ?? []),
    ]);
    const seatTypes = wireTypes.filter((type) => !(SERVER_ONLY_COMMANDS as readonly string[]).includes(type));
    expect(new Set(sink.sent.map((command) => command.type))).toEqual(new Set(seatTypes));
  });

  it("sends toggled hold votes and default commander picks as nulls", () => {
    const sink = new RecordingSink();
    const commands = new CampaignCommands(sink);
    void commands.holdVote();
    void commands.start();
    expect(sink.sent).toEqual([
      { type: "holdVote", hold: null },
      { type: "start", commanders: { a: null, b: null } },
    ]);
  });
});
