/**
 * A small SemaphoreUI REST client over an injectable fetch (design D2). It is built per call from the module's config,
 * so a token or URL saved in the portal is used by the next call without a reload. The token goes only into the
 * Authorization header of requests to the configured server: redirects are never followed, and error messages are
 * built from the status and Semaphore's own text, with the token scrubbed from that text all the same.
 */
import type { ModuleConfig } from "@friday/sdk";

export const TIMEOUT_MS = 15_000;
const MAX_SEMAPHORE_MESSAGE = 300;
const WHERE = "under Settings > Configuration";

/** A failed Semaphore request or a configuration problem, with a message the user can act on. */
export class SemaphoreError extends Error {
  override readonly name = "SemaphoreError";
  constructor(readonly status: number | undefined, message: string) {
    super(message);
  }
}

/** Per request: what to say for a 403 or a 404. */
export interface RequestContext {
  /** The project's name, for a 403. */
  project?: string;
  /** What the request does, for a 403 ("start tasks"); "do that" when not given. */
  action?: string;
  /** The message for a 404; defaults to a generic not found. */
  notFound?: string;
}

export interface SemaphoreClient {
  get<T>(path: string, rc?: RequestContext): Promise<T>;
  post<T>(path: string, body: unknown, rc?: RequestContext): Promise<T>;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * The API base for `SEMAPHORE_URL`: `<origin><path>/api`, with a trailing `/` or `/api` on the value ignored. Anything
 * but an absolute http(s) URL fails with a message naming the key.
 */
export function apiBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new SemaphoreError(undefined, `SEMAPHORE_URL is not a valid URL. Set it to the address of the SemaphoreUI web interface ${WHERE}.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SemaphoreError(undefined, `SEMAPHORE_URL must start with http:// or https://. Fix it ${WHERE}.`);
  }
  if (url.username || url.password) {
    throw new SemaphoreError(undefined, `SEMAPHORE_URL must not contain a user name or password; Friday uses SEMAPHORE_API_TOKEN. Fix it ${WHERE}.`);
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  return `${url.origin}${path}/api`;
}

/** Semaphore's error body is `{ "error": "..." }`; otherwise its text. The token scrubbed out, then cut to 300 characters. */
async function semaphoreMessage(res: Response, token: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return undefined;
  }
  let message = text.trim();
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof body.error === "string") message = body.error;
    else if (typeof body.message === "string") message = body.message;
  } catch {
    // not JSON: keep the text
  }
  if (!message) return undefined;
  if (token.length >= 4) message = message.split(token).join("[redacted]");
  return message.length > MAX_SEMAPHORE_MESSAGE ? `${message.slice(0, MAX_SEMAPHORE_MESSAGE - 1)}…` : message;
}

export function errorFor(status: number, message: string | undefined, rc: RequestContext = {}): SemaphoreError {
  if (status >= 300 && status < 400) {
    return new SemaphoreError(status, `SemaphoreUI answered with a redirect (HTTP ${status}), which Friday doesn't follow. Check SEMAPHORE_URL ${WHERE}.`);
  }
  if (status === 400) return new SemaphoreError(status, `SemaphoreUI refused the request${message ? `: ${message}` : "."}`);
  if (status === 401) return new SemaphoreError(status, `SemaphoreUI rejected the API token. Update SEMAPHORE_API_TOKEN ${WHERE}.`);
  if (status === 403) {
    return new SemaphoreError(status, `The SemaphoreUI user behind the API token isn't allowed to ${rc.action ?? "do that"}${rc.project ? ` in project ${rc.project}` : ""}.`);
  }
  if (status === 404) return new SemaphoreError(status, rc.notFound ?? "SemaphoreUI couldn't find that project, template or task.");
  return new SemaphoreError(status, `SemaphoreUI is unavailable (HTTP ${status}). Try again later.`);
}

export function createClient(url: string, token: string, opts: ClientOptions = {}): SemaphoreClient {
  const base = apiBase(url);
  const fetchImpl = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;

  async function request<T>(method: "GET" | "POST", path: string, body: unknown, rc: RequestContext = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      if (timedOut) throw new SemaphoreError(undefined, `SemaphoreUI did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again later.`);
      const code = (e as { cause?: { code?: unknown } })?.cause?.code;
      throw new SemaphoreError(undefined, `SemaphoreUI is unavailable (network error${typeof code === "string" ? `: ${code}` : ""}). Check SEMAPHORE_URL ${WHERE}, or try again later.`);
    }
    if (res.type === "opaqueredirect") throw errorFor(302, undefined, rc);
    if (!res.ok) throw errorFor(res.status, await semaphoreMessage(res, token), rc);
    const text = await res.text();
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new SemaphoreError(res.status, `SemaphoreUI sent an answer Friday can't read. Check that SEMAPHORE_URL points at SemaphoreUI ${WHERE}.`);
    }
  }

  return {
    get: (path, rc) => request("GET", path, undefined, rc),
    post: (path, body, rc) => request("POST", path, body, rc),
  };
}

/** The client for the module's current configuration, read on every call. */
export function clientFromConfig(config: Pick<ModuleConfig, "require">, opts: ClientOptions = {}): SemaphoreClient {
  return createClient(config.require("SEMAPHORE_URL"), config.require("SEMAPHORE_API_TOKEN"), opts);
}
