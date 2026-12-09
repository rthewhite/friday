/** LlmStore (llm-providers): providers with encrypted keys, models, assignments. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { LlmError } from "@friday/sdk";
import { LlmExists, LlmInputError, LlmInUse, LlmNotFound, LlmStore, LlmStoreDisabled } from "../src/llm/store.js";
import { llmStore } from "./llm-fixture.js";

const gpuBox = { id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 };

// --- 1.2 Providers ----------------------------------------------------------------------------------------

test("a local server without a key: stored, listed with hasKey false, and kept across a new store on the same database", () => {
  const { db, store } = llmStore();
  const p = store.createProvider(gpuBox);
  assert.deepEqual({ ...p, createdAt: undefined, updatedAt: undefined }, { id: "gpu-box", label: "GPU box", kind: "openai", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1, hasKey: false, builtin: false, createdAt: undefined, updatedAt: undefined });
  const again = new LlmStore(db, undefined, { geminiConcurrency: 2 });
  assert.equal(again.provider("gpu-box")?.baseUrl, "http://192.168.1.90:11434/v1");
  assert.equal(again.apiKey("gpu-box"), undefined);
});

test("a key is write-only: listed as hasKey, kept when absent, replaced when typed, removed when empty", () => {
  const { db, store } = llmStore();
  store.createProvider({ ...gpuBox, apiKey: "sk-secret-one" });
  assert.equal(store.provider("gpu-box")!.hasKey, true);
  assert.ok(!JSON.stringify(store.providers()).includes("sk-secret-one"));
  const raw = db.prepare("SELECT api_key FROM llm_providers").get() as { api_key: Uint8Array };
  assert.ok(!Buffer.from(raw.api_key).toString("utf8").includes("sk-secret-one"), "the key is stored encrypted");

  store.updateProvider("gpu-box", { ...gpuBox, label: "GPU box (attic)" });
  assert.equal(store.provider("gpu-box")!.label, "GPU box (attic)");
  assert.equal(store.apiKey("gpu-box"), "sk-secret-one");

  store.updateProvider("gpu-box", { ...gpuBox, apiKey: "sk-secret-two" });
  assert.equal(store.apiKey("gpu-box"), "sk-secret-two");

  store.updateProvider("gpu-box", { ...gpuBox, apiKey: "" });
  assert.equal(store.provider("gpu-box")!.hasKey, false);
  assert.equal(store.apiKey("gpu-box"), undefined);
});

test("no master key: a key is refused and nothing changes, while a provider without a key still works", () => {
  const { store } = llmStore({ masterKey: null });
  assert.throws(() => store.createProvider({ ...gpuBox, apiKey: "sk-x" }), LlmStoreDisabled);
  assert.equal(store.provider("gpu-box"), undefined);
  store.createProvider(gpuBox);
  assert.throws(() => store.updateProvider("gpu-box", { ...gpuBox, label: "Changed", apiKey: "sk-x" }), LlmStoreDisabled);
  assert.equal(store.provider("gpu-box")!.label, "GPU box");
});

test("the built-in provider: listed first with FRIDAY_LLM_CONCURRENCY, and can't be added, changed or removed", () => {
  const { store } = llmStore({ geminiConcurrency: 3 });
  store.createProvider(gpuBox);
  assert.deepEqual(store.providers().map((p) => [p.id, p.builtin]), [["gemini", true], ["gpu-box", false]]);
  assert.deepEqual(store.provider("gemini"), { id: "gemini", label: "Gemini", kind: "gemini", concurrency: 3, hasKey: true, builtin: true });
  assert.throws(() => store.createProvider({ ...gpuBox, id: "gemini" }), LlmInputError);
  assert.throws(() => store.updateProvider("gemini", gpuBox), LlmInputError);
  assert.throws(() => store.removeProvider("gemini"), LlmInputError);
});

test("provider validation, a taken id, a changed id and an unknown id", () => {
  const { store } = llmStore();
  const bad = (body: object, re: RegExp) => assert.throws(() => store.createProvider({ ...gpuBox, ...body }), (e: Error) => e instanceof LlmInputError && re.test(e.message));
  bad({ id: "GPU Box" }, /kebab-case/);
  bad({ label: "" }, /label/);
  bad({ kind: "anthropic" }, /openai/);
  bad({ baseUrl: "ftp://x" }, /http or https/);
  bad({ baseUrl: "not a url" }, /valid URL/);
  bad({ concurrency: 0 }, /1 to 16/);
  bad({ concurrency: 1.5 }, /1 to 16/);
  assert.equal(store.createProvider({ ...gpuBox, concurrency: undefined }).concurrency, 1);
  assert.throws(() => store.createProvider(gpuBox), LlmExists);
  assert.throws(() => store.updateProvider("gpu-box", { ...gpuBox, id: "other" }), /cannot be changed/);
  assert.throws(() => store.updateProvider("nope", gpuBox), LlmNotFound);
  assert.throws(() => store.removeProvider("nope"), LlmNotFound);
});

test("a key doesn't follow the base URL to another host: refused without a new key, saved with one or with the key removed", () => {
  const { store } = llmStore();
  const openai = { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" };
  store.createProvider({ ...openai, apiKey: "sk-real" });
  const moved = { ...openai, baseUrl: "http://192.168.1.99/v1" };
  assert.throws(() => store.updateProvider("openai", moved), (e: Error) => e instanceof LlmInputError && /enter the key again, or remove it/.test(e.message));
  assert.equal(store.provider("openai")!.baseUrl, "https://api.openai.com/v1", "nothing changed");
  assert.equal(store.updateProvider("openai", { ...openai, baseUrl: "https://api.openai.com/v2" }).baseUrl, "https://api.openai.com/v2", "same host: the key stays");
  assert.equal(store.updateProvider("openai", { ...moved, apiKey: "sk-other" }).hasKey, true);
  assert.equal(store.apiKey("openai"), "sk-other");
  assert.equal(store.updateProvider("openai", { ...openai, apiKey: "" }).hasKey, false);
  assert.equal(store.updateProvider("openai", moved).baseUrl, "http://192.168.1.99/v1", "without a key the URL may move freely");
});

test("the built-in provider lists whether GEMINI_API_KEY is set", () => {
  const { db } = llmStore();
  let key = "";
  const store = new LlmStore(db, undefined, { geminiConcurrency: 2, geminiHasKey: () => !!key });
  assert.equal(store.provider("gemini")!.hasKey, false);
  key = "AIza-x";
  store.createProvider(gpuBox); // any write drops the cache
  assert.equal(store.provider("gemini")!.hasKey, true);
});

test("a key sealed with another master key fails as unavailable, saying to enter it again", () => {
  const { db, store } = llmStore();
  store.createProvider({ ...gpuBox, apiKey: "sk-x" });
  const rotated = new LlmStore(db, randomBytes(32), { geminiConcurrency: 2 });
  assert.throws(() => rotated.apiKey("gpu-box"), (e: Error) => e instanceof LlmError && e.kind === "unavailable" && /can't be decrypted .*enter it again/.test(e.message));
});

// --- 1.3 Models -------------------------------------------------------------------------------------------

const qwen = { id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B" };

test("a model on a local provider, and one on the built-in provider", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  const m = store.createModel(qwen);
  assert.deepEqual([m.id, m.provider, m.name, m.label, m.everyone], ["qwen-14b", "gpu-box", "qwen3:14b", "Qwen 14B", false]);
  store.createModel({ id: "gemini-pro", provider: "gemini", name: "gemini-3.8-pro", label: "Gemini Pro", everyone: true });
  assert.deepEqual(store.models().map((x) => x.id), ["gemini-pro", "qwen-14b"]);
  assert.throws(() => store.createModel({ ...qwen, id: "other", provider: "nope" }), /unknown provider "nope"/);
  assert.throws(() => store.createModel(qwen), LlmExists);
  assert.throws(() => store.createModel({ ...qwen, id: "x", name: "" }), /model name/);
  assert.throws(() => store.updateModel("nope", qwen), LlmNotFound);
  assert.equal(store.updateModel("qwen-14b", { ...qwen, everyone: true }).everyone, true);
});

test("a model in use: removal names the roles and module tiers and counts the agents", () => {
  const { db, store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  store.setAssignments({ roles: { chat: "qwen-14b" }, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  db.exec(`INSERT INTO agents (name, description, instructions, enabled, startable, tools_json, budgets_json, created_at, updated_at, model) VALUES
    ('a', 'd', 'i', 1, 0, '[]', '{}', 't', 't', 'qwen-14b'), ('b', 'd', 'i', 1, 0, '[]', '{}', 't', 't', 'qwen-14b')`);
  assert.throws(() => store.removeModel("qwen-14b"), (e: Error) => e instanceof LlmInUse && e.message.includes("the chat role, brain's standard tier and 2 agents"));
  assert.ok(store.model("qwen-14b"));
  store.setAssignments({});
  db.exec("UPDATE agents SET model = NULL");
  store.removeModel("qwen-14b");
  assert.equal(store.model("qwen-14b"), undefined);
});

test("a provider with models can't be removed", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  assert.throws(() => store.removeProvider("gpu-box"), (e: Error) => e instanceof LlmInUse && /qwen-14b/.test(e.message));
  store.removeModel("qwen-14b");
  store.removeProvider("gpu-box");
  assert.equal(store.provider("gpu-box"), undefined);
});

test("allows: admins every stored model, members only those for everyone", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  store.createModel({ ...qwen, id: "shared", everyone: true });
  assert.deepEqual([store.allows("qwen-14b", "admin"), store.allows("qwen-14b", "member"), store.allows("shared", "member"), store.allows("nope", "admin")], [true, false, true, false]);
});

// --- 1.4 Assignments --------------------------------------------------------------------------------------

test("assignments are replaced as a whole and read back", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  store.createModel({ ...qwen, id: "small", name: "llama3.2:3b", label: "Llama 3B" });
  assert.deepEqual(store.assignments(), { roles: {}, modules: [] });
  const a = store.setAssignments({ roles: { standard: "qwen-14b", fast: "small", chat: null }, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  assert.deepEqual(a, { roles: { standard: "qwen-14b", fast: "small" }, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  store.setAssignments({ roles: { agent: "small" } });
  assert.deepEqual(store.assignments(), { roles: { agent: "small" }, modules: [] });
});

test("an unknown model is refused by name and the stored assignments stay", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  store.setAssignments({ roles: { standard: "qwen-14b" } });
  assert.throws(() => store.setAssignments({ roles: { chat: "nope" }, modules: [{ module: "brain", tier: "fast", model: "gone" }] }), (e: Error) => e instanceof LlmInputError && /nope, gone/.test(e.message));
  assert.deepEqual(store.assignments(), { roles: { standard: "qwen-14b" }, modules: [] });
});

test("assignment validation: unknown roles, bad tiers and duplicate overrides", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  store.createModel(qwen);
  assert.throws(() => store.setAssignments({ roles: { voice: "qwen-14b" } }), /unknown role "voice"/);
  assert.throws(() => store.setAssignments({ modules: [{ module: "brain", tier: "slow", model: "qwen-14b" }] }), /standard or fast/);
  assert.throws(() => store.setAssignments({ modules: [{ module: "brain", tier: "fast", model: "qwen-14b" }, { module: "brain", tier: "fast", model: "qwen-14b" }] }), /two fast overrides/);
});

test("the cache sees every write, and the returned assignments can't change the store", () => {
  const { store } = llmStore();
  store.createProvider(gpuBox);
  assert.equal(store.providers().length, 2);
  store.createModel(qwen);
  assert.equal(store.models().length, 1);
  store.updateModel("qwen-14b", { ...qwen, label: "Qwen" });
  assert.equal(store.model("qwen-14b")!.label, "Qwen");
  const a = store.assignments();
  a.roles.chat = "qwen-14b";
  assert.deepEqual(store.assignments().roles, {});
});
