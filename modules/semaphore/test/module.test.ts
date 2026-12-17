import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createSemaphoreModule } from "../src/index.js";

test("the manifest requires the URL and the secret token, and declares the household zone", () => {
  const m = createSemaphoreModule().manifest;
  assert.equal(m.id, "semaphore");
  assert.equal(m.label, "SemaphoreUI");
  assert.deepEqual(m.config?.map(({ key, required, secret }) => ({ key, required, secret })), [
    { key: "SEMAPHORE_URL", required: true, secret: undefined },
    { key: "SEMAPHORE_API_TOKEN", required: true, secret: true },
    { key: "FRIDAY_TIMEZONE", required: undefined, secret: undefined },
  ]);
});

test("the module loads with both keys set", async () => {
  await createTestHost(createSemaphoreModule(), { env: { SEMAPHORE_URL: "http://semaphore.test", SEMAPHORE_API_TOKEN: "tok" } });
});

test("the module refuses to load without the token", async () => {
  await assert.rejects(createTestHost(createSemaphoreModule(), { env: { SEMAPHORE_URL: "http://semaphore.test" } }), /SEMAPHORE_API_TOKEN/);
});
