/** `/api/llm` (llm-providers): providers, models, assignments and model tests over HTTP. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { ToolRegistry } from "@friday/sdk";
import { createApp } from "../src/app.js";
import { envModels, ModelResolver, type Target } from "../src/llm/resolver.js";
import type { ModelTest } from "../src/llm/service.js";
import { ModuleHost } from "../src/module-host.js";
import { McpSource } from "../src/tools/mcp.js";
import { llmStore } from "./llm-fixture.js";
import { devAuth } from "./helpers.js";

const quiet = { log() {}, warn() {}, error() {} };

async function start(o: { masterKey?: Buffer | null } = {}) {
  const { db, store } = llmStore(o);
  const resolver = new ModelResolver(store, envModels({ FRIDAY_TEXT_MODEL: "gemini-flash-latest", FRIDAY_CHAT_MODEL: "gemini-3.8-pro" }));
  const tested: Target[] = [];
  const testModel = async (t: Target): Promise<ModelTest> => {
    tested.push(t);
    return t.provider === "down" ? { ok: false, kind: "unavailable", message: "model unreachable: connect ECONNREFUSED" } : { ok: true, model: t.model, durationMs: 12, usage: { inputTokens: 9, outputTokens: 1, thoughtTokens: 0 }, estimated: false };
  };
  const registry = new ToolRegistry(quiet);
  const host = new ModuleHost(registry, { env: {}, log: quiet });
  const llm = { store, resolver, test: testModel, moduleIds: () => ["brain", "travel"], keysEnabled: o.masterKey !== null };
  const server = createServer(createApp({ registry, host, mcp: new McpSource(registry, undefined, { log: quiet }), webDir: "/nonexistent", llm, auth: await devAuth(db) }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const req = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const raw = await r.text();
    return { status: r.status, json: raw ? JSON.parse(raw) : undefined };
  };
  const close = async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  };
  return { db, store, req, tested, close };
}

const gpuBox = { id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 };
const qwen = { id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B" };

test("providers: list with the built-in one, create 201, update 200, a write-only key, remove 204", async () => {
  const s = await start();
  try {
    const list = (await s.req("GET", "/api/llm/providers")).json;
    assert.deepEqual([list.keysEnabled, list.providers.map((p: { id: string }) => p.id)], [true, ["gemini"]]);
    const created = await s.req("POST", "/api/llm/providers", { ...gpuBox, apiKey: "sk-secret" });
    assert.deepEqual([created.status, created.json.id, created.json.hasKey, JSON.stringify(created.json).includes("sk-secret")], [201, "gpu-box", true, false]);
    const updated = await s.req("PUT", "/api/llm/providers/gpu-box", { ...gpuBox, concurrency: 2 });
    assert.deepEqual([updated.status, updated.json.concurrency, updated.json.hasKey], [200, 2, true]);
    assert.ok(!JSON.stringify((await s.req("GET", "/api/llm/providers")).json).includes("sk-secret"));
    assert.equal((await s.req("DELETE", "/api/llm/providers/gpu-box")).status, 204);
  } finally {
    await s.close();
  }
});

test("provider errors: invalid 400, taken 409, changed id 400, unknown 404, the built-in provider 400", async () => {
  const s = await start();
  try {
    assert.equal((await s.req("POST", "/api/llm/providers", { ...gpuBox, baseUrl: "ftp://x" })).status, 400);
    assert.equal((await s.req("POST", "/api/llm/providers", gpuBox)).status, 201);
    assert.equal((await s.req("POST", "/api/llm/providers", gpuBox)).status, 409);
    assert.equal((await s.req("PUT", "/api/llm/providers/gpu-box", { ...gpuBox, id: "other" })).status, 400);
    assert.equal((await s.req("PUT", "/api/llm/providers/nope", gpuBox)).status, 404);
    assert.equal((await s.req("DELETE", "/api/llm/providers/nope")).status, 404);
    assert.equal((await s.req("PUT", "/api/llm/providers/gemini", gpuBox)).status, 400);
    assert.equal((await s.req("DELETE", "/api/llm/providers/gemini")).status, 400);
    assert.equal((await s.req("POST", "/api/llm/providers", "not json")).status, 400);
  } finally {
    await s.close();
  }
});

test("a key without a master key is 503, and a provider without a key still saves", async () => {
  const s = await start({ masterKey: null });
  try {
    assert.equal((await s.req("GET", "/api/llm/providers")).json.keysEnabled, false);
    const r = await s.req("POST", "/api/llm/providers", { ...gpuBox, apiKey: "sk-x" });
    assert.equal(r.status, 503);
    assert.match(r.json.error, /FRIDAY_MASTER_KEY/);
    assert.equal((await s.req("POST", "/api/llm/providers", gpuBox)).status, 201);
  } finally {
    await s.close();
  }
});

test("models: create 201, update 200, a provider with models 409, a model in use 409, remove 204", async () => {
  const s = await start();
  try {
    await s.req("POST", "/api/llm/providers", gpuBox);
    assert.equal((await s.req("POST", "/api/llm/models", { ...qwen, provider: "nope" })).status, 400);
    assert.equal((await s.req("POST", "/api/llm/models", qwen)).status, 201);
    assert.equal((await s.req("POST", "/api/llm/models", qwen)).status, 409);
    assert.equal((await s.req("PUT", "/api/llm/models/qwen-14b", { ...qwen, everyone: true })).json.everyone, true);
    assert.equal((await s.req("PUT", "/api/llm/models/nope", qwen)).status, 404);
    assert.deepEqual((await s.req("GET", "/api/llm/models")).json.models.map((m: { id: string }) => m.id), ["qwen-14b"]);
    const provider = await s.req("DELETE", "/api/llm/providers/gpu-box");
    assert.deepEqual([provider.status, /qwen-14b/.test(provider.json.error)], [409, true]);
    await s.req("PUT", "/api/llm/assignments", { modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
    const inUse = await s.req("DELETE", "/api/llm/models/qwen-14b");
    assert.deepEqual([inUse.status, inUse.json.error], [409, `model "qwen-14b" is in use by brain's standard tier; assign another model first`]);
    await s.req("PUT", "/api/llm/assignments", {});
    assert.equal((await s.req("DELETE", "/api/llm/models/qwen-14b")).status, 204);
  } finally {
    await s.close();
  }
});

test("assignments: each role with its default, module overrides and the loaded module ids; an unknown model is 400", async () => {
  const s = await start();
  try {
    await s.req("POST", "/api/llm/providers", gpuBox);
    await s.req("POST", "/api/llm/models", qwen);
    const empty = (await s.req("GET", "/api/llm/assignments")).json;
    assert.deepEqual(empty.roles.chat, { default: { provider: "gemini", model: "gemini-3.8-pro", label: "gemini-3.8-pro" } });
    assert.deepEqual(empty.roles.standard.default.model, "gemini-flash-latest");
    assert.deepEqual([empty.modules, empty.moduleIds], [[], ["brain", "travel"]]);
    const put = await s.req("PUT", "/api/llm/assignments", { roles: { agent: "qwen-14b" }, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
    assert.equal(put.status, 200);
    assert.deepEqual([put.json.roles.agent.model, put.json.modules], ["qwen-14b", [{ module: "brain", tier: "standard", model: "qwen-14b" }]]);
    const bad = await s.req("PUT", "/api/llm/assignments", { roles: { chat: "nope" } });
    assert.deepEqual([bad.status, /nope/.test(bad.json.error)], [400, true]);
    assert.equal((await s.req("GET", "/api/llm/assignments")).json.roles.chat.model, undefined, "unchanged");
  } finally {
    await s.close();
  }
});

test("model tests answer 200 for a working and for an unreachable model; a role's test uses what it resolves to", async () => {
  const s = await start();
  try {
    await s.req("POST", "/api/llm/providers", gpuBox);
    await s.req("POST", "/api/llm/models", qwen);
    s.db.exec("INSERT INTO llm_providers (id, label, kind, base_url, concurrency, created_at, updated_at) VALUES ('down', 'Down', 'openai', 'http://10.0.0.9/v1', 1, 't', 't')");
    s.db.exec("INSERT INTO llm_models (id, provider, name, label, everyone, created_at, updated_at) VALUES ('dead', 'down', 'x', 'Dead', 0, 't', 't')");
    // The rows above bypassed the store, so drop its cache the way a write would.
    s.store.updateModel("qwen-14b", qwen);
    const ok = await s.req("POST", "/api/llm/models/qwen-14b/test");
    assert.deepEqual([ok.status, ok.json.ok, ok.json.model], [200, true, "qwen3:14b"]);
    const down = await s.req("POST", "/api/llm/models/dead/test");
    assert.deepEqual([down.status, down.json], [200, { ok: false, kind: "unavailable", message: "model unreachable: connect ECONNREFUSED" }]);
    assert.equal((await s.req("POST", "/api/llm/models/nope/test")).status, 404);
    await s.req("POST", "/api/llm/roles/chat/test");
    assert.deepEqual(s.tested.at(-1), { provider: "gemini", model: "gemini-3.8-pro", label: "gemini-3.8-pro" });
    assert.equal((await s.req("POST", "/api/llm/roles/voice/test")).status, 404);
  } finally {
    await s.close();
  }
});

test("without model settings every /api/llm path answers 503", async () => {
  const registry = new ToolRegistry(quiet);
  const { db } = llmStore();
  const server = createServer(createApp({ registry, host: new ModuleHost(registry, { env: {}, log: quiet }), mcp: new McpSource(registry, undefined, { log: quiet }), webDir: "/nonexistent", auth: await devAuth(db) }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/llm/models`);
    assert.equal(r.status, 503);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});
