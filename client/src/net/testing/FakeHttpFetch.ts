// Fetch double for HTTP client tests: records requests and answers from a handler.
import { HttpFetchPort } from "../HttpFetchPort.js";

/** Records every request and returns the handler's response (or throws like a dead network). */
export class FakeHttpFetch extends HttpFetchPort {
  readonly calls: { url: string; init?: RequestInit }[] = [];

  constructor(private readonly handler: (url: string, init?: RequestInit) => Response) {
    super();
  }

  /** Answers one request. */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = String(input);
    this.calls.push({ url, init });
    try {
      return Promise.resolve(this.handler(url, init));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  /** A JSON response. */
  static json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }
}
