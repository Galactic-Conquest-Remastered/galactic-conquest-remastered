// Test-only host claim that runs OPAQUE in Node with @serenity-kit/opaque, for e2e suites without the desktop shell.
import { client as opaqueClient, ready } from "@serenity-kit/opaque";
import { Result } from "true-myth/result";
import { HostClaimPort, type HostSeat } from "../HostClaimPort.js";
import { BrowserHttpFetch, fetchWithin } from "../HttpFetchPort.js";

/** OPAQUE server identifier both sides bind the session to. */
const SERVER_IDENTIFIER = "battlefront-conquest";
/** The one host account name. */
const HOST_USER = "host";
/** Header carrying the bootstrap token on registration. */
const BOOTSTRAP_HEADER = "x-gc-bootstrap-token";
const identifiers = { server: SERVER_IDENTIFIER };

/** The same protocol as the shell's `host_auth.rs`, in JavaScript. */
export class OpaqueJsHostClaim extends HostClaimPort {
  /** Generates a password, registers it, and logs the seat in as host. */
  async claimLocal(origin: string, bootstrapToken: string, seat: HostSeat): Promise<Result<void, string>> {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const password = Buffer.from(bytes).toString("base64url");
    return this.claimRemote(origin, password, bootstrapToken, seat);
  }

  /** Registers `password` when a bootstrap token is given, then logs the seat in as host. */
  async claimRemote(
    origin: string,
    password: string,
    bootstrapToken: string | undefined,
    seat: HostSeat,
  ): Promise<Result<void, string>> {
    await ready;
    const root = `${origin.replace(/\/+$/, "")}/v1/auth/host`;
    if (bootstrapToken) {
      const registered = await register(root, password, bootstrapToken);
      if (registered.isErr) return registered;
    }
    return login(root, password, seat);
  }
}

/** OPAQUE registration behind the bootstrap token. */
async function register(root: string, password: string, bootstrapToken: string): Promise<Result<void, string>> {
  const headers = { [BOOTSTRAP_HEADER]: bootstrapToken };
  const { clientRegistrationState, registrationRequest } = opaqueClient.startRegistration({ password });
  const start = await post<{ registrationResponse?: string }>(`${root}/register/start`, { userIdentifier: HOST_USER, registrationRequest }, headers);
  if (start.isErr) return Result.err(start.error);
  if (!start.value.registrationResponse) return Result.err("invalid_response");
  const { registrationRecord } = opaqueClient.finishRegistration({
    clientRegistrationState,
    registrationResponse: start.value.registrationResponse,
    password,
    identifiers,
  });
  const finish = await post(`${root}/register/finish`, { registrationRecord }, headers);
  return finish.isErr ? Result.err(finish.error) : Result.ok(undefined);
}

/** OPAQUE login that binds `seat` as the host. */
async function login(root: string, password: string, seat: HostSeat): Promise<Result<void, string>> {
  const { clientLoginState, startLoginRequest } = opaqueClient.startLogin({ password });
  const start = await post<{ loginId?: string; loginResponse?: string }>(`${root}/login/start`, { userIdentifier: HOST_USER, startLoginRequest });
  if (start.isErr) return Result.err(start.error);
  const { loginId, loginResponse } = start.value;
  if (!loginId || !loginResponse) return Result.err("invalid_response");
  const proven = opaqueClient.finishLogin({ clientLoginState, loginResponse, password, identifiers });
  if (!proven) return Result.err("invalid_login");
  const finish = await post<{ session?: { sessionKey?: string } }>(`${root}/login/finish`, {
    loginId,
    finishLoginRequest: proven.finishLoginRequest,
    ...seat,
  });
  if (finish.isErr) return Result.err(finish.error);
  return finish.value.session?.sessionKey ? Result.ok(undefined) : Result.err("invalid_response");
}

/** POSTs JSON; a failure becomes the server's error code. */
async function post<T = unknown>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Result<T, string>> {
  const res = await fetchWithin(BrowserHttpFetch.instance, url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string | { code?: string } } & T;
  if (!res.ok) {
    const error = typeof data.error === "string" ? data.error : (data.error?.code ?? "request_failed");
    return Result.err(error);
  }
  return Result.ok(data);
}
