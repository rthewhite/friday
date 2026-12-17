/**
 * A small Dependency-Track 5 REST client over an injectable fetch.
 *
 * - The URL and key are read on every call, so values saved in the portal apply without a reload.
 * - The key travels only in the X-Api-Key header. Redirects are never followed (the key would go along), and any text
 *   the client quotes in an error is redacted in case something echoes it.
 * - Before the first request to a URL the server's version is read from the unauthenticated /api/version; a server
 *   older than 5 is refused, an unreadable answer lets the call go ahead and is asked again next time.
 */
import type { ModuleLogger } from "@friday/sdk";
import { badUrl, credential, DtrackError, notFound, permission, redirect, unavailable, version, type Permission } from "./errors.js";

export const TIMEOUT_MS = 15_000;
export const PAGE_SIZE = 100;

export interface Connection {
  url: string;
  key: string;
}

export interface ClientOptions {
  /** The configured URL and key, read on every call. */
  connection: () => Connection;
  fetch?: typeof fetch;
  timeoutMs?: number;
  log?: ModuleLogger;
}

export type Query = Record<string, string | number | boolean | undefined>;

export interface Paged<T> {
  rows: T[];
  /** The server's total, when it sent one. */
  total?: number;
  /** True when the cap stopped the read before the end. */
  incomplete: boolean;
}

export interface DtrackClient {
  /** GET below /api (e.g. `/v1/finding`). A 404 throws `not_found` with `notFoundMessage`, else a generic one. */
  get<T>(path: string, query: Query, need: Permission, notFoundMessage?: string): Promise<T>;
  /** GET below /api; a 404, a 204 or an empty body is `undefined`. */
  find<T>(path: string, query: Query, need: Permission): Promise<T | undefined>;
  /** A paginated v1 GET (pageNumber/pageSize, X-Total-Count), read until the end or `cap` rows; pages of min(100, cap). */
  pages<T>(path: string, query: Query, need: Permission, cap: number): Promise<Paged<T>>;
  /** PUT a JSON body below /api. */
  put<T>(path: string, body: unknown, need: Permission): Promise<T>;
}

/**
 * The API base for a configured URL: origin plus path, with trailing slashes and a trailing /api dropped. Anything
 * but an absolute http(s) URL without credentials, query or fragment is refused.
 */
export function apiBase(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw badUrl();
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) throw badUrl();
  let path = url.pathname.replace(/\/+$/, "");
  if (/\/api$/i.test(path)) path = path.slice(0, -4);
  return `${url.origin}${path.replace(/\/+$/, "")}`;
}

function majorOf(v: unknown): number | undefined {
  const m = typeof v === "string" ? /^(\d+)\./.exec(v.trim()) : null;
  return m ? Number(m[1]) : undefined;
}

function describe(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as { cause?: unknown }).cause;
    return cause instanceof Error ? `${e.message}: ${cause.message}` : e.message;
  }
  return String(e);
}

export function createDtrackClient(opts: ClientOptions): DtrackClient {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const log = opts.log ?? console;
  const versionOk = new Set<string>();
  const versionBad = new Map<string, string>();

  function connection(): { base: string; key: string } {
    const c = opts.connection();
    return { base: apiBase(c.url), key: c.key };
  }

  const redactor = (key: string) => (s: string) => (key ? s.split(key).join("***") : s);

  async function checkVersion(base: string): Promise<void> {
    if (versionOk.has(base)) return;
    const bad = versionBad.get(base);
    if (bad) throw version(bad);
    let found: unknown;
    try {
      const res = await doFetch(`${base}/api/version`, { headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) found = ((await res.json()) as { version?: unknown }).version;
    } catch {
      // unreadable: go ahead, ask again next time
    }
    const major = majorOf(found);
    if (major === undefined) return;
    if (major < 5) {
      versionBad.set(base, String(found).trim());
      throw version(String(found).trim());
    }
    versionOk.add(base);
  }

  function urlFor(base: string, path: string, query: Query): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
    const qs = params.toString();
    return `${base}/api${path}${qs ? `?${qs}` : ""}`;
  }

  /** One request; non-OK statuses other than 404 become errors. A 404 is returned for the caller to decide. */
  async function send(method: string, path: string, query: Query, need: Permission, body?: unknown): Promise<Response> {
    const { base, key } = connection();
    await checkVersion(base);
    const redact = redactor(key);
    const headers: Record<string, string> = { "x-api-key": key, accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await doFetch(urlFor(base, path, query), {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      const detail = timedOut ? `no answer within ${Math.round(timeoutMs / 1000)} seconds` : `network error: ${redact(describe(e))}`;
      log.error("Dependency-Track request could not be sent", { method, path, detail });
      throw unavailable(detail);
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      log.error("Dependency-Track answered with a redirect", { method, path, status: res.status });
      throw redirect(res.status);
    }
    if (res.ok || res.status === 404) return res;
    log.error("Dependency-Track request failed", { method, path, status: res.status });
    if (res.status === 401) throw credential(401);
    if (res.status === 403) throw permission(need);
    throw unavailable(`HTTP ${res.status}`, res.status);
  }

  async function read<T>(res: Response, method: string, path: string): Promise<T> {
    try {
      return (await res.json()) as T;
    } catch {
      log.error("Dependency-Track response could not be read", { method, path, status: res.status });
      throw unavailable(`unreadable response, HTTP ${res.status}`, res.status);
    }
  }

  const client: DtrackClient = {
    async get<T>(path: string, query: Query, need: Permission, notFoundMessage?: string): Promise<T> {
      const res = await send("GET", path, query, need);
      if (res.status === 404) throw notFound(notFoundMessage ?? "Dependency-Track couldn't find that.");
      return read<T>(res, "GET", path);
    },
    async find<T>(path: string, query: Query, need: Permission): Promise<T | undefined> {
      const res = await send("GET", path, query, need);
      if (res.status === 404 || res.status === 204) return undefined;
      const text = await res.text().catch(() => "");
      if (!text.trim()) return undefined;
      try {
        return JSON.parse(text) as T;
      } catch {
        log.error("Dependency-Track response could not be read", { method: "GET", path, status: res.status });
        throw unavailable(`unreadable response, HTTP ${res.status}`, res.status);
      }
    },
    async pages<T>(path: string, query: Query, need: Permission, cap: number): Promise<Paged<T>> {
      const rows: T[] = [];
      const pageSize = Math.max(1, Math.min(PAGE_SIZE, cap));
      let total: number | undefined;
      for (let pageNumber = 1; ; pageNumber++) {
        const res = await send("GET", path, { ...query, pageNumber, pageSize }, need);
        if (res.status === 404) throw notFound("Dependency-Track couldn't find that.");
        const header = Number(res.headers.get("x-total-count"));
        if (res.headers.has("x-total-count") && Number.isFinite(header)) total = header;
        const body = await read<unknown>(res, "GET", path);
        if (!Array.isArray(body)) throw unavailable(`unexpected response, HTTP ${res.status}`, res.status);
        rows.push(...(body as T[]));
        const done = body.length < pageSize || (total !== undefined && rows.length >= total);
        if (done) return { rows: rows.slice(0, cap), ...(total !== undefined ? { total } : {}), incomplete: rows.length > cap };
        if (rows.length >= cap) return { rows: rows.slice(0, cap), ...(total !== undefined ? { total } : {}), incomplete: true };
      }
    },
    async put<T>(path: string, body: unknown, need: Permission): Promise<T> {
      const res = await send("PUT", path, {}, need, body);
      if (res.status === 404) throw notFound("Dependency-Track couldn't find that.");
      return read<T>(res, "PUT", path);
    },
  };
  return client;
}

export { DtrackError };
