import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDtrack } from "./fake-dtrack.js";
import { host, ok } from "./helpers.js";

test("Summary: the current portfolio counts and when they were computed", async () => {
  const { h, fake } = await host();
  const r = await ok(h, "dtrack_portfolio_summary");
  assert.deepEqual(r, {
    projects: 87,
    vulnerableProjects: 31,
    components: 15422,
    vulnerableComponents: 164,
    findings: { critical: 12, high: 48, medium: 131, low: 22, unassigned: 3, total: 216, audited: 40, suppressed: 19 },
    inheritedRiskScore: 1873,
    computedAt: new Date(1765987200000).toISOString(),
  });
  assert.deepEqual(fake.to("/api/v1").map((q) => q.path), ["/api/v1/metrics/portfolio/current"]);
});

test("before the first metrics run, the summary says so instead of failing", async () => {
  const fake = fakeDtrack();
  fake.state.portfolioMetrics = null;
  const { h } = await host(fake);
  const r = await ok(h, "dtrack_portfolio_summary");
  assert.deepEqual(r, { note: "Dependency-Track hasn't computed portfolio metrics yet. Try again in a few minutes." });
});
