// HTTP client for the Rust server's `/v1` routes on one origin; every failure is a result, never a throw.
import { Result } from "true-myth/result";
import { z } from "zod";
import { GalaxySchema, type Galaxy } from "./wire/galaxy.js";
import {
  BattleTicketSchema,
  CampaignListSchema,
  ErrorBodySchema,
  FactionDetailSchema,
  FactionListSchema,
  GalaxyListSchema,
  HealthBodySchema,
  HostStatusSchema,
  InfoSchema,
  JoinResponseSchema,
  SaveListSchema,
  type BattleTicket,
  type FactionList,
  type GalaxyList,
  type Info,
  type JoinRequest,
  type JoinResponse,
  type SaveList,
  type SavesRequest,
  type SeatProof,
} from "./wire/http.js";
import { BrowserHttpFetch, fetchWithin, type HttpFetchPort } from "./HttpFetchPort.js";
import { versionQuery } from "./version.js";

/** Why a request failed: an HTTP error body, no connection, or a body that did not parse. */
export type GcRequestError = {
  kind: "http" | "network" | "invalid";
  /** HTTP status; 0 when the request never got a response. */
  status: number;
  error: { code: string; message: string };
};

/** A request outcome: the parsed body, or why it failed. */
export type GcResult<T> = Result<T, GcRequestError>;

/** A schema that accepts an empty body (204 routes). */
const NoContentSchema = z.unknown().transform(() => undefined);

/** Typed HTTP access to one server origin. */
export class ConquestApi {
  private static readonly cache = new Map<string, ConquestApi>();

  private constructor(
    readonly origin: string,
    private readonly http: HttpFetchPort,
  ) {}

  /** Returns a cached API client for the given origin. */
  static forOrigin(origin: string, http: HttpFetchPort = BrowserHttpFetch.instance): ConquestApi {
    const key = origin.replace(/\/+$/, "");
    const cached = ConquestApi.cache.get(key);
    if (cached && cached.http === http) return cached;
    const api = new ConquestApi(key, http);
    ConquestApi.cache.set(key, api);
    return api;
  }

  /** The `/v1` root that every route and the host auth client hang off. */
  get root(): string {
    return `${this.origin}/v1`;
  }

  /** `GET /v1/health`: true when the server answers; false on any failure. */
  async health(): Promise<boolean> {
    const result = await this.request("/health", HealthBodySchema);
    return result.isOk;
  }

  /** `GET /v1/campaigns`: every campaign this server runs. */
  campaigns(): Promise<GcResult<{ campaigns: Info[] }>> {
    return this.request("/campaigns", CampaignListSchema);
  }

  /** `GET /v1/campaigns/:id/info`: public facts about one campaign. */
  info(matchID: string): Promise<GcResult<Info>> {
    return this.request(`${this.campaign(matchID)}/info`, InfoSchema);
  }

  /** `POST /v1/campaigns/:id/join`: issues a seat and seats it in the lobby. */
  join(matchID: string, body: JoinRequest): Promise<GcResult<JoinResponse>> {
    return this.request(`${this.campaign(matchID)}/join?${versionQuery()}`, JoinResponseSchema, body);
  }

  /** `POST /v1/campaigns/:id/battle/ticket`: the running battle's Kyber server id and password. */
  battleTicket(matchID: string, seat: SeatProof): Promise<GcResult<BattleTicket>> {
    return this.request(`${this.campaign(matchID)}/battle/ticket`, BattleTicketSchema, seat);
  }

  /** `POST /v1/campaigns/:id/host/leave`: the local host ends the campaign and the server exits. */
  hostLeave(matchID: string, seat: SeatProof): Promise<GcResult<undefined>> {
    return this.request(`${this.campaign(matchID)}/host/leave`, NoContentSchema, seat);
  }

  /** `POST /v1/campaigns/:id/saves`: the host lists or changes the campaign's saves. */
  saves(matchID: string, request: SavesRequest): Promise<GcResult<SaveList>> {
    return this.request(`${this.campaign(matchID)}/saves`, SaveListSchema, request);
  }

  /** `GET /v1/content/galaxies`. */
  listGalaxies(): Promise<GcResult<GalaxyList>> {
    return this.request("/content/galaxies", GalaxyListSchema);
  }

  /** `GET /v1/content/galaxies/:id`. */
  getGalaxy(id: string): Promise<GcResult<Galaxy>> {
    return this.request(`/content/galaxies/${encodeURIComponent(id)}`, GalaxySchema);
  }

  /** `GET /v1/content/factions`. */
  listFactions(): Promise<GcResult<FactionList>> {
    return this.request("/content/factions", FactionListSchema);
  }

  /** `GET /v1/content/factions/:id`: the faction file and its default shop, as JSON. */
  getFaction(id: string): Promise<GcResult<z.infer<typeof FactionDetailSchema>>> {
    return this.request(`/content/factions/${encodeURIComponent(id)}`, FactionDetailSchema);
  }

  /** `GET /v1/auth/host/status`: whether a host password is registered. */
  hostAuthStatus(): Promise<GcResult<{ registered: boolean }>> {
    return this.request("/auth/host/status", HostStatusSchema);
  }

  /** Path of one campaign's routes. */
  private campaign(matchID: string): string {
    return `/campaigns/${encodeURIComponent(matchID)}`;
  }

  /** GETs, or POSTs `body` as JSON, then validates the reply. */
  private async request<T>(path: string, schema: z.ZodType<T>, body?: unknown): Promise<GcResult<T>> {
    const init: RequestInit | undefined =
      body === undefined
        ? undefined
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
    let res: Response;
    try {
      res = await fetchWithin(this.http, `${this.root}${path}`, init);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not reach the campaign server.";
      return Result.err({ kind: "network", status: 0, error: { code: "network", message } });
    }
    return this.parse(res, schema);
  }

  /** Maps an error body, or validates a success body against `schema`. */
  private async parse<T>(res: Response, schema: z.ZodType<T>): Promise<GcResult<T>> {
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const body = ErrorBodySchema.safeParse(json);
      const error = body.success ? body.data.error : { code: "request_failed", message: res.statusText };
      return Result.err({ kind: "http", status: res.status, error });
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const error = { code: "invalid_response", message: parsed.error.message };
      return Result.err({ kind: "invalid", status: res.status, error });
    }
    return Result.ok(parsed.data);
  }
}
