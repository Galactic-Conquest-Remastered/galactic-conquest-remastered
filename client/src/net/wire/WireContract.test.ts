// Parses every Rust-generated fixture with the TS wire schemas and checks nothing is lost or left untyped.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CampaignSettingsSchema } from "@shared/game/settings.js";
import { CommandSchema } from "./commands.js";
import { CampaignEventSchema } from "./events.js";
import { GalaxySchema } from "./galaxy.js";
import * as Http from "./http.js";
import { ChatRefusalSchema } from "./chat.js";
import { ClientMsgSchema, ClosedReasonSchema, ServerMsgSchema } from "./messages.js";
import { Playback } from "./playback.js";
import { RejectSchema } from "./reject.js";

const fixtures = import.meta.glob<unknown>("./fixtures/*.json", { eager: true, import: "default" });

/** The fixture with this file name. */
function fixture(name: string): unknown {
  const value = fixtures[`./fixtures/${name}.json`];
  if (value === undefined) throw new Error(`missing fixture ${name}`);
  return value;
}

/** Parses `raw` and expects the parse to keep every field (no unknown keys stripped). */
function roundTrip<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.parse(raw);
  expect(parsed).toEqual(raw);
  return parsed;
}

/** Values a discriminated union accepts for its tag. */
function tags(options: readonly z.ZodType[], key: string): string[] {
  return options.flatMap((option) => {
    const values = (option as unknown as { _zod: { propValues?: Record<string, Set<unknown>> } })._zod.propValues?.[key];
    return values ? [...values].map(String) : [];
  });
}

const viewNames = Object.keys(fixtures)
  .map((path) => path.replace("./fixtures/", "").replace(".json", ""))
  .filter((name) => name.startsWith("view-"));

describe("wire contract with the Rust server", () => {
  it.each(viewNames)("parses the %s snapshot without losing a field", (name) => {
    const message = roundTrip(ServerMsgSchema, fixture(name));
    expect(message.type).toBe("snapshot");
  });

  it("keeps view settings readable by the shared settings forms", () => {
    for (const name of viewNames) {
      const message = ServerMsgSchema.parse(fixture(name));
      if (message.type !== "snapshot") throw new Error(name);
      expect(CampaignSettingsSchema.safeParse(message.view.settings).success, name).toBe(true);
    }
  });

  it("parses every events frame and agrees with the server's playback budget", () => {
    for (const raw of fixture("events") as unknown[]) {
      const message = roundTrip(ServerMsgSchema, raw);
      if (message.type !== "events") throw new Error("expected an events frame");
      expect(Playback.instance.ms(message.events)).toBe(message.playbackMs);
    }
  });

  it("covers every event type in the fixtures", () => {
    const seen = new Set(
      (fixture("events") as { events: { type: string }[] }[]).flatMap((frame) => frame.events.map((event) => event.type)),
    );
    expect([...seen].sort()).toEqual(tags(CampaignEventSchema.options, "type").sort());
  });

  it("parses every rejection and covers every reject code", () => {
    const codes = (fixture("rejected") as unknown[]).map((raw) => {
      const message = roundTrip(ServerMsgSchema, raw);
      if (message.type !== "rejected") throw new Error("expected a rejected frame");
      return message.reason.code;
    });
    expect(new Set(codes)).toEqual(new Set(tags(RejectSchema.options, "code")));
  });

  it("parses the small server frames", () => {
    const kinds = (fixture("server-misc") as unknown[]).map((raw) => roundTrip(ServerMsgSchema, raw).type);
    expect(new Set(kinds)).toEqual(new Set(["welcome", "ack", "pong", "chat", "chatRefused", "closed"]));
  });

  it("covers every close reason", () => {
    const reasons = (fixture("server-misc") as unknown[]).flatMap((raw) => {
      const message = ServerMsgSchema.parse(raw);
      return message.type === "closed" ? [message.reason] : [];
    });
    expect(new Set(reasons)).toEqual(new Set(ClosedReasonSchema.options));
  });

  it("covers every chat refusal", () => {
    const reasons = (fixture("server-misc") as unknown[]).flatMap((raw) => {
      const message = ServerMsgSchema.parse(raw);
      return message.type === "chatRefused" ? [message.reason] : [];
    });
    expect(new Set(reasons)).toEqual(new Set(ChatRefusalSchema.options));
  });

  it("parses every client frame and covers every command", () => {
    const commands = (fixture("client-messages") as unknown[]).flatMap((raw) => {
      const message = roundTrip(ClientMsgSchema, raw);
      return message.type === "command" ? [message.command.type] : [];
    });
    expect(new Set(commands)).toEqual(new Set(tags(CommandSchema.options, "type")));
  });

  it("parses every HTTP body", () => {
    const bodies = fixture("http") as Record<string, unknown>;
    const schemas: Record<string, z.ZodType> = {
      health: Http.HealthBodySchema,
      info: Http.InfoSchema,
      campaignList: Http.CampaignListSchema,
      joinRequest: Http.JoinRequestSchema,
      joinResponse: Http.JoinResponseSchema,
      seatProof: Http.SeatProofSchema,
      savesRequest: z.array(Http.SavesRequestSchema),
      saveList: Http.SaveListSchema,
      battleTicket: Http.BattleTicketSchema,
      galaxyList: Http.GalaxyListSchema,
      galaxy: GalaxySchema,
      factionList: Http.FactionListSchema,
      error: Http.ErrorBodySchema,
      hostStatus: Http.HostStatusSchema,
      registerStart: Http.RegisterStartSchema,
      registerStarted: Http.RegisterStartedSchema,
      registerFinish: Http.RegisterFinishSchema,
      loginStart: Http.LoginStartSchema,
      loginStarted: Http.LoginStartedSchema,
      loginFinish: Http.LoginFinishSchema,
      loginFinished: Http.LoginFinishedSchema,
    };
    expect(Object.keys(bodies).sort()).toEqual(Object.keys(schemas).sort());
    for (const [name, schema] of Object.entries(schemas)) {
      roundTrip(schema, bodies[name]);
    }
  });
});
