/**
 * A fake Dependency-Track 5.2 API server behind an injectable `fetch`. It serves the fixtures in ./fixtures (see their
 * README for where the shapes come from) with the server's own filtering, pagination and error behaviour where the
 * module relies on it, and records every request. Tests mutate `state`, or set `override` to answer a request
 * themselves (a status, a redirect, a body), or `hang` to never answer until the request is aborted.
 */
import { readFileSync } from "node:fs";

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as T;

export const API_KEY = "odt_test-key-0123456789abcdef";
export const BASE = "https://dtrack.example";

export type Json = Record<string, any>;

export interface FakeRequest {
  method: string;
  /** Path below the origin, e.g. `/api/v1/finding`. */
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body?: Json;
  redirect?: RequestRedirect;
}

export interface FakeState {
  version: Json;
  vulnerabilities: Json[];
  findings: Json[];
  projects: Json[];
  components: Json[];
  /** null before Dependency-Track's first metrics run: answered with an empty 204, as Response.ok(null) is. */
  portfolioMetrics: Json | null;
  /** A project without an entry gets zeroed metrics, as 5.2.3 answers for a project whose metrics weren't computed. */
  projectMetrics: Record<string, Json>;
  /** Analyses keyed by `<componentUuid>:<vulnerabilityUuid>`. */
  analyses: Map<string, Json>;
}

export interface FakeDtrack {
  fetch: typeof fetch;
  requests: FakeRequest[];
  state: FakeState;
  /** Answer a request before the fake does; return undefined to let the fake answer. */
  override?: (req: FakeRequest) => Response | undefined | Promise<Response | undefined>;
  /** Never answer (until the request's signal aborts). */
  hang: boolean;
  /** The requests to a path prefix, e.g. `/api/v1/finding`. */
  to(prefix: string, method?: string): FakeRequest[];
}

export function freshState(): FakeState {
  const findings = fixture<Json[]>("findings.json");
  const analyses = new Map<string, Json>();
  for (const f of findings) {
    if (f.analysis.state || f.analysis.isSuppressed) {
      analyses.set(`${f.component.uuid}:${f.vulnerability.uuid}`, {
        analysisState: f.analysis.state ?? "NOT_SET",
        analysisJustification: "NOT_SET",
        analysisResponse: "NOT_SET",
        ...(f.analysis.detail ? { analysisDetails: f.analysis.detail } : {}),
        analysisComments: [],
        isSuppressed: !!f.analysis.isSuppressed,
      });
    }
  }
  const projects = fixture<Json[]>("projects.json");
  const projectMetrics: Record<string, Json> = {};
  for (const p of projects) projectMetrics[p.uuid] = fixture<Json>("project-metrics.json");
  return {
    version: fixture("version.json"),
    vulnerabilities: fixture("vulnerabilities.json"),
    findings,
    projects,
    components: fixture("components-v2.json"),
    portfolioMetrics: fixture("portfolio-metrics.json"),
    projectMetrics,
    analyses,
  };
}

const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, init);
/** Dependency-Track's Severity enum, in order. */
const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO", "UNASSIGNED"];
const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain" } });

function page<T>(rows: T[], q: URLSearchParams): Response {
  const size = Number(q.get("pageSize") ?? 100);
  const number = Number(q.get("pageNumber") ?? 1);
  const slice = rows.slice((number - 1) * size, number * size);
  return json(slice, { headers: { "X-Total-Count": String(rows.length), "X-Total-Count-Type": "EXACT" } });
}

/** A finding row with the analysis as currently stored. */
function withAnalysis(state: FakeState, f: Json): Json {
  const a = state.analyses.get(`${f.component.uuid}:${f.vulnerability.uuid}`);
  if (!a) return { ...f, analysis: { isSuppressed: false } };
  const analysis: Json = { isSuppressed: !!a.isSuppressed };
  if (a.analysisState && a.analysisState !== "NOT_SET") analysis.state = a.analysisState;
  if (a.analysisDetails) analysis.detail = a.analysisDetails;
  return { ...f, analysis };
}

function concise(p: Json): Json {
  // ConciseProject is NON_EMPTY: false booleans and empty lists are left out.
  const out: Json = { uuid: p.uuid, name: p.name, active: p.active };
  if (p.version) out.version = p.version;
  if (p.classifier) out.classifier = p.classifier;
  if (p.isLatest) out.isLatest = true;
  if (p.tags?.length) out.tags = p.tags;
  if (p.lastBomImport) out.lastBomImport = p.lastBomImport;
  return out;
}

function route(state: FakeState, req: FakeRequest): Response {
  const { method, path, query: q } = req;
  if (method === "GET" && path === "/api/version") return json(state.version);
  if (req.headers.get("x-api-key") !== API_KEY) return text("Unauthorized", 401);

  let m: RegExpMatchArray | null;
  if (method === "GET" && (m = path.match(/^\/api\/v1\/vulnerability\/source\/([^/]+)\/vuln\/([^/]+)$/))) {
    const [source, vulnId] = [decodeURIComponent(m[1]!), decodeURIComponent(m[2]!)];
    const v = state.vulnerabilities.find((x) => x.source === source && x.vulnId === vulnId);
    return v ? json(v) : text("The vulnerability could not be found.", 404);
  }
  if (method === "GET" && path === "/api/v1/finding") {
    const inactive = new Set(state.projects.filter((p) => !p.active).map((p) => p.uuid));
    let rows = state.findings.map((f) => withAnalysis(state, f)).filter((f) => !inactive.has(f.component.project) || q.get("showInactive") === "true");
    if (q.get("showSuppressed") !== "true") rows = rows.filter((f) => !f.analysis.isSuppressed);
    const field = q.get("textSearchField"), input = q.get("textSearchInput");
    if (field === "VULNERABILITY_ID" && input) rows = rows.filter((f) => String(f.vulnerability.vulnId).includes(input)); // SQL LIKE '%input%'
    return page(rows, q);
  }
  if (method === "GET" && (m = path.match(/^\/api\/v1\/finding\/project\/([^/]+)$/))) {
    const uuid = m[1]!;
    if (!state.projects.some((p) => p.uuid === uuid)) return text("The project could not be found.", 404);
    let rows = state.findings.filter((f) => f.component.project === uuid).map((f) => withAnalysis(state, f));
    if (q.get("suppressed") !== "true") rows = rows.filter((f) => !f.analysis.isSuppressed);
    const sort = q.get("sortName");
    if (sort && sort !== "vulnerability.severity") {
      return json({ type: "/problems/invalid-sort-field", status: 400, title: "Invalid sort field", detail: `Sorting by field '${sort}' is not supported` }, { status: 400 });
    }
    if (sort) {
      // 5.2.1 sorts by severity, CRITICAL first when descending, and keeps paging stable.
      const desc = q.get("sortOrder") === "desc";
      rows = [...rows].sort((a, b) => (SEVERITIES.indexOf(a.vulnerability.severity) - SEVERITIES.indexOf(b.vulnerability.severity)) * (desc ? 1 : -1));
    }
    return page(rows, q);
  }
  if (method === "GET" && path === "/api/v1/project/lookup") {
    const p = state.projects.find((x) => x.name === q.get("name") && (x.version ?? null) === (q.get("version") ?? null));
    return p ? json(p) : text("The project could not be found.", 404);
  }
  if (method === "GET" && path === "/api/v1/project/concise") {
    let rows = state.projects;
    if (q.has("name")) rows = rows.filter((p) => p.name === q.get("name"));
    if (q.has("active")) rows = rows.filter((p) => String(p.active) === q.get("active"));
    return page(rows.map(concise), q);
  }
  if (method === "GET" && path === "/api/v1/project") {
    const search = (q.get("searchText") ?? "").toLowerCase();
    let rows = state.projects.filter((p) => p.name.toLowerCase().includes(search));
    if (q.get("excludeInactive") === "true") rows = rows.filter((p) => p.active);
    return page(rows.map((p) => ({ uuid: p.uuid, name: p.name, ...(p.version ? { version: p.version } : {}), active: p.active, isLatest: !!p.isLatest })), q);
  }
  if (method === "GET" && (m = path.match(/^\/api\/v1\/project\/([^/]+)$/))) {
    const p = state.projects.find((x) => x.uuid === m![1]);
    return p ? json(p) : text("The project could not be found.", 404);
  }
  if (method === "GET" && path === "/api/v1/metrics/portfolio/current") {
    return state.portfolioMetrics ? json(state.portfolioMetrics) : new Response(null, { status: 204 });
  }
  if (method === "GET" && (m = path.match(/^\/api\/v1\/metrics\/project\/([^/]+)\/current$/))) {
    if (!state.projects.some((p) => p.uuid === m![1])) return text("Project could not be found", 404);
    const now = Date.now();
    return json(state.projectMetrics[m[1]!] ?? { critical: 0, high: 0, medium: 0, low: 0, unassigned: 0, firstOccurrence: now, lastOccurrence: now });
  }
  if (method === "GET" && path === "/api/v2/components") {
    const active = new Set(state.projects.filter((p) => p.active).map((p) => p.uuid));
    let rows = state.components;
    const name = q.get("name_contains")?.toLowerCase(), purl = q.get("purl_prefix"), version = q.get("version_contains")?.toLowerCase();
    if (name) rows = rows.filter((c) => c.name.toLowerCase().includes(name));
    if (purl) rows = rows.filter((c) => String(c.purl ?? "").startsWith(purl));
    if (version) rows = rows.filter((c) => String(c.version ?? "").toLowerCase().includes(version));
    if (q.get("project_state") === "ACTIVE") rows = rows.filter((c) => active.has(c.project.uuid));
    const limit = Number(q.get("limit") ?? 100);
    return json({ items: rows.slice(0, limit), total: { count: rows.length, type: "EXACT" }, ...(rows.length > limit ? { next_page_token: "next" } : {}) });
  }
  if (method === "GET" && path === "/api/v1/analysis") {
    const a = state.analyses.get(`${q.get("component")}:${q.get("vulnerability")}`);
    return a ? json(a) : text("No analysis exists.", 404);
  }
  if (method === "PUT" && path === "/api/v1/analysis") {
    const b = req.body ?? {};
    const key = `${b.component}:${b.vulnerability}`;
    const before = state.analyses.get(key);
    const after: Json = {
      analysisState: b.analysisState ?? before?.analysisState ?? "NOT_SET",
      analysisJustification: b.analysisJustification ?? before?.analysisJustification ?? "NOT_SET",
      analysisResponse: b.analysisResponse ?? before?.analysisResponse ?? "NOT_SET",
      ...(b.analysisDetails ?? before?.analysisDetails ? { analysisDetails: b.analysisDetails ?? before?.analysisDetails } : {}),
      analysisComments: [...(before?.analysisComments ?? []), ...(b.comment ? [{ timestamp: Date.now(), comment: b.comment, commenter: "svc:friday" }] : [])],
      isSuppressed: b.isSuppressed ?? before?.isSuppressed ?? false,
    };
    state.analyses.set(key, after);
    return json(after);
  }
  return text("Not Found", 404);
}

export function fakeDtrack(): FakeDtrack {
  const fake: FakeDtrack = {
    requests: [],
    state: freshState(),
    hang: false,
    to: (prefix, method) => fake.requests.filter((r) => r.path.startsWith(prefix) && (!method || r.method === method)),
    fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const headers = new Headers(init.headers);
      const req: FakeRequest = {
        method: init.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        headers,
        ...(init.body ? { body: JSON.parse(String(init.body)) as Json } : {}),
        ...(init.redirect ? { redirect: init.redirect } : {}),
      };
      fake.requests.push(req);
      if (url.origin !== BASE) throw new TypeError(`fetch failed: getaddrinfo ENOTFOUND ${url.hostname}`);
      if (fake.hang) {
        return new Promise<Response>((_, reject) => {
          const signal = init.signal;
          if (signal?.aborted) reject(signal.reason);
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      }
      const answered = await fake.override?.(req);
      return answered ?? route(fake.state, req);
    }) as typeof fetch,
  };
  return fake;
}
