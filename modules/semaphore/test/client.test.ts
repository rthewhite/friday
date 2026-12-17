import { test } from "node:test";
import assert from "node:assert/strict";
import { apiBase, createClient, SemaphoreError } from "../src/client.js";
import { fakeSemaphore, TOKEN, URL_BASE } from "./fake-semaphore.js";

test("the API base ignores a trailing / or /api and keeps a path prefix", () => {
  assert.equal(apiBase("https://semaphore.home"), "https://semaphore.home/api");
  assert.equal(apiBase("https://semaphore.home/"), "https://semaphore.home/api");
  assert.equal(apiBase("https://semaphore.home/api/"), "https://semaphore.home/api");
  assert.equal(apiBase("https://semaphore.home/api"), "https://semaphore.home/api");
  assert.equal(apiBase(" http://lab.local:3000/semaphore/ "), "http://lab.local:3000/semaphore/api");
});

test("a URL that isn't absolute http(s) fails naming SEMAPHORE_URL, before any request", async () => {
  for (const bad of ["ftp://semaphore.home", "semaphore.home", "", "https://user:pw@semaphore.home"]) {
    const s = fakeSemaphore();
    assert.throws(() => createClient(bad, TOKEN, { fetch: s.fetch }), (e: unknown) => e instanceof SemaphoreError && /SEMAPHORE_URL/.test(e.message));
    assert.equal(s.requests.length, 0);
  }
});

test("requests go to <base>/api with the bearer token", async () => {
  const s = fakeSemaphore({ projects: [{ id: 1, name: "Homelab" }] });
  const c = createClient(`${URL_BASE}/api/`, TOKEN, { fetch: s.fetch });
  assert.deepEqual(await c.get("/projects"), [{ id: 1, name: "Homelab" }]);
  assert.equal(s.requests[0]!.path, "/api/projects");
  assert.equal(s.requests[0]!.authorization, `Bearer ${TOKEN}`);
});

test("redirects are not followed", async () => {
  let init: RequestInit | undefined;
  const c = createClient(URL_BASE, TOKEN, { fetch: async (_u, i) => ((init = i), new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } })) });
  await assert.rejects(c.get("/projects"), /redirect \(HTTP 302\).*SEMAPHORE_URL/);
  assert.equal(init?.redirect, "manual");
});

async function failWith(status: number, body?: unknown, rc?: { project?: string; notFound?: string }): Promise<SemaphoreError> {
  const s = fakeSemaphore();
  s.override.set("GET /api/projects", { status, body });
  const c = createClient(URL_BASE, TOKEN, { fetch: s.fetch });
  try {
    await c.get("/projects", rc);
  } catch (e) {
    assert.ok(e instanceof SemaphoreError);
    assert.ok(!e.message.includes(TOKEN), `token leaked in: ${e.message}`);
    return e;
  }
  throw new Error("expected a failure");
}

test("each status gets a message naming its cause", async () => {
  assert.match((await failWith(401)).message, /rejected the API token\. Update SEMAPHORE_API_TOKEN under Settings > Configuration/);
  assert.match((await failWith(403, undefined, { project: "Homelab" })).message, /isn't allowed to do that in project Homelab\./);
  assert.match((await failWith(403)).message, /isn't allowed to do that\.$/);
  assert.match((await failWith(404, undefined, { notFound: "Task 7 wasn't found." })).message, /^Task 7 wasn't found\.$/);
  assert.match((await failWith(404)).message, /couldn't find/);
  assert.match((await failWith(400, { error: "Template is not a build template" })).message, /refused the request: Template is not a build template$/);
  assert.match((await failWith(400, "plain text reason")).message, /: plain text reason$/);
  assert.match((await failWith(500)).message, /unavailable \(HTTP 500\)/);
  assert.match((await failWith(503, "<html>")).message, /unavailable \(HTTP 503\)/);
});

test("Semaphore's own message is cut to 300 characters and never carries the token", async () => {
  const e = await failWith(400, { error: `${"x".repeat(50)} ${TOKEN} ${"y".repeat(400)}` });
  const reason = e.message.slice("SemaphoreUI refused the request: ".length);
  assert.equal(reason.length, 300);
  assert.ok(reason.includes("[redacted]"));
});

test("a timeout and a network error say Semaphore is unavailable", async () => {
  const slow = createClient(URL_BASE, TOKEN, {
    timeoutMs: 20,
    fetch: (_u, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))),
  });
  await assert.rejects(slow.get("/projects"), /did not answer within 0 seconds/);
  const refused = createClient(URL_BASE, TOKEN, { fetch: async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); } });
  await assert.rejects(refused.get("/projects"), /unavailable \(network error: ECONNREFUSED\)/);
});

test("the default timeout is 15 seconds", async () => {
  const { TIMEOUT_MS } = await import("../src/client.js");
  assert.equal(TIMEOUT_MS, 15_000);
  const c = createClient(URL_BASE, TOKEN, { fetch: async () => { throw new DOMException("timed out", "TimeoutError"); } });
  await assert.rejects(c.get("/projects"), /did not answer within 15 seconds/);
});

test("an answer that isn't JSON points at SEMAPHORE_URL", async () => {
  const c = createClient(URL_BASE, TOKEN, { fetch: async () => new Response("<html>login</html>", { status: 200 }) });
  await assert.rejects(c.get("/projects"), /can't read.*SEMAPHORE_URL/);
});

test("POST sends JSON and an empty answer is undefined", async () => {
  let seen: RequestInit | undefined;
  const c = createClient(URL_BASE, TOKEN, { fetch: async (_u, i) => ((seen = i), new Response(null, { status: 204 })) });
  assert.equal(await c.post("/project/1/tasks", { template_id: 3 }), undefined);
  assert.equal(seen?.method, "POST");
  assert.equal(seen?.body, JSON.stringify({ template_id: 3 }));
  assert.equal(new Headers(seen?.headers).get("content-type"), "application/json");
});
