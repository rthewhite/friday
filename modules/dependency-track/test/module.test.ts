import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createDependencyTrackModule } from "../src/index.js";
import { env, host } from "./helpers.js";
import { API_KEY, fakeDtrack } from "./fake-dtrack.js";

test("the module fails without its configuration and names both keys", async () => {
  await assert.rejects(createTestHost(createDependencyTrackModule()), /module dependency-track: missing required config DTRACK_URL, DTRACK_API_KEY/);
});

test("the module fails without DTRACK_API_KEY and names it", async () => {
  await assert.rejects(
    createTestHost(createDependencyTrackModule(), { env: { DTRACK_URL: "https://dtrack.example" } }),
    /missing required config DTRACK_API_KEY$/,
  );
});

test("the API key is declared secret", () => {
  const keys = createDependencyTrackModule().manifest.config ?? [];
  assert.deepEqual(keys.map((k) => [k.key, !!k.required, !!k.secret]), [["DTRACK_URL", true, false], ["DTRACK_API_KEY", true, true]]);
});

const ALL = [
  "dtrack_vulnerability_impact",
  "dtrack_find_component",
  "dtrack_project_findings",
  "dtrack_portfolio_summary",
  "dtrack_set_analysis",
  "dtrack_confirm",
];
const READ = ALL.slice(0, 4);

test("Configured: six tools; the read tools on voice, chat and agent, triage on voice and chat only", async () => {
  const { h } = await host();
  assert.deepEqual(h.tools, ALL);
  assert.deepEqual(h.toolsIn("voice"), ALL);
  assert.deepEqual(h.toolsIn("chat"), ALL);
  assert.deepEqual(h.toolsIn("agent"), READ);
  for (const name of ALL) assert.equal(h.registry.get(name)?.ownerOnly, undefined, `${name} is not owner-only`);
});

test("Triage limited to chosen users: others keep the read tools only", async () => {
  const member = { id: "m1", name: "Member", role: "member" as const };
  const triagers = new Set(["owner"]);
  const access = (user: { id: string } | undefined, tool?: string) =>
    !tool || !/^dtrack_(set_analysis|confirm)$/.test(tool) || (user !== undefined && triagers.has(user.id));
  const { h } = await host(undefined, { user: member, owner: { id: "owner", name: "Owner" }, access });
  assert.deepEqual(h.toolsIn("chat"), READ);
  assert.deepEqual(h.toolsIn("chat", { id: "owner", name: "Owner" }), ALL);
  const r = await h.call("dtrack_confirm", { token: "abcdef" });
  assert.match(String(r.result.error), /dtrack_confirm isn't available to you/);
});

test("the descriptions say what the model must tell or ask", async () => {
  const { h } = await host();
  const d = (name: string) => h.registry.get(name)!.description;
  assert.match(d("dtrack_vulnerability_impact"), /hosts, container images or applications/);
  assert.match(d("dtrack_vulnerability_impact"), /whose SBOM is in Dependency-Track/);
  assert.match(d("dtrack_vulnerability_impact"), /ref for dtrack_set_analysis/);
  assert.match(d("dtrack_project_findings"), /ref for dtrack_set_analysis/);
  assert.match(d("dtrack_set_analysis"), /Changes nothing/);
  assert.match(d("dtrack_set_analysis"), /Read the preview to the user and call dtrack_confirm only after they agree/);
  assert.match(d("dtrack_confirm"), /after the user agreed/);
});

test("Corrected key: a DTRACK_API_KEY saved after a rejected call is used on the next call, without a reload", async () => {
  const fake = fakeDtrack();
  const config = { ...env, DTRACK_API_KEY: "wrong-key" };
  const h = await createTestHost(createDependencyTrackModule({ fetch: fake.fetch }), { env: config });
  const first = await h.call("dtrack_portfolio_summary");
  assert.match(String(first.result.error), /rejected the API key \(HTTP 401\)\. Check DTRACK_API_KEY/);
  config.DTRACK_API_KEY = API_KEY;
  const second = await h.call("dtrack_portfolio_summary");
  assert.equal(second.result.error, undefined);
  assert.deepEqual(fake.to("/api/v1").map((q) => q.headers.get("x-api-key")), ["wrong-key", API_KEY]);
});
