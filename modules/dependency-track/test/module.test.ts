import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createDependencyTrackModule } from "../src/index.js";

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
