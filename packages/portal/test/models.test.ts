/** Settings > Models helpers (llm-providers). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { assignmentsBody, assignmentsDraft, canSaveModel, canSaveProvider, defaultLabel, modelBody, providerBody, providerDraft, testSummary, type AssignmentsView } from "../src/lib/models.js";

const gpu = { id: "gpu-box", label: "GPU box", kind: "openai" as const, baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1, hasKey: true, builtin: false };

test("a provider's key is sent only when typed, or as empty to remove it", () => {
  const d = providerDraft(gpu);
  assert.deepEqual(providerBody(d), { id: "gpu-box", label: "GPU box", kind: "openai", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 });
  assert.equal(providerBody({ ...d, apiKey: " sk-new " }).apiKey, "sk-new");
  assert.equal(providerBody({ ...d, removeKey: true }).apiKey, "");
  assert.equal(providerBody({ ...d, apiKey: "sk-new", removeKey: true }).apiKey, "sk-new", "a typed key wins");
});

test("a provider can be saved with an id, a label, an http(s) URL and a concurrency of 1 to 16", () => {
  const d = providerDraft(gpu);
  assert.equal(canSaveProvider(d), true);
  assert.equal(canSaveProvider({ ...d, baseUrl: "192.168.1.90" }), false);
  assert.equal(canSaveProvider({ ...d, label: " " }), false);
  assert.equal(canSaveProvider({ ...d, concurrency: 17 }), false);
});

test("a model body trims its fields", () => {
  const m = { id: " qwen-14b ", provider: "gpu-box", name: " qwen3:14b ", label: " Qwen 14B ", everyone: true };
  assert.deepEqual(modelBody(m), { id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B", everyone: true });
  assert.equal(canSaveModel(m), true);
  assert.equal(canSaveModel({ ...m, name: "" }), false);
});

const view: AssignmentsView = {
  roles: {
    standard: { default: { provider: "gemini", model: "gemini-flash-latest", label: "gemini-flash-latest" } },
    fast: { default: { provider: "gemini", model: "gemini-flash-latest", label: "gemini-flash-latest" } },
    chat: { model: "qwen-14b", default: { provider: "gemini", model: "gemini-3.8-pro", label: "gemini-3.8-pro" } },
    agent: { default: { provider: "gemini", model: "gemini-flash-latest", label: "gemini-flash-latest" } },
  },
  modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }],
  moduleIds: ["brain", "travel"],
};

test("assignments: Default roles are left out, incomplete override rows dropped", () => {
  const d = assignmentsDraft(view);
  assert.deepEqual(d.roles, { standard: "", fast: "", chat: "qwen-14b", agent: "" });
  d.modules.push({ module: "travel", tier: "fast", model: "" });
  assert.deepEqual(assignmentsBody(d), { roles: { chat: "qwen-14b" }, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
});

test("a default names its model, and its provider when that isn't Gemini", () => {
  assert.equal(defaultLabel(view.roles.chat.default), "Default (gemini-3.8-pro)");
  assert.equal(defaultLabel({ provider: "gpu-box", model: "qwen3:14b", label: "Qwen" }), "Default (gpu-box/qwen3:14b)");
});

test("a test result in one line", () => {
  assert.equal(testSummary({ ok: true, model: "qwen3:14b", durationMs: 1234, usage: { inputTokens: 9, outputTokens: 1 }, estimated: false }), "OK in 1.2 s, 9 in / 1 out");
  assert.equal(testSummary({ ok: true, model: "m", durationMs: 500, usage: { inputTokens: 9, outputTokens: 1 }, estimated: true }), "OK in 0.5 s, ~9 in / ~1 out");
  assert.equal(testSummary({ ok: false, kind: "unavailable", message: "model unreachable: connect ECONNREFUSED" }), "unavailable: model unreachable: connect ECONNREFUSED");
});
