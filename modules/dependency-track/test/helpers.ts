import assert from "node:assert/strict";
import { createTestHost, type TestHostOptions } from "@friday/sdk/test";
import { createDependencyTrackModule, type DependencyTrackOptions } from "../src/index.js";
import { API_KEY, BASE, fakeDtrack, type FakeDtrack, type Json } from "./fake-dtrack.js";

export const env = { DTRACK_URL: BASE, DTRACK_API_KEY: API_KEY };

export const REF = /^f[a-km-z2-9]{4}$/;

export async function host(fake: FakeDtrack = fakeDtrack(), opts: Omit<TestHostOptions, "env"> = {}, moduleOpts: DependencyTrackOptions = {}) {
  const h = await createTestHost(createDependencyTrackModule({ fetch: fake.fetch, ...moduleOpts }), { env, ...opts });
  return { h, fake };
}

/** Calls a tool and returns its result, failing the test when the tool failed. */
export async function ok(h: Awaited<ReturnType<typeof host>>["h"], name: string, args: Record<string, unknown> = {}): Promise<Json> {
  const r = await h.call(name, args);
  assert.equal(r.result.error, undefined, String(r.result.error));
  return r.result as Json;
}

/** Calls a tool and returns its error text, failing the test when the tool succeeded. */
export async function fails(h: Awaited<ReturnType<typeof host>>["h"], name: string, args: Record<string, unknown> = {}): Promise<string> {
  const r = await h.call(name, args);
  assert.notEqual(r.result.error, undefined, `expected ${name} to fail, got ${JSON.stringify(r.result)}`);
  return String(r.result.error);
}
