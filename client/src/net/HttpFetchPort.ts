// Swappable fetch implementation for HTTP API tests.

/** Browser or test double for HTTP calls to the master server. */
export abstract class HttpFetchPort {
  /** Performs an HTTP request (same contract as global fetch). */
  abstract fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/** Uses the environment global fetch. */
export class BrowserHttpFetch extends HttpFetchPort {
  private static _instance: BrowserHttpFetch | undefined;

  private constructor() {
    super();
  }

  /** Shared browser fetch port. */
  static get instance(): BrowserHttpFetch {
    BrowserHttpFetch._instance ??= new BrowserHttpFetch();
    return BrowserHttpFetch._instance;
  }

  /** Issues a request via globalThis.fetch. */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    return globalThis.fetch(input, init);
  }
}

/** Longest an HTTP call to a campaign server may take before it fails, so a stuck proxy never hangs a flow. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** Runs one request through `port` and aborts it when it has not answered within `ms`. */
export function fetchWithin(port: HttpFetchPort, input: RequestInfo | URL, init?: RequestInit, ms = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return port.fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}