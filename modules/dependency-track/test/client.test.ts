import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModuleLogger } from "@friday/sdk";
import { apiBase, createDtrackClient, type Connection } from "../src/client.js";
import { DtrackError } from "../src/errors.js";
import { API_KEY, BASE, fakeDtrack, type Json } from "./fake-dtrack.js";

function captureLog(): { log: ModuleLogger; lines: string[] } {
  const lines: string[] = [];
  const push = (...a: unknown[]) => void lines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  return { log: { log: push, warn: push, error: push }, lines };
}

function setup(conn: Connection = { url: BASE, key: API_KEY }, timeoutMs?: number) {
  const fake = fakeDtrack();
  const { log, lines } = captureLog();
  const client = createDtrackClient({ connection: () => conn, fetch: fake.fetch, log, ...(timeoutMs ? { timeoutMs } : {}) });
  return { fake, client, lines, conn };
}

const isKind = (kind: string, re?: RegExp) => (e: unknown) => {
  assert.ok(e instanceof DtrackError, `expected a DtrackError, got ${String(e)}`);
  assert.equal(e.kind, kind);
  if (re) assert.match(e.message, re);
  return true;
};

test("URL with /api: a trailing slash and /api are dropped", async () => {
  const { fake, client } = setup({ url: "https://dtrack.example/api/", key: API_KEY });
  await client.get("/v1/vulnerability/source/NVD/vuln/CVE-2021-44228", {}, "VIEW_PORTFOLIO");
  const r = fake.to("/api/v1/vulnerability")[0]!;
  assert.equal(r.path, "/api/v1/vulnerability/source/NVD/vuln/CVE-2021-44228");
  assert.equal(r.headers.get("x-api-key"), API_KEY);
  assert.equal(r.redirect, "manual");
});

test("apiBase keeps a path prefix and refuses anything but an absolute http(s) URL", () => {
  assert.equal(apiBase("https://dtrack.example"), "https://dtrack.example");
  assert.equal(apiBase("https://host.example/dtrack/api"), "https://host.example/dtrack");
  assert.equal(apiBase(" http://10.0.0.5:8081// "), "http://10.0.0.5:8081");
  for (const bad of ["dtrack.example", "ftp://dtrack.example", "https://user:pw@dtrack.example", "https://dtrack.example/?x=1", ""]) {
    assert.throws(() => apiBase(bad), isKind("config", /DTRACK_URL/), bad);
  }
});

test("a bad DTRACK_URL fails the call naming DTRACK_URL and sends nothing", async () => {
  const { fake, client } = setup({ url: "dtrack.example", key: API_KEY });
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("config", /DTRACK_URL/));
  assert.equal(fake.requests.length, 0);
});

test("Redirect refused: a 3xx is not followed and points at DTRACK_URL", async () => {
  const { fake, client } = setup();
  fake.override = (r) => (r.path.startsWith("/api/v1") ? new Response(null, { status: 302, headers: { location: "https://login.example/" } }) : undefined);
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("redirect", /redirect.*DTRACK_URL.*API server/s));
});

test("Version 4 server: refused naming the version, and no other request is made", async () => {
  const { fake, client } = setup();
  fake.state.version = { ...fake.state.version, version: "4.14.8" };
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("version", /needs Dependency-Track 5.*runs 4\.14\.8/));
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("version"));
  assert.deepEqual(fake.requests.map((r) => r.path), ["/api/version"]);
  assert.equal(fake.requests[0]!.headers.get("x-api-key"), null, "the version check goes without the key");
});

test("the version is read once per URL and again when DTRACK_URL changes", async () => {
  const { fake, client, conn } = setup();
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  assert.equal(fake.to("/api/version").length, 1);
  conn.url = `${BASE}/api`; // same API, still checked once
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  assert.equal(fake.to("/api/version").length, 1);
  fake.state.version = { ...fake.state.version, version: "4.13.0" };
  conn.url = "https://dtrack.example/other";
  fake.override = (r) => (r.path.startsWith("/other/") ? fakeAt(r.path.slice("/other".length), fake.state.version) : undefined);
  await assert.rejects(client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO"), isKind("version", /4\.13\.0/));
});

function fakeAt(path: string, version: Json): Response | undefined {
  return path === "/api/version" ? Response.json(version) : new Response("unexpected", { status: 500 });
}

test("an unreadable version lets the call go ahead and is asked again next time", async () => {
  const { fake, client } = setup();
  fake.override = (r) => (r.path === "/api/version" ? new Response("<html>", { status: 200 }) : undefined);
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  assert.equal(fake.to("/api/version").length, 2);
});

test("Key never leaks: not in errors or log lines, whatever fails", async () => {
  const { fake, client, lines } = setup();
  fake.override = (r) => {
    if (r.path === "/api/v1/a") throw new TypeError(`fetch failed`, { cause: new Error(`proxy said: bad header X-Api-Key: ${API_KEY}`) });
    if (r.path === "/api/v1/b") return new Response(`echo ${API_KEY}`, { status: 500 });
    if (r.path === "/api/v1/c") return new Response(`not json ${API_KEY}`, { status: 200 });
    return undefined;
  };
  for (const path of ["/v1/a", "/v1/b", "/v1/c"]) {
    const err = await client.get(path, {}, "VIEW_PORTFOLIO").then(() => undefined, (e: Error) => e);
    assert.ok(err instanceof DtrackError, path);
    assert.ok(!err.message.includes(API_KEY), `${path}: ${err.message}`);
  }
  assert.ok(lines.length >= 3);
  assert.ok(lines.every((l) => !l.includes(API_KEY)), lines.join("\n"));
});

test("Server down: no answer within the timeout is unavailable", async () => {
  const { fake, client } = setup(undefined, 30);
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO"); // version checked
  fake.hang = true;
  await assert.rejects(client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO"), isKind("unavailable", /unavailable \(no answer within/));
});

test("an unreachable server is unavailable with the network error", async () => {
  const { client } = setup({ url: "https://nowhere.example", key: API_KEY });
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("unavailable", /network error.*ENOTFOUND/));
});

test("401 names DTRACK_API_KEY; 403 names the permission the request needs", async () => {
  const { client } = setup({ url: BASE, key: "wrong" });
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("credential", /rejected the API key \(HTTP 401\)\. Check DTRACK_API_KEY/));
  const { fake, client: c2 } = setup();
  fake.override = (r) => (r.path === "/api/v1/analysis" ? new Response("", { status: 403 }) : undefined);
  await assert.rejects(c2.put("/v1/analysis", {}, "VULNERABILITY_ANALYSIS_UPDATE"), isKind("permission", /needs the VULNERABILITY_ANALYSIS_UPDATE permission, or portfolio access control/));
});

test("other statuses are unavailable with the status", async () => {
  const { fake, client } = setup();
  fake.override = (r) => (r.path.startsWith("/api/v1") ? new Response("boom", { status: 502 }) : undefined);
  await assert.rejects(client.get("/v1/finding", {}, "VIEW_VULNERABILITY"), isKind("unavailable", /HTTP 502/));
});

test("Corrected key: a changed key is used on the next call", async () => {
  const { fake, client, conn } = setup({ url: BASE, key: "old" });
  await assert.rejects(client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO"), isKind("credential"));
  conn.key = API_KEY;
  await client.get("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  assert.deepEqual(fake.to("/api/v1").map((r) => r.headers.get("x-api-key")), ["old", API_KEY]);
});

test("find answers undefined for a 404; get throws not_found with the given message", async () => {
  const { client } = setup();
  assert.equal(await client.find("/v1/vulnerability/source/NVD/vuln/CVE-2031-99999", {}, "VIEW_PORTFOLIO"), undefined);
  await assert.rejects(client.get("/v1/project/lookup", { name: "nope" }, "VIEW_PORTFOLIO", "No project named nope."), isKind("not_found", /No project named nope/));
});

function manyFindings(fake: ReturnType<typeof fakeDtrack>, n: number) {
  const base = fake.state.findings[0]!;
  fake.state.findings = Array.from({ length: n }, (_, i) => ({
    ...base,
    component: { ...base.component, uuid: `c-${i}` },
    analysis: { isSuppressed: false },
  }));
}

test("pages reads 100 at a time until the end, with the total", async () => {
  const { fake, client } = setup();
  manyFindings(fake, 250);
  const r = await client.pages("/v1/finding", { showSuppressed: true }, "VIEW_VULNERABILITY", 500);
  assert.equal(r.rows.length, 250);
  assert.equal(r.total, 250);
  assert.equal(r.incomplete, false);
  assert.deepEqual(fake.to("/api/v1/finding").map((q) => [q.query.get("pageNumber"), q.query.get("pageSize"), q.query.get("showSuppressed")]), [
    ["1", "100", "true"], ["2", "100", "true"], ["3", "100", "true"],
  ]);
});

test("pages stops at the cap and says it is incomplete", async () => {
  const { fake, client } = setup();
  manyFindings(fake, 250);
  const r = await client.pages("/v1/finding", {}, "VIEW_VULNERABILITY", 150);
  assert.equal(r.rows.length, 150);
  assert.equal(r.incomplete, true);
  assert.equal(fake.to("/api/v1/finding").length, 2);
});

test("pages of exactly the page size end without an extra request when the total says so", async () => {
  const { fake, client } = setup();
  manyFindings(fake, 100);
  const r = await client.pages("/v1/finding", {}, "VIEW_VULNERABILITY", 500);
  assert.equal(r.rows.length, 100);
  assert.equal(fake.to("/api/v1/finding").length, 1);
});

test("put sends JSON with the key", async () => {
  const { fake, client } = setup();
  const body = { component: "c", vulnerability: "v", analysisState: "IN_TRIAGE" };
  await client.put("/v1/analysis", body, "VULNERABILITY_ANALYSIS_UPDATE");
  const r = fake.to("/api/v1/analysis", "PUT")[0]!;
  assert.deepEqual(r.body, body);
  assert.equal(r.headers.get("content-type"), "application/json");
});

test("a cap below 100 asks for pages of that size", async () => {
  const { fake, client } = setup();
  manyFindings(fake, 30);
  const r = await client.pages("/v1/finding", {}, "VIEW_VULNERABILITY", 11);
  assert.equal(r.rows.length, 11);
  assert.equal(r.incomplete, true);
  assert.deepEqual(fake.to("/api/v1/finding").map((q) => [q.query.get("pageNumber"), q.query.get("pageSize")]), [["1", "11"]]);
});

test("find answers undefined for a 204 or an empty body, and fails on a body that isn't JSON", async () => {
  const { fake, client } = setup();
  fake.override = (q) =>
    q.path === "/api/v1/a" ? new Response(null, { status: 204 }) :
    q.path === "/api/v1/b" ? new Response("", { status: 200 }) :
    q.path === "/api/v1/c" ? new Response("<html>", { status: 200 }) : undefined;
  assert.equal(await client.find("/v1/a", {}, "VIEW_PORTFOLIO"), undefined);
  assert.equal(await client.find("/v1/b", {}, "VIEW_PORTFOLIO"), undefined);
  await assert.rejects(client.find("/v1/c", {}, "VIEW_PORTFOLIO"), isKind("unavailable", /unreadable response/));
});
