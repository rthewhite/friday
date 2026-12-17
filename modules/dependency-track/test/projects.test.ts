import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDtrack, type Json } from "./fake-dtrack.js";
import { fails, host, ok, REF } from "./helpers.js";

const ids = (r: Json) => r.findings.map((f: Json) => [f.severity, f.vulnId]);

test("Host by name: counts and open findings, most severe first, each with a ref", async () => {
  const { h } = await host();
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  assert.deepEqual(r.project, {
    name: "web-01", tags: ["host", "prod"], classifier: "OPERATING_SYSTEM", lastBomImport: new Date(1765900800000).toISOString().slice(0, 10),
  });
  assert.deepEqual(r.counts, { critical: 2, high: 1, medium: 1, low: 1, unassigned: 0, suppressed: 0, total: 5 });
  assert.deepEqual(ids(r), [
    ["CRITICAL", "CVE-2021-44228"],
    ["CRITICAL", "CVE-2021-45046"],
    ["HIGH", "CVE-2022-0778"],
    ["LOW", "CVE-2023-0464"],
  ]); // CVE-2021-44832 is a false positive: closed
  const { ref, ...first } = r.findings[0];
  assert.match(ref, REF);
  assert.deepEqual(first, {
    vulnId: "CVE-2021-44228",
    severity: "CRITICAL",
    title: "Apache Log4j2 JNDI features do not protect against attacker controlled LDAP and other JNDI related endpoints",
    name: "log4j-core",
    version: "2.14.1",
    purl: "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1?type=jar",
  });
});

test("a finding listed by impact and by project findings keeps its ref", async () => {
  const { h } = await host();
  const impact = await ok(h, "dtrack_vulnerability_impact", { id: "CVE-2021-44228" });
  const web01 = impact.affected.find((p: Json) => p.name === "web-01");
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  assert.equal(r.findings[0].ref, web01.findings[0].ref);
});

test("Ambiguous name: refused, listing the active projects that contain it", async () => {
  const { h, fake } = await host();
  const err = await fails(h, "dtrack_project_findings", { project: "web" });
  assert.match(err, /No project is named exactly "web"\. Which one do you mean: web-01, web-02, webshop 1\.3\.0, webshop 1\.4\.0\?/);
  const q = fake.to("/api/v1/project")[1]!.query;
  assert.deepEqual([q.get("searchText"), q.get("excludeInactive"), q.get("pageSize")], ["web", "true", "11"]);
});

test("a single partial match is used", async () => {
  const { h } = await host();
  const r = await ok(h, "dtrack_project_findings", { project: "batch" });
  assert.equal(r.project.name, "batch-02");
  assert.deepEqual(ids(r), [["CRITICAL", "CVE-2021-44228"]]);
});

test("without a version, the latest of several active versions is used", async () => {
  const { h } = await host();
  const r = await ok(h, "dtrack_project_findings", { project: "webshop" });
  assert.equal(r.project.version, "1.4.0");
  assert.deepEqual(r.findings, []);
  assert.match(r.note, /webshop 1\.4\.0 has no open findings\./);
});

test("without a latest flag, the most recently imported version is used", async () => {
  const fake = fakeDtrack();
  for (const p of fake.state.projects) if (p.name === "webshop") p.isLatest = false;
  const { h } = await host(fake);
  assert.equal((await ok(h, "dtrack_project_findings", { project: "webshop" })).project.version, "1.4.0");
});

test("an explicit version is looked up exactly", async () => {
  const { h, fake } = await host();
  const r = await ok(h, "dtrack_project_findings", { project: "webshop", version: "1.3.0" });
  assert.equal(r.project.version, "1.3.0");
  assert.deepEqual([...fake.to("/api/v1/project/lookup")[0]!.query], [["name", "webshop"], ["version", "1.3.0"]]);
  assert.match(await fails(h, "dtrack_project_findings", { project: "webshop", version: "9" }), /no project webshop version 9/);
});

test("no matching project is refused", async () => {
  const { h } = await host();
  assert.match(await fails(h, "dtrack_project_findings", { project: "mainframe" }), /No active project in Dependency-Track matches "mainframe"/);
  assert.match(await fails(h, "dtrack_project_findings", { project: " " }), /Give a project name/);
});

test("Minimum severity: only that severity or worse, the counts still cover all", async () => {
  const { h } = await host();
  const r = await ok(h, "dtrack_project_findings", { project: "web-01", minSeverity: "high" });
  assert.deepEqual(ids(r), [["CRITICAL", "CVE-2021-44228"], ["CRITICAL", "CVE-2021-45046"], ["HIGH", "CVE-2022-0778"]]);
  assert.equal(r.counts.low, 1);
  assert.match(await fails(h, "dtrack_project_findings", { project: "web-01", minSeverity: "SEVERE" }), /minSeverity must be one of CRITICAL, HIGH, MEDIUM, LOW/);
});

test("includeSuppressed lists suppressed and closed findings too", async () => {
  const { h, fake } = await host();
  const without = await ok(h, "dtrack_project_findings", { project: "legacy-03" });
  assert.deepEqual(without.findings, []);
  const r = await ok(h, "dtrack_project_findings", { project: "legacy-03", includeSuppressed: true });
  assert.deepEqual(r.findings.map((f: Json) => [f.vulnId, f.state, f.suppressed]), [["CVE-2021-44228", "NOT_AFFECTED", true]]);
  assert.equal(fake.to("/api/v1/finding/project").at(-1)!.query.get("suppressed"), "true");
  const all = await ok(h, "dtrack_project_findings", { project: "web-01", includeSuppressed: true });
  assert.ok(all.findings.some((f: Json) => f.vulnId === "CVE-2021-44832" && f.state === "FALSE_POSITIVE"));
});

test("more than 50 findings: 50 listed and the rest counted", async () => {
  const fake = fakeDtrack();
  const base = fake.state.findings[0]!;
  fake.state.findings = Array.from({ length: 70 }, (_, i) => ({
    ...base,
    component: { ...base.component, uuid: `c-${i}` },
    vulnerability: { ...base.vulnerability, uuid: `v-${i}`, vulnId: `CVE-2026-${String(1000 + i)}` },
    analysis: { isSuppressed: false },
  }));
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  assert.equal(r.findings.length, 50);
  assert.equal(r.findingsNotListed, 20);
  assert.equal(r.findings[0].vulnId, "CVE-2026-1000");
});

test("a project whose metrics weren't computed yet gets the zeroed counts Dependency-Track answers", async () => {
  const fake = fakeDtrack();
  delete fake.state.projectMetrics["a2000000-0000-4000-8000-000000000001"];
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  assert.deepEqual(r.counts, { critical: 0, high: 0, medium: 0, low: 0, unassigned: 0, suppressed: 0, total: 0 });
  assert.equal(r.findings.length, 4);
});

test("metrics answered with no content leave the counts out", async () => {
  const fake = fakeDtrack();
  fake.override = (q) => (q.path.startsWith("/api/v1/metrics/project/") ? new Response(null, { status: 204 }) : undefined);
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  assert.equal(r.counts, undefined);
  assert.equal(r.findings.length, 4);
});

const WEB01 = "a2000000-0000-4000-8000-000000000001";

/** Gives web-01 `counts` findings per severity, stored least severe first, as Dependency-Track might return them unsorted. */
function bigProject(fake: ReturnType<typeof fakeDtrack>, counts: Record<string, number>) {
  const base = fake.state.findings.find((f) => f.component.project === WEB01)!;
  let i = 0;
  fake.state.findings = Object.entries(counts).reverse().flatMap(([severity, n]) =>
    Array.from({ length: n }, () => {
      i++;
      return {
        ...base,
        component: { ...base.component, uuid: `c-${i}` },
        vulnerability: { ...base.vulnerability, uuid: `v-${i}`, vulnId: `CVE-2026-${String(i).padStart(5, "0")}`, severity },
        analysis: { isSuppressed: false },
      };
    }));
}

test("a project with more findings than Friday reads: the most severe are read and listed, and the result says it is incomplete", async () => {
  const fake = fakeDtrack();
  bigProject(fake, { CRITICAL: 60, HIGH: 100, LOW: 500 });
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01" });
  const sent = fake.to(`/api/v1/finding/project/${WEB01}`);
  assert.equal(sent.length, 5);
  for (const req of sent) {
    assert.equal(req.query.get("sortName"), "vulnerability.severity");
    assert.equal(req.query.get("sortOrder"), "desc");
  }
  assert.equal(r.findings.length, 50);
  assert.ok(r.findings.every((f: Json) => f.severity === "CRITICAL"));
  assert.equal(r.incomplete, true);
  assert.equal(r.findingsNotListed, undefined); // Friday can't count what it didn't read
  assert.equal(r.note, "Friday reads the 500 most severe of the project's 660 findings, so less severe ones are left out. The counts cover all of them.");
});

test("past the cap, a minSeverity the findings read already go below is complete", async () => {
  const fake = fakeDtrack();
  bigProject(fake, { CRITICAL: 30, HIGH: 100, LOW: 500 });
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01", minSeverity: "HIGH" });
  assert.equal(r.incomplete, undefined);
  assert.equal(r.note, undefined);
  assert.deepEqual([r.findings.length, r.findingsNotListed], [50, 80]);
  const critical = await ok(h, "dtrack_project_findings", { project: "web-01", minSeverity: "CRITICAL" });
  assert.deepEqual([critical.findings.length, critical.incomplete, critical.findingsNotListed], [30, undefined, undefined]);
});

test("past the cap, a minSeverity the findings read don't go below says there may be more", async () => {
  const fake = fakeDtrack();
  bigProject(fake, { CRITICAL: 10, HIGH: 600 });
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_project_findings", { project: "web-01", minSeverity: "HIGH" });
  assert.equal(r.incomplete, true);
  assert.match(r.note, /there may be more of HIGH or worse/);
  assert.deepEqual(r.findings.slice(0, 11).map((f: Json) => f.severity), [...Array(10).fill("CRITICAL"), "HIGH"]);
});
