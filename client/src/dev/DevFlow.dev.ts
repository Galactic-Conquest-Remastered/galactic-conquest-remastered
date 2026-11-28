// Dev harness: the whole GC flow headless (real shell + gc-master, host and joiner clients) into an Endor battle.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { it } from "vitest";
import { FakeKyberLauncher } from "../app/KyberLauncherPort.js";
import { HostLaunchConfigBuilder } from "../app/HostLaunchConfigBuilder.js";
import { LocalLobbyDraft } from "../app/LocalLobbyDraft.js";
import { BattleJoinTicket } from "../net/BattleJoinTicket.js";
import { ConquestApi } from "../net/ConquestApi.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { OpaqueJsHostClaim } from "../net/testing/OpaqueJsHostClaim.js";
import type { Side } from "../net/wire/primitives.js";

const ROOT = resolve(__dirname, "../../..");
const children: ChildProcess[] = [];

// Logs a harness step.
function log(message: string): void {
  console.log(`[dev-flow] ${message}`);
}

// Polls until the predicate holds.
async function waitFor(fn: () => boolean, label: string, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// Spawns a child and resolves with the first stdout line matching the predicate.
function spawnUntil(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
  match: (line: string) => boolean,
  stdin?: string,
): Promise<{ child: ChildProcess; lines: string[] }> {
  return new Promise((resolveLine, reject) => {
    const child = spawn(command, args, { ...options, stdio: ["pipe", "pipe", "inherit"] });
    children.push(child);
    if (stdin !== undefined) child.stdin!.end(stdin);
    const lines: string[] = [];
    createInterface({ input: child.stdout! }).on("line", (line) => {
      lines.push(line);
      if (match(line)) resolveLine({ child, lines });
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`${command} exited ${code}`)));
  });
}

// Kills every child on exit.
function killAll(): void {
  for (const child of children) child.kill();
}
process.on("exit", killAll);

it("runs a full GC flow into an Endor battle", async () => {
  const shell = await spawnUntil(
    process.env.DEV_SHELL_EXE!,
    [],
    { cwd: ROOT },
    (l) => l.startsWith("SHELL_PORT="),
  );
  const pluginDir = shell.lines.find((l) => l.startsWith("PLUGIN_DIR="))!.slice(11);
  const shellPort = shell.lines.find((l) => l.startsWith("SHELL_PORT="))!.slice(11);
  const shellToken = shell.lines.find((l) => l.startsWith("SHELL_TOKEN="))!.slice(12);
  log(`shell on ${shellPort}, plugin ${pluginDir}`);

  const bootstrap = "dev-flow-bootstrap-token-ok-0123456789";
  const config = HostLaunchConfigBuilder.instance.build({
    draft: LocalLobbyDraft.instance.getSnapshot(),
    bootstrapToken: bootstrap,
    dataDir: `./data/campaigns/dev-${Date.now()}`,
    publicAddress: "127.0.0.1:0",
    port: 0,
  });
  const master = await spawnUntil(
    join(ROOT, "target/debug/gc-master.exe"),
    ["--config", "-"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        GC_SHELL_BATTLE_URL: `http://127.0.0.1:${shellPort}`,
        GC_SHELL_TOKEN: shellToken,
        GC_LOCAL_PLUGIN_DIR: pluginDir,
      },
    },
    (l) => l.includes('"event":"ready"'),
    HostLaunchConfigBuilder.instance.toJson(config),
  );
  const ready = JSON.parse(master.lines.find((l) => l.includes('"event":"ready"'))!);
  const origin = `http://127.0.0.1:${ready.port}`;
  log(`master ready at ${origin}`);

  const api = ConquestApi.forOrigin(origin);
  const hostPassword = "dev-flow-host-password-1234";
  const hostJoin = await api.join(ready.matchID, { name: "Host" });
  if (hostJoin.isErr) throw new Error("host join");
  const hv = hostJoin.value;
  const claimed = await new OpaqueJsHostClaim().claimRemote(origin, hostPassword, bootstrap, {
    matchID: hv.matchID, playerID: hv.playerID, credentials: hv.credentials,
  });
  if (claimed.isErr) throw new Error(`host claim: ${claimed.error}`);
  const host = (await ConquestSession.open({
    serverUrl: origin, matchID: hv.matchID, playerID: hv.playerID, credentials: hv.credentials,
    displayName: "Host", joinCode: ready.joinCode,
  })).unwrapOrElse((error) => { throw new Error(error); });
  const joinerJoin = await api.join(ready.matchID, { name: "Joiner" });
  if (joinerJoin.isErr) throw new Error("joiner join");
  const jv = joinerJoin.value;
  const joiner = (await ConquestSession.open({
    serverUrl: origin, matchID: jv.matchID, playerID: jv.playerID, credentials: jv.credentials,
    displayName: "Joiner", joinCode: ready.joinCode,
  })).unwrapOrElse((error) => { throw new Error(error); });

  const view = () => host.getSnapshot().view;
  await joiner.commands.switchSide("b");
  const sideOf = (side: Side): string | undefined =>
    view()?.players.find((p) => p.side === side && p.role === "player")?.id;
  await waitFor(() => !!sideOf("a") && !!sideOf("b"), "both sides populated");
  const commanders = { a: sideOf("a")!, b: sideOf("b")! };
  const sessionFor = (playerId: string): ConquestSession => (playerId === hv.playerID ? host : joiner);
  log(`commanders ${JSON.stringify(commanders)}`);

  await host.commands.start(commanders);
  await waitFor(() => view()?.phase === "planning", "planning phase");

  // Pick a neighbouring planet whose battle map is Endor, else the first open neighbour.
  const state = view()!;
  const ship = state.fleets.a.ships.find((s) => s.planet);
  if (!ship?.planet) throw new Error("side a has no placed fleet");
  const neighbors = state.galaxy.lanes.flatMap(([a, b]) => (a === ship.planet ? [b] : b === ship.planet ? [a] : []));
  const planet =
    neighbors.find((id) => JSON.stringify(state.galaxy.planets.find((p) => p.id === id)).toLowerCase().includes("endor")) ??
    neighbors[0]!;
  log(`fleet ${ship.id} ${ship.planet} -> ${planet}`);
  await sessionFor(commanders.a).commands.setOrder(ship.id, planet);
  await sessionFor(commanders.a).commands.confirmTurn();
  await sessionFor(commanders.b).commands.skipTurn();

  await waitFor(() => view()?.battle.kind === "ready", "battle server ready", 180_000);
  log("battle started (host joins via listen server)");

  const ticket = await BattleJoinTicket.fetch(joiner.seat());
  const hostTicket = await BattleJoinTicket.fetch(host.seat());
  log(`host ticket ok=${hostTicket.isOk}; joiner creds ${jv.playerID}/${jv.credentials.length}`);
  const fake = new FakeKyberLauncher();
  if (ticket.isOk) await fake.join(ticket.value.serverId, ticket.value.password);
  log(`joiner mock-joined: ${fake.joinedServerIds.join(",") || ticket.isErr ? String((ticket as { error?: Error }).error) : ""}`);
  log("match running. Ctrl+C to stop.");
  await new Promise(() => {});
});
