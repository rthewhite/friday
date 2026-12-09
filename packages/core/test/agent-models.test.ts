/** An agent's own model (llm-providers): checked against its creator, resolved once per run, never a fallback. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAgentModel } from "../src/agents/models.js";
import { AgentInputError, parseAgent } from "../src/agents/definition.js";
import { ProviderPool } from "../src/llm/pool.js";
import { envModels, ModelResolver } from "../src/llm/resolver.js";
import { LlmService } from "../src/llm/service.js";
import { ProviderError, type ChatModel, type ChatRequest, type ModelEnd } from "../src/llm/types.js";
import { agentHarness, quiet } from "./agent-harness.js";
import { call, text } from "./fake-stream.js";
import { llmStore } from "./llm-fixture.js";

function models() {
  const { store } = llmStore();
  store.createProvider({ id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1" });
  store.createModel({ id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B" });
  store.createModel({ id: "small", provider: "gpu-box", name: "llama3.2:3b", label: "Llama 3B", everyone: true });
  return { store, resolver: new ModelResolver(store, envModels({ FRIDAY_TEXT_MODEL: "gemini-flash-latest" })) };
}

const USERS = "INSERT INTO users (id, issuer, subject, name, role, first_login_at, last_login_at) VALUES ('u1', 'i', 's1', 'Raymond', 'admin', 't', 't'), ('u2', 'i', 's2', 'Sanne', 'member', 't', 't')";
const roles: Record<string, "admin" | "member"> = { u1: "admin", u2: "member" };

async function started(r: ReturnType<ReturnType<typeof agentHarness>["runtime"]["start"]>) {
  if (!r.ok) throw new Error(`not started: ${r.reason}`);
  return r.done;
}

test("models and tools are reserved names, and a model must look like a model id", () => {
  for (const name of ["tools", "models"]) assert.throws(() => parseAgent({ name, description: "d", instructions: "i" }), AgentInputError);
  assert.throws(() => parseAgent({ name: "a", description: "d", instructions: "i", model: "Qwen 14B" }), /model must be the id of a stored model/);
  assert.equal(parseAgent({ name: "a", description: "d", instructions: "i", model: "qwen-14b" }).model, "qwen-14b");
  assert.equal(parseAgent({ name: "a", description: "d", instructions: "i", model: "" }).model, undefined);
});

test("a member picks an admin-only model: refused; an admin may; a shared model is fine for both", () => {
  const { store } = models();
  const sanne = { name: "Sanne", role: "member" as const };
  assert.equal(checkAgentModel(store, { model: "qwen-14b" }, sanne), 'model "qwen-14b" is not available to Sanne');
  assert.equal(checkAgentModel(store, { model: "qwen-14b" }, { name: "Raymond", role: "admin" }), undefined);
  assert.equal(checkAgentModel(store, { model: "small" }, sanne), undefined);
  assert.equal(checkAgentModel(store, { model: "gone" }, sanne), 'model "gone" does not exist');
  assert.equal(checkAgentModel(store, {}, sanne), undefined);
});

test("a model is no longer shared: the member's run fails before any model call", async () => {
  const m = models();
  const t = agentHarness([{ chunks: [text("never")] }], { resolve: (s) => m.resolver.resolve(s), models: m.store, roleOf: (id) => roles[id] });
  t.db.exec(USERS);
  t.define({ model: "small" }, "u2");
  m.store.updateModel("small", { provider: "gpu-box", name: "llama3.2:3b", label: "Llama 3B", everyone: false });
  const run = await started(t.runtime.start("weekly-review", "schedule"));
  assert.deepEqual([run.outcome, run.error], ["failed", 'invalid definition: model "small" is not available to Sanne']);
  assert.equal(t.stream.requests.length, 0);
});

test("an agent on a local model runs every call there; agents without one use the agent assignment", async () => {
  const m = models();
  m.store.setAssignments({ roles: { agent: "small" } });
  const t = agentHarness([{ chunks: [call("calendar_list_events")] }, { chunks: [text("Done.")] }], { resolve: (s) => m.resolver.resolve(s), models: m.store, roleOf: (id) => roles[id] });
  t.db.exec(USERS);
  t.tool("calendar_list_events");
  t.define({ name: "security-sweep", model: "qwen-14b", tools: [{ pattern: "calendar_*", mode: "auto" }] }, "u1");
  t.define({}, "u1");
  assert.equal((await started(t.runtime.start("security-sweep", "portal"))).outcome, "ok");
  assert.deepEqual(t.stream.requests.map((r) => `${r.target?.provider}/${r.target?.model}`), ["gpu-box/qwen3:14b", "gpu-box/qwen3:14b"]);
  await started(t.runtime.start("weekly-review", "portal"));
  assert.equal(t.stream.requests.at(-1)!.target?.model, "llama3.2:3b");
});

/** A real LlmService on a pool whose gpu-box adapter is `local`, and a Gemini adapter that must not be called. */
function service(m: ReturnType<typeof models>, local: ChatModel) {
  const geminiCalls: ChatRequest[] = [];
  const gemini: ChatModel = {
    generate: async (req) => { geminiCalls.push(req); throw new Error("not Gemini"); },
    stream: (req) => { geminiCalls.push(req); throw new Error("not Gemini"); },
  };
  const pool = new ProviderPool({ store: m.store, gemini: { model: gemini, concurrency: 2 }, adapterFor: () => local });
  const llm = new LlmService({ pool, resolve: (s) => m.resolver.resolve(s), timeoutMs: 1000, retryDelaysMs: [1, 1], log: quiet });
  return { llm, geminiCalls };
}

test("the local server is off: the run fails unavailable, and no call goes to another model", async () => {
  const m = models();
  const down: ChatModel = {
    generate: async () => { throw new ProviderError("transient", "network", "connect ECONNREFUSED 192.168.1.90:11434"); },
    stream: () => (async function* () { throw new ProviderError("transient", "network", "connect ECONNREFUSED 192.168.1.90:11434"); })(),
  };
  const s = service(m, down);
  const t = agentHarness([], { llm: s.llm, resolve: (x) => m.resolver.resolve(x), models: m.store, roleOf: (id) => roles[id] });
  t.db.exec(USERS);
  t.define({ model: "qwen-14b" }, "u1");
  const run = await started(t.runtime.start("weekly-review", "portal"));
  assert.equal(run.outcome, "failed");
  assert.match(run.error!, /^unavailable: model unreachable: connect ECONNREFUSED/);
  assert.equal(s.geminiCalls.length, 0);
});

test("tokens on a server without usage: estimated tokens count toward maxTokens, and the run says they were estimated", async () => {
  const m = models();
  let round = 0;
  const noUsage: ChatModel = {
    generate: async () => { throw new Error("unused"); },
    stream: (req) =>
      (async function* () {
        round++;
        const c = { id: `c${round}`, name: "big_read", args: {} };
        yield { kind: "call" as const, call: c };
        return { finish: "stop", model: req.model, message: { role: "assistant", toolCalls: [c] } } satisfies ModelEnd;
      })(),
  };
  const s = service(m, noUsage);
  const t = agentHarness([], { llm: s.llm, resolve: (x) => m.resolver.resolve(x), models: m.store, roleOf: (id) => roles[id] });
  t.db.exec(USERS);
  t.tool("big_read", () => ({ data: "x".repeat(50_000) }));
  t.define({ model: "qwen-14b", tools: [{ pattern: "big_read", mode: "auto" }], budgets: { maxTokens: 10_000 } }, "u1");
  const run = await started(t.runtime.start("weekly-review", "portal"));
  assert.equal(run.outcome, "budget_exceeded");
  assert.match(run.summary!, /token budget \(10000\)/);
  assert.ok(run.tokens > 10_000, String(run.tokens));
  assert.equal(run.tokensEstimated, true);
  assert.equal(t.runs.get(run.id)!.tokensEstimated, true);
});
