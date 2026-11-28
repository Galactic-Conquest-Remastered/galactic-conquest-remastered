// Node e2e helper: a loopback stand-in for the desktop shell's battle routes that "starts" a listen server.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";

/** One request the server made to the shell. */
export type ShellCall = { path: string; body: Record<string, unknown> };

/** Answers `POST /battle/start` with a fixed server id and records every call that carries its token. */
export class FakeBattleShell {
  readonly calls: ShellCall[] = [];
  /** Paths of calls refused for a missing or wrong token. */
  readonly refused: string[] = [];
  /** Bearer token the shell requires, like the desktop shell's per-session token. */
  readonly token = randomBytes(32).toString("hex");

  private constructor(
    private readonly server: Server,
    readonly serverId: string,
  ) {}

  /** Listens on a free loopback port. */
  static async start(serverId = "kyber-e2e-1"): Promise<FakeBattleShell> {
    let shell: FakeBattleShell | undefined;
    const server = createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => (text += chunk));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (!shell?.admits(req)) {
          shell?.refused.push(req.url ?? "");
          res.statusCode = 401;
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return;
        }
        shell.calls.push({ path: req.url ?? "", body: text ? (JSON.parse(text) as Record<string, unknown>) : {} });
        res.end(req.url === "/battle/start" ? JSON.stringify({ serverId }) : "{}");
      });
    });
    shell = new FakeBattleShell(server, serverId);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return shell;
  }

  /** True when the request carries this shell's bearer token. */
  private admits(req: IncomingMessage): boolean {
    return req.headers.authorization === `Bearer ${this.token}`;
  }

  /** `http://127.0.0.1:<port>`, for the server's `hosting.shellUrl`. */
  get url(): string {
    const address = this.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return `http://127.0.0.1:${port}`;
  }

  /** The password the server gave the shell for the latest battle, or null. */
  get lastPassword(): string | null {
    const start = this.calls.filter((call) => call.path === "/battle/start").at(-1);
    return typeof start?.body.password === "string" ? start.body.password : null;
  }

  /** Stops listening. */
  async stop(): Promise<void> {
    await new Promise<void>((done) => this.server.close(() => done()));
  }
}
