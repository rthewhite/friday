/** ProviderPool (llm-providers): one adapter and one bound per provider, rebuilt when a provider is saved. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { LlmError } from "@friday/sdk";
import { OpenAICompatibleAdapter } from "../src/llm/openai.js";
import { ProviderPool } from "../src/llm/pool.js";
import { ProviderError, type ChatModel } from "../src/llm/types.js";
import { llmStore } from "./llm-fixture.js";

const gemini: ChatModel = { generate: async () => { throw new Error("unused"); }, stream: () => { throw new Error("unused"); } };
const gpuBox = { id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 };

function setup() {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  const built: string[] = [];
  const pool = new ProviderPool({
    store,
    gemini: { model: gemini, concurrency: 2 },
    adapterFor: (p) => (built.push(`${p.id}@${p.baseUrl}`), { ...gemini }),
  });
  return { store, pool, built };
}

test("the built-in entry is fixed; a stored provider's entry is reused until the provider is saved", () => {
  const { store, pool, built } = setup();
  assert.equal(pool.get("gemini").model, gemini);
  assert.equal(pool.get("gemini"), pool.get("gemini"));
  const first = pool.get("gpu-box");
  assert.equal(pool.get("gpu-box"), first);
  store.updateProvider("gpu-box", { ...gpuBox, baseUrl: "http://192.168.1.91:11434/v1" });
  const second = pool.get("gpu-box");
  assert.notEqual(second, first);
  assert.deepEqual(built, ["gpu-box@http://192.168.1.90:11434/v1", "gpu-box@http://192.168.1.91:11434/v1"]);
});

test("a changed concurrency applies to new calls while a call in flight keeps its slot", async () => {
  const { store, pool } = setup();
  const old = pool.get("gpu-box");
  const release = await old.slots.acquire();
  store.updateProvider("gpu-box", { ...gpuBox, concurrency: 2 });
  const fresh = pool.get("gpu-box");
  const a = await fresh.slots.acquire();
  const b = await fresh.slots.acquire();
  let third = false;
  const waiting = fresh.slots.acquire().then((r) => ((third = true), r));
  await new Promise((r) => setImmediate(r));
  assert.equal(third, false, "the new bound is 2");
  release();
  a();
  (await waiting)();
  b();
});

test("an unknown or removed provider is unavailable", () => {
  const { store, pool } = setup();
  assert.throws(() => pool.get("nope"), (e) => e instanceof LlmError && e.kind === "unavailable" && /"nope" no longer exists/.test(e.message));
  pool.get("gpu-box");
  store.removeProvider("gpu-box");
  assert.throws(() => pool.get("gpu-box"), (e) => e instanceof LlmError && e.kind === "unavailable");
});

test("the default adapter reads the stored key per request", async () => {
  const { store } = llmStore();
  store.createProvider({ ...gpuBox, apiKey: "sk-one" });
  const seen: Array<string | undefined> = [];
  const pool = new ProviderPool({
    store,
    gemini: { model: gemini, concurrency: 1 },
    adapterFor: (p, apiKey) =>
      new OpenAICompatibleAdapter({
        baseUrl: p.baseUrl!,
        apiKey,
        fetch: (async (_u: unknown, init: RequestInit) => {
          seen.push((init.headers as Record<string, string>).authorization);
          return new Response(JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { headers: { "content-type": "application/json" } });
        }) as typeof fetch,
      }),
  });
  const req = { model: "qwen3:14b", messages: [{ role: "user" as const, text: "hi" }] };
  await pool.get("gpu-box").model.generate(req);
  store.updateProvider("gpu-box", { ...gpuBox, apiKey: "sk-two" });
  await pool.get("gpu-box").model.generate(req);
  assert.deepEqual(seen, ["Bearer sk-one", "Bearer sk-two"]);
});

test("a key rotated during a call is still scrubbed from that call's error", async () => {
  let key = "sk-before-rotation";
  const adapter = new OpenAICompatibleAdapter({
    baseUrl: "http://llm.test/v1",
    apiKey: () => key,
    fetch: (async () => {
      key = "sk-after-rotation";
      return new Response(JSON.stringify({ error: { message: "Incorrect API key provided: sk-before-rotation" } }), { status: 401 });
    }) as typeof fetch,
  });
  const err = await adapter.generate({ model: "m", messages: [{ role: "user", text: "hi" }] }).catch((e) => e);
  assert.ok(err instanceof ProviderError);
  assert.ok(!err.message.includes("sk-before-rotation"), err.message);
  assert.match(err.message, /\[redacted\]/);
});
