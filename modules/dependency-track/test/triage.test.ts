import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDtrack, type FakeDtrack, type Json } from "./fake-dtrack.js";
import { fails, host, ok } from "./helpers.js";

const ADA = { id: "u1", name: "Ada", role: "member" as const };
const BOB = { id: "u2", name: "Bob" };

const WEB01 = { project: "a2000000-0000-4000-8000-000000000001", component: "a3000000-0000-4000-8000-000000000001" };
const BATCH02 = { project: "a2000000-0000-4000-8000-000000000002", component: "a3000000-0000-4000-8000-000000000002" };
const LOG4SHELL = "a1000000-0000-4000-8000-000000000001";

/** A host for Ada with the refs of web-01's and batch-02's CVE-2021-44228 findings. */
async function setup(fake: FakeDtrack = fakeDtrack()) {
  const { h } = await host(fake, { user: ADA });
  const impact = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  const refOf = (name: string) => impact.affected.find((p: Json) => p.name === name).findings[0].ref as string;
  fake.requests.length = 0;
  return { h, fake, web01: refOf("web-01"), batch02: refOf("batch-02") };
}

const notAffected = (findings: string[]) => ({
  findings, state: "NOT_AFFECTED", justification: "CODE_NOT_REACHABLE", details: "JNDI lookups disabled", suppress: true,
});

test("Preview not affected: current and new analysis per finding, a token, and nothing written", async () => {
  const { h, fake, web01, batch02 } = await setup();
  const r = await ok(h, "dtrack_set_analysis", notAffected([web01, batch02]));
  assert.deepEqual(r.changes, [
    {
      ref: web01, project: "web-01", component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228",
      from: { state: "NOT_SET", justification: "NOT_SET", response: "NOT_SET", suppressed: false },
      to: { state: "NOT_AFFECTED", justification: "CODE_NOT_REACHABLE", response: "NOT_SET", suppressed: true },
    },
    {
      ref: batch02, project: "batch-02 2026.12", component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228",
      from: { state: "IN_TRIAGE", justification: "NOT_SET", response: "NOT_SET", suppressed: false },
      to: { state: "NOT_AFFECTED", justification: "CODE_NOT_REACHABLE", response: "NOT_SET", suppressed: true },
    },
  ]);
  assert.equal(r.justification, "CODE_NOT_REACHABLE");
  assert.equal(r.details, "JNDI lookups disabled");
  assert.match(r.token, /^[a-km-z2-9]{6}$/);
  assert.equal(r.expiresInSeconds, 300);
  assert.match(r.note, /call dtrack_confirm with the token only after they agree/);
  assert.equal(fake.to("/api/v1/analysis", "PUT").length, 0);
  assert.deepEqual(Object.fromEntries(fake.to("/api/v1/analysis", "GET")[0]!.query), { project: WEB01.project, component: WEB01.component, vulnerability: LOG4SHELL });
});

test("Justification with the wrong state: refused without any request", async () => {
  const { h, fake, web01 } = await setup();
  const err = await fails(h, "dtrack_set_analysis", { findings: [web01], state: "EXPLOITABLE", justification: "CODE_NOT_PRESENT", details: "x" });
  assert.match(err, /A justification only goes with state NOT_AFFECTED/);
  assert.equal(fake.requests.length, 0);
});

test("arguments are checked before any request", async () => {
  const { h, fake, web01 } = await setup();
  const cases: [Json, RegExp][] = [
    [{ findings: [], state: "IN_TRIAGE", details: "x" }, /Give the refs of the findings/],
    [{ findings: Array.from({ length: 51 }, (_, i) => `f${i}`), state: "IN_TRIAGE", details: "x" }, /At most 50 findings/],
    [{ findings: [web01], details: "x" }, /state is required/],
    [{ findings: [web01], state: "NOT_SET", details: "x" }, /state must be one of EXPLOITABLE, IN_TRIAGE, FALSE_POSITIVE, NOT_AFFECTED, RESOLVED/],
    [{ findings: [web01], state: "RESOLVED", response: "PANIC", details: "x" }, /response must be one of/],
    [{ findings: [web01], state: "RESOLVED" }, /details is required/],
    [{ findings: [web01], state: "RESOLVED", details: "x".repeat(2001) }, /longer than 2000/],
    [{ findings: [web01], state: "RESOLVED", details: "bell\u0007" }, /printable characters/],
    [{ findings: [web01], state: "RESOLVED", details: "x", suppress: "yes" }, /suppress must be true or false/],
    [{ findings: ["fzzzz"], state: "RESOLVED", details: "x" }, /"fzzzz" isn't a finding reference Friday knows/],
  ];
  for (const [args, re] of cases) assert.match(await fails(h, "dtrack_set_analysis", args), re, JSON.stringify(args).slice(0, 80));
  assert.equal(fake.requests.length, 0);
});

test("a single ref string and lower-case enums are accepted", async () => {
  const { h, web01 } = await setup();
  const r = await ok(h, "dtrack_set_analysis", { findings: web01, state: "in_triage", response: "update", details: "Upgrading next sprint" });
  assert.equal(r.changes.length, 1);
  assert.equal(r.changes[0].to.state, "IN_TRIAGE");
  assert.equal(r.changes[0].to.suppressed, false, "suppression stays as it was when not given");
  assert.equal(r.response, "UPDATE");
});

test("Confirmed: both recorded with the decision and a comment naming Friday and the user", async () => {
  const { h, fake, web01, batch02 } = await setup();
  const { token } = await ok(h, "dtrack_set_analysis", notAffected([web01, batch02]));
  const r = await ok(h, "dtrack_confirm", { token });
  assert.deepEqual(r, {
    updated: [
      { ref: web01, project: "web-01", component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228", state: "NOT_AFFECTED", suppressed: true },
      { ref: batch02, project: "batch-02 2026.12", component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228", state: "NOT_AFFECTED", suppressed: true },
    ],
    skipped: [],
    failed: [],
  });
  const puts = fake.to("/api/v1/analysis", "PUT");
  assert.deepEqual(puts.map((p) => p.body), [
    { project: WEB01.project, component: WEB01.component, vulnerability: LOG4SHELL, analysisState: "NOT_AFFECTED", analysisDetails: "JNDI lookups disabled", comment: "Set through Friday by Ada.", analysisJustification: "CODE_NOT_REACHABLE", isSuppressed: true },
    { project: BATCH02.project, component: BATCH02.component, vulnerability: LOG4SHELL, analysisState: "NOT_AFFECTED", analysisDetails: "JNDI lookups disabled", comment: "Set through Friday by Ada.", analysisJustification: "CODE_NOT_REACHABLE", isSuppressed: true },
  ]);
  // Afterwards the findings are triaged
  const after = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  assert.deepEqual(after.affected, []);
  assert.deepEqual(after.triaged.map((p: Json) => p.name), ["batch-02", "legacy-03", "web-01"]);
});

test("Token used twice: refused, nothing written the second time", async () => {
  const { h, fake, web01 } = await setup();
  const { token } = await ok(h, "dtrack_set_analysis", notAffected([web01]));
  await ok(h, "dtrack_confirm", { token });
  assert.match(await fails(h, "dtrack_confirm", { token }), /unknown or was already used/);
  assert.equal(fake.to("/api/v1/analysis", "PUT").length, 1);
});

test("Another user's token: refused like an unknown one, nothing written", async () => {
  const { h, fake, web01 } = await setup();
  const { token } = await ok(h, "dtrack_set_analysis", notAffected([web01]));
  const r = await h.call("dtrack_confirm", { token }, { user: BOB });
  assert.match(String(r.result.error), /unknown or was already used/);
  assert.equal(fake.to("/api/v1/analysis", "PUT").length, 0);
  assert.equal((await ok(h, "dtrack_confirm", { token })).updated.length, 1, "still Ada's to confirm");
});

test("Changed meanwhile: that finding is skipped, the other updated", async () => {
  const { h, fake, web01, batch02 } = await setup();
  const { token } = await ok(h, "dtrack_set_analysis", notAffected([web01, batch02]));
  fake.state.analyses.set(`${BATCH02.component}:${LOG4SHELL}`, { analysisState: "EXPLOITABLE", isSuppressed: false });
  const r = await ok(h, "dtrack_confirm", { token });
  assert.deepEqual(r.updated.map((u: Json) => u.ref), [web01]);
  assert.deepEqual(r.skipped, [{ ref: batch02, project: "batch-02 2026.12", component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228", reason: "changed meanwhile: it is now EXPLOITABLE" }]);
  assert.deepEqual(fake.to("/api/v1/analysis", "PUT").map((p) => p.body!.component), [WEB01.component]);
});

test("Missing triage permission: that finding fails naming the permission, the others go on", async () => {
  const fake = fakeDtrack();
  fake.override = (q) => (q.method === "PUT" && q.body?.component === WEB01.component ? new Response("", { status: 403 }) : undefined);
  const { h, web01, batch02 } = await setup(fake);
  const { token } = await ok(h, "dtrack_set_analysis", notAffected([web01, batch02]));
  const r = await ok(h, "dtrack_confirm", { token });
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].ref, web01);
  assert.match(r.failed[0].reason, /needs the VULNERABILITY_ANALYSIS_UPDATE permission/);
  assert.deepEqual(r.updated.map((u: Json) => u.ref), [batch02]);
});

test("a call without a user is attributed to Friday alone", async () => {
  const { h } = await host();
  const impact = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  const ref = impact.affected[0].findings[0].ref;
  const preview = await h.call("dtrack_set_analysis", { findings: [ref], state: "IN_TRIAGE", details: "Checking" }, { user: undefined });
  const r = await h.call("dtrack_confirm", { token: (preview.result as Json).token }, { user: undefined });
  assert.equal((r.result as Json).updated.length, 1);
});

test("the audit comment without a user is just Friday", async () => {
  const fake = fakeDtrack();
  const { h } = await host(fake);
  const impact = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  const ref = impact.affected[0].findings[0].ref;
  const { token } = await ok(h, "dtrack_set_analysis", { findings: [ref], state: "IN_TRIAGE", details: "Checking" });
  await ok(h, "dtrack_confirm", { token });
  assert.equal(fake.to("/api/v1/analysis", "PUT")[0]!.body!.comment, "Set through Friday.");
});

test("Expired ref: dtrack_set_analysis refuses a ref listed 3 hours ago and makes no request", async () => {
  let t = Date.parse("2026-12-17T10:00:00Z");
  const fake = fakeDtrack();
  const { h } = await host(fake, { user: ADA }, { now: () => new Date(t) });
  const impact = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  const ref = impact.affected[0].findings[0].ref;
  fake.requests.length = 0;
  t += 3 * 60 * 60_000;
  const err = await fails(h, "dtrack_set_analysis", { findings: [ref], state: "IN_TRIAGE", details: "Checking" });
  assert.match(err, /expired.*List the findings again/);
  assert.equal(fake.requests.length, 0);
});

test("Leaving not affected: the justification is cleared, an untouched response is kept", async () => {
  const { h, fake, web01 } = await setup();
  const key = `${WEB01.component}:${LOG4SHELL}`;
  fake.state.analyses.set(key, { analysisState: "NOT_AFFECTED", analysisJustification: "CODE_NOT_REACHABLE", analysisResponse: "WILL_NOT_FIX", isSuppressed: false });
  const preview = await ok(h, "dtrack_set_analysis", { findings: [web01], state: "EXPLOITABLE", details: "Reachable after all" });
  assert.deepEqual(preview.changes[0].from, { state: "NOT_AFFECTED", justification: "CODE_NOT_REACHABLE", response: "WILL_NOT_FIX", suppressed: false });
  assert.deepEqual(preview.changes[0].to, { state: "EXPLOITABLE", justification: "NOT_SET", response: "WILL_NOT_FIX", suppressed: false });
  await ok(h, "dtrack_confirm", { token: preview.token });
  const body = fake.to("/api/v1/analysis", "PUT")[0]!.body!;
  assert.equal(body.analysisJustification, "NOT_SET");
  assert.equal("analysisResponse" in body, false);
  assert.equal("isSuppressed" in body, false);
  const stored = fake.state.analyses.get(key)!;
  assert.deepEqual([stored.analysisState, stored.analysisJustification, stored.analysisResponse], ["EXPLOITABLE", "NOT_SET", "WILL_NOT_FIX"]);
});
