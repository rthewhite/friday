/** ModelResolver (llm-providers): the order a call's model is resolved in. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { LlmError } from "@friday/sdk";
import { envModels, ModelResolver } from "../src/llm/resolver.js";
import { llmStore } from "./llm-fixture.js";

function setup(env: Record<string, string> = { FRIDAY_TEXT_MODEL: "gemini-flash-latest" }) {
  const { store } = llmStore();
  store.createProvider({ id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1" });
  store.createModel({ id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B" });
  store.createModel({ id: "small", provider: "gpu-box", name: "llama3.2:3b", label: "Llama 3B" });
  store.createModel({ id: "gemini-pro", provider: "gemini", name: "gemini-3.8-pro", label: "Gemini Pro" });
  return { store, resolver: new ModelResolver(store, envModels(env)) };
}

const at = (t: { provider: string; model: string }) => `${t.provider}/${t.model}`;

test("nothing assigned: ctx.llm, chat and agents run on FRIDAY_TEXT_MODEL through Gemini", () => {
  const { resolver } = setup();
  for (const slot of [{ kind: "tier", module: "brain", tier: "standard" }, { kind: "tier", module: "brain", tier: "fast" }, { kind: "chat" }, { kind: "agent" }] as const) {
    assert.deepEqual(resolver.resolve(slot), { provider: "gemini", model: "gemini-flash-latest", label: "gemini-flash-latest" });
  }
});

test("the brain on a local model; another module stays on FRIDAY_TEXT_MODEL", () => {
  const { store, resolver } = setup();
  store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  assert.deepEqual(resolver.resolve({ kind: "tier", module: "brain", tier: "standard" }), { provider: "gpu-box", model: "qwen3:14b", modelId: "qwen-14b", label: "Qwen 14B" });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "travel", tier: "standard" })), "gemini/gemini-flash-latest");
});

test("fast follows standard when neither the fast role nor FRIDAY_TEXT_MODEL_FAST is set", () => {
  const { store, resolver } = setup();
  store.setAssignments({ roles: { standard: "qwen-14b" } });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "any", tier: "fast" })), "gpu-box/qwen3:14b");
  // A module's own standard model also carries over to its fast tier.
  store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "small" }] });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "brain", tier: "fast" })), "gpu-box/llama3.2:3b");
});

test("fast: the module's own, then the fast role, then FRIDAY_TEXT_MODEL_FAST, then standard", () => {
  const { store, resolver } = setup({ FRIDAY_TEXT_MODEL: "flash", FRIDAY_TEXT_MODEL_FAST: "flash-lite" });
  store.setAssignments({ roles: { standard: "qwen-14b" } });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "brain", tier: "fast" })), "gemini/flash-lite", "the environment's fast model comes before standard");
  store.setAssignments({ roles: { standard: "qwen-14b", fast: "small" } });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "brain", tier: "fast" })), "gpu-box/llama3.2:3b");
  store.setAssignments({ roles: { fast: "small" }, modules: [{ module: "brain", tier: "fast", model: "gemini-pro" }] });
  assert.equal(at(resolver.resolve({ kind: "tier", module: "brain", tier: "fast" })), "gemini/gemini-3.8-pro");
});

test("chat: the chat role, then FRIDAY_CHAT_MODEL, then FRIDAY_TEXT_MODEL", () => {
  assert.equal(at(setup({ FRIDAY_TEXT_MODEL: "flash" }).resolver.resolve({ kind: "chat" })), "gemini/flash");
  const { store, resolver } = setup({ FRIDAY_TEXT_MODEL: "flash", FRIDAY_CHAT_MODEL: "pro" });
  assert.equal(at(resolver.resolve({ kind: "chat" })), "gemini/pro");
  store.setAssignments({ roles: { chat: "qwen-14b" } });
  assert.equal(at(resolver.resolve({ kind: "chat" })), "gpu-box/qwen3:14b");
});

test("agents: their own model, then the agent role, then FRIDAY_TEXT_MODEL", () => {
  const { store, resolver } = setup();
  assert.equal(at(resolver.resolve({ kind: "agent" })), "gemini/gemini-flash-latest");
  store.setAssignments({ roles: { agent: "small" } });
  assert.equal(at(resolver.resolve({ kind: "agent" })), "gpu-box/llama3.2:3b");
  assert.equal(at(resolver.resolve({ kind: "agent", agentModel: "qwen-14b" })), "gpu-box/qwen3:14b");
  assert.throws(() => resolver.resolve({ kind: "agent", agentModel: "gone" }), (e) => e instanceof LlmError && e.kind === "unavailable" && /"gone" no longer exists/.test(e.message));
});

test("assignment changed: the next resolve uses it, without a new resolver", () => {
  const { store, resolver } = setup();
  assert.equal(at(resolver.resolve({ kind: "chat" })), "gemini/gemini-flash-latest");
  store.setAssignments({ roles: { chat: "gemini-pro" } });
  assert.equal(at(resolver.resolve({ kind: "chat" })), "gemini/gemini-3.8-pro");
});

test("defaults name what each role resolves to from the environment", () => {
  const { resolver } = setup({ FRIDAY_TEXT_MODEL: "flash", FRIDAY_CHAT_MODEL: "pro" });
  const d = resolver.defaults();
  assert.deepEqual([d.standard.model, d.fast.model, d.chat.model, d.agent.model], ["flash", "flash", "pro", "flash"]);
});

test("the fast default follows the standard assignment, as fast calls do, unless FRIDAY_TEXT_MODEL_FAST is set", () => {
  const { store, resolver } = setup({ FRIDAY_TEXT_MODEL: "flash" });
  store.setAssignments({ roles: { standard: "qwen-14b" } });
  assert.deepEqual(at(resolver.defaults().fast), at(resolver.resolve({ kind: "tier", module: "any", tier: "fast" })));
  assert.equal(at(resolver.defaults().fast), "gpu-box/qwen3:14b");
  const withFast = setup({ FRIDAY_TEXT_MODEL: "flash", FRIDAY_TEXT_MODEL_FAST: "flash-lite" });
  withFast.store.setAssignments({ roles: { standard: "qwen-14b" } });
  assert.equal(at(withFast.resolver.defaults().fast), "gemini/flash-lite");
});

test("the environment defaults are config.ts's", () => {
  assert.deepEqual(envModels({}), { text: "gemini-flash-latest" });
  assert.deepEqual(envModels({ FRIDAY_TEXT_MODEL: "a", FRIDAY_TEXT_MODEL_FAST: "b", FRIDAY_CHAT_MODEL: "c" }), { text: "a", fast: "b", chat: "c" });
});
