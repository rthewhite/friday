import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDtrack, type FakeDtrack, type Json } from "./fake-dtrack.js";
import { host, ok, REF } from "./helpers.js";

async function impact(fake: FakeDtrack, id: string): Promise<Json> {
  const { h } = await host(fake);
  return ok(h, "dtrack_vulnerability_impact", { id });
}

test("Affected projects: open findings per project, triaged apart, with totals and the vulnerability", async () => {
  const fake = fakeDtrack();
  const r = await impact(fake, " cve-2021-44228 ");

  assert.deepEqual(r.vulnerability, {
    id: "CVE-2021-44228",
    source: "NVD",
    title: "Apache Log4j2 JNDI features do not protect against attacker controlled LDAP and other JNDI related endpoints",
    severity: "CRITICAL",
    cvss: 10,
    epss: 0.94358,
    kev: true,
    published: "2021-12-10",
    aliases: ["GHSA-jfh8-c2jp-5v3q"],
  });
  assert.deepEqual(r.affected.map((p: Json) => [p.name, p.version, p.tags, p.classifier]), [
    ["batch-02", "2026.12", ["prod"], "CONTAINER"],
    ["web-01", undefined, ["host", "prod"], "OPERATING_SYSTEM"],
  ]);
  const web01 = r.affected[1].findings;
  assert.equal(web01.length, 1);
  assert.match(web01[0].ref, REF);
  const { ref: _ref, ...web01Finding } = web01[0];
  assert.deepEqual(web01Finding, {
    name: "log4j-core",
    group: "org.apache.logging.log4j",
    version: "2.14.1",
    purl: "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1?type=jar",
    vulnId: "CVE-2021-44228",
  });
  assert.equal(r.affected[0].findings[0].state, "IN_TRIAGE");
  assert.deepEqual(r.triaged.map((p: Json) => [p.name, p.findings[0].state, p.findings[0].suppressed]), [["legacy-03", "NOT_AFFECTED", true]]);
  assert.deepEqual(r.totals, { affectedProjects: 2, triagedProjects: 1, openFindings: 2 });
  assert.equal(r.note, undefined);
  assert.equal(r.incomplete, undefined);

  // looked up in NVD, GitHub and OSV; searched for the CVE and its GHSA alias, suppressed findings included
  assert.deepEqual(fake.to("/api/v1/vulnerability").map((q) => q.path.split("/")[5]).sort(), ["GITHUB", "NVD", "OSV"]);
  assert.deepEqual(fake.to("/api/v1/finding").map((q) => [q.query.get("textSearchField"), q.query.get("textSearchInput"), q.query.get("showSuppressed")]), [
    ["VULNERABILITY_ID", "CVE-2021-44228", "true"],
    ["VULNERABILITY_ID", "GHSA-jfh8-c2jp-5v3q", "true"],
  ]);
  assert.equal(fake.to("/api/v1/finding")[0]!.query.get("showInactive"), null, "inactive projects stay out");
});

test("Finding recorded under a GitHub advisory: found through the CVE's alias", async () => {
  const r = await impact(fakeDtrack(), "CVE-2022-22965");
  assert.deepEqual(r.affected.map((p: Json) => [p.name, p.findings[0].name, p.findings[0].vulnId, p.findings[0].state]), [
    ["web-02", "spring-beans", "GHSA-36p3-wjmg-h94x", "EXPLOITABLE"],
  ]);
  assert.equal(r.vulnerability.source, "NVD");
});

test("findings without a record are listed with only the id", async () => {
  const r = await impact(fakeDtrack(), "ghsa-36p3-wjmg-h94x");
  assert.deepEqual(r.vulnerability, { id: "GHSA-36p3-wjmg-h94x" });
  assert.deepEqual(r.affected.map((p: Json) => p.name), ["web-02"]);
  assert.equal(r.note, undefined);
});

test("Substring matches are dropped", async () => {
  const fake = fakeDtrack();
  const r = await impact(fake, "CVE-2021-4422");
  assert.equal(fake.to("/api/v1/finding")[0]!.query.get("textSearchInput"), "CVE-2021-4422");
  assert.deepEqual(r.affected, []);
  assert.deepEqual(r.triaged, []);
  assert.deepEqual(r.totals, { affectedProjects: 0, triagedProjects: 0, openFindings: 0 });
});

test("Unknown id: Dependency-Track doesn't know it", async () => {
  const r = await impact(fakeDtrack(), "CVE-2031-99999");
  assert.deepEqual(r.vulnerability, { id: "CVE-2031-99999" });
  assert.match(r.note, /^Dependency-Track doesn't know CVE-2031-99999.*only covers projects whose SBOM is in Dependency-Track\.$/);
});

test("Known but not affected: details, nothing affected, and the SBOM coverage note", async () => {
  const r = await impact(fakeDtrack(), "CVE-2014-0160");
  assert.equal(r.vulnerability.severity, "HIGH");
  assert.equal(r.vulnerability.aliases, undefined);
  assert.deepEqual(r.affected, []);
  assert.match(r.note, /^No project in Dependency-Track has CVE-2014-0160\. This only covers projects whose SBOM is in Dependency-Track\.$/);
});

test("only triaged projects: says none is open and how many are triaged", async () => {
  const fake = fakeDtrack();
  fake.state.findings = fake.state.findings.filter((f) => f.component.projectName === "legacy-03");
  const r = await impact(fake, "CVE-2021-44228");
  assert.deepEqual(r.affected, []);
  assert.match(r.note, /No project has an open finding of CVE-2021-44228; 1 project has it triaged\. This only covers/);
});

function manyProjects(fake: FakeDtrack, n: number) {
  const base = fake.state.findings[0]!;
  fake.state.findings = Array.from({ length: n }, (_, i) => {
    const uuid = `b2000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    fake.state.projects.push({ uuid, name: `host-${String(i).padStart(2, "0")}`, active: true, tags: [] });
    return { ...base, component: { ...base.component, uuid: `c-${i}`, project: uuid, projectName: `host-${String(i).padStart(2, "0")}` }, analysis: { isSuppressed: false } };
  });
}

test("Many projects: 25 listed, the rest counted; details read for the listed ones only", async () => {
  const fake = fakeDtrack();
  manyProjects(fake, 40);
  const r = await impact(fake, "CVE-2021-44228");
  assert.equal(r.affected.length, 25);
  assert.equal(r.affected[0].name, "host-00");
  assert.equal(r.affectedNotListed, 15);
  assert.equal(r.totals.affectedProjects, 40);
  assert.equal(fake.requests.filter((q) => /^\/api\/v1\/project\/[^/]+$/.test(q.path)).length, 25);
});

test("a failing project-detail read keeps the project, without tags and classifier", async () => {
  const fake = fakeDtrack();
  fake.override = (q) => (q.path === "/api/v1/project/a2000000-0000-4000-8000-000000000001" ? new Response("boom", { status: 500 }) : undefined);
  const r = await impact(fake, "CVE-2021-44228");
  const web01 = r.affected.find((p: Json) => p.name === "web-01");
  assert.equal(web01.tags, undefined);
  assert.equal(web01.classifier, undefined);
  assert.equal(web01.findings.length, 1);
});

test("at most 500 findings are read; past that the result says it is incomplete", async () => {
  const fake = fakeDtrack();
  const base = fake.state.findings[0]!;
  fake.state.findings = Array.from({ length: 600 }, (_, i) => ({ ...base, component: { ...base.component, uuid: `c-${i}` }, analysis: { isSuppressed: false } }));
  const r = await impact(fake, "CVE-2021-44228");
  assert.equal(r.incomplete, true);
  assert.match(r.note, /more findings than Friday reads \(500\)/);
  assert.equal(r.totals.openFindings, 500);
  // the GHSA alias isn't searched once the budget is spent
  assert.deepEqual([...new Set(fake.to("/api/v1/finding").map((q) => q.query.get("textSearchInput")))], ["CVE-2021-44228"]);
});

test("the same finding keeps its ref across calls", async () => {
  const { h } = await host();
  const a = (await h.call("dtrack_vulnerability_impact", { id: "CVE-2021-44228" })).result as Json;
  const b = (await h.call("dtrack_vulnerability_impact", { id: "CVE-2021-44228" })).result as Json;
  assert.equal(a.affected[1].findings[0].ref, b.affected[1].findings[0].ref);
});

test("a bad id fails without any request", async () => {
  const fake = fakeDtrack();
  const { h } = await host(fake);
  const r = await h.call("dtrack_vulnerability_impact", { id: "" });
  assert.match(String(r.result.error), /Give a vulnerability id/);
  assert.equal(fake.requests.length, 0);
});

test("Lower-case OSV id: found although Dependency-Track spells it in upper case", async () => {
  const fake = fakeDtrack();
  const base = fake.state.findings[5]!; // openssl on web-01
  fake.state.findings.push({ ...base, vulnerability: { ...base.vulnerability, uuid: "a1000000-0000-4000-8000-0000000000aa", source: "OSV", vulnId: "PYSEC-2021-19", aliases: [] } });
  const r = await impact(fake, "pysec-2021-19");
  assert.deepEqual(r.affected.map((p: Json) => [p.name, p.findings[0].vulnId]), [["web-01", "PYSEC-2021-19"]]);
  assert.equal(fake.to("/api/v1/finding")[0]!.query.get("textSearchInput"), "PYSEC-2021-19");
});
