import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDtrack, type Json } from "./fake-dtrack.js";
import { fails, host, ok } from "./helpers.js";

const summary = (r: Json) => r.projects.map((p: Json) => [p.name, p.version, p.components.map((c: Json) => c.version)]);

test("By name: every active project with a component whose name contains the query", async () => {
  const { h, fake } = await host();
  const r = await ok(h, "dtrack_find_component", { query: "log4j-core" });
  assert.deepEqual(summary(r), [
    ["batch-02", "2026.12", ["2.14.1"]],
    ["legacy-03", "1.0", ["2.12.1"]],
    ["web-01", undefined, ["2.14.1"]],
    ["webshop", "1.4.0", ["2.17.1"]],
  ]);
  assert.equal(r.totalComponents, 4);
  assert.deepEqual(r.projects[2].components[0], {
    name: "log4j-core", group: "org.apache.logging.log4j", version: "2.14.1", purl: "pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1?type=jar",
  });
  const q = fake.to("/api/v2/components")[0]!.query;
  assert.deepEqual([q.get("name_contains"), q.get("purl_prefix"), q.get("project_state"), q.get("limit")], ["log4j-core", null, "ACTIVE", "500"]);
});

test("By purl and version: purl prefix and version containing the text", async () => {
  const { h, fake } = await host();
  const r = await ok(h, "dtrack_find_component", { query: "pkg:maven/org.apache.logging.log4j/log4j-core", version: "2.14" });
  assert.deepEqual(summary(r), [["batch-02", "2026.12", ["2.14.1"]], ["web-01", undefined, ["2.14.1"]]]);
  const q = fake.to("/api/v2/components")[0]!.query;
  assert.deepEqual([q.get("purl_prefix"), q.get("name_contains"), q.get("version_contains")], ["pkg:maven/org.apache.logging.log4j/log4j-core", null, "2.14"]);
});

test("an inactive project's components don't count", async () => {
  const fake = fakeDtrack();
  fake.state.projects.find((p) => p.name === "legacy-03")!.active = false;
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_find_component", { query: "log4j" });
  assert.ok(!r.projects.some((p: Json) => p.name === "legacy-03"));
});

test("an invalid purl is refused without a request", async () => {
  const { h, fake } = await host();
  for (const query of ["pkg:maven", "pkg:/log4j", "pkg:maven/"]) {
    assert.match(await fails(h, "dtrack_find_component", { query }), /isn't a valid purl/, query);
  }
  assert.match(await fails(h, "dtrack_find_component", { query: "  " }), /Give a component name/);
  assert.equal(fake.requests.length, 0);
});

test("no match is an empty list with a note, not an error", async () => {
  const { h } = await host();
  const r = await ok(h, "dtrack_find_component", { query: "left-pad", version: "1.3" });
  assert.deepEqual(r.projects, []);
  assert.equal(r.totalComponents, 0);
  assert.match(r.note, /No component of an active project matches "left-pad" with a version containing "1\.3"/);
});

test("more than one page of components is marked incomplete", async () => {
  const fake = fakeDtrack();
  fake.override = (q) =>
    q.path === "/api/v2/components"
      ? Response.json({ items: fake.state.components.slice(0, 2), total: { count: 1200, type: "EXACT" }, next_page_token: "abc" })
      : undefined;
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_find_component", { query: "o" });
  assert.equal(r.incomplete, true);
  assert.equal(r.totalComponents, 1200);
  assert.match(r.note, /More than 500 components match/);
});

test("more than 25 projects: 25 listed and the rest counted", async () => {
  const fake = fakeDtrack();
  const base = fake.state.components[0]!;
  fake.state.components = Array.from({ length: 30 }, (_, i) => ({ ...base, uuid: `c-${i}`, project: { uuid: `p-${i}`, name: `host-${String(i).padStart(2, "0")}` } }));
  fake.state.projects.push(...Array.from({ length: 30 }, (_, i) => ({ uuid: `p-${i}`, name: `host-${i}`, active: true })));
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_find_component", { query: "log4j" });
  assert.equal(r.projects.length, 25);
  assert.equal(r.projectsNotListed, 5);
  assert.equal(r.totalComponents, 30);
});
