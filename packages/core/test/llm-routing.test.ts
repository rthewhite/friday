/** LlmService on a provider pool and a resolver (llm-providers): each call goes to its own model and provider. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { LlmError } from "@friday/sdk";
import { ProviderPool } from "../src/llm/pool.js";
import { envModels, ModelResolver } from "../src/llm/resolver.js";
import { LlmService, TEST_TIMEOUT_MS } from "../src/llm/service.js";
import { ProviderError, type ChatModel, type ChatRequest, type ModelEnd } from "../src/llm/types.js";
import { llmStore } from "./llm-fixture.js";

const usage = { inputTokens: 5, outputTokens: 2, thoughtTokens: 0 };
const end = (text: string, model: string): ModelEnd => ({ finish: "stop", model, usage, message: { role: "assistant", text } });

/** A ChatModel that records requests and answers through `answer` (by default with its name). */
function fakeModel(name: string, answer?: (req: ChatRequest, signal?: AbortSignal) => Promise<ModelEnd>) {
  const requests: ChatRequest[] = [];
  const model: ChatModel = {
    async generate(req, opts = {}) {
      requests.push(req);
      return answer ? answer(req, opts.signal) : end(`from ${name}`, req.model);
    },
    stream(req, opts = {}) {
      requests.push(req);
      return (async function* () {
        const r = answer ? await answer(req, opts.signal) : end(`from ${name}`, req.model);
        yield { kind: "text" as const, text: r.message.text ?? "" };
        return r;
      })();
    },
  };
  return { model, requests };
}

const hang = (_req: ChatRequest, signal?: AbortSignal) => new Promise<ModelEnd>((_r, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));

function setup(local: ReturnType<typeof fakeModel> = fakeModel("gpu-box")) {
  const { store } = llmStore();
  store.createProvider({ id: "gpu-box", label: "GPU box", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 });
  store.createModel({ id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B" });
  const gemini = fakeModel("gemini");
  const pool = new ProviderPool({ store, gemini: { model: gemini.model, concurrency: 2 }, adapterFor: () => local.model });
  const resolver = new ModelResolver(store, envModels({ FRIDAY_TEXT_MODEL: "gemini-flash-latest" }));
  const lines: string[] = [];
  const llm = new LlmService({
    pool,
    resolve: (slot) => resolver.resolve(slot),
    timeoutMs: 1000,
    retryDelaysMs: [1, 1],
    log: { log: (l: string) => lines.push(l), warn: (l: string) => lines.push(l) },
  });
  return { store, llm, gemini, local, lines };
}

test("a module on its own model: the brain's standard call goes to gpu-box and names qwen3:14b", async () => {
  const t = setup();
  t.store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  const r = await t.llm.forOwner("brain").generate({ prompt: "p" });
  assert.deepEqual([r.text, r.model], ["from gpu-box", "qwen3:14b"]);
  assert.equal(t.local.requests[0].model, "qwen3:14b");
  assert.match(t.lines[0], /^llm: \[brain\] gpu-box\/qwen3:14b ok in=5 out=2 /);

  const other = await t.llm.forOwner("travel").generate({ prompt: "p" });
  assert.deepEqual([other.text, other.model], ["from gemini", "gemini-flash-latest"]);
  assert.match(t.lines[1], /^llm: \[travel\] gemini-flash-latest ok /, "built-in log lines keep their form");
});

test("providers don't wait for each other: a held gpu-box slot doesn't delay a chat call on Gemini", async () => {
  const t = setup(fakeModel("gpu-box", hang));
  t.store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  const ac = new AbortController();
  const brain = t.llm.forOwner("brain").generate({ prompt: "p", signal: ac.signal }).catch((e) => e);
  await new Promise((r) => setImmediate(r));
  const chat = await t.llm.streamCall("chat", { target: t.llm.resolve({ kind: "chat" }), messages: [{ role: "user", text: "hi" }] }, () => {});
  assert.equal(chat.message.text, "from gemini");
  ac.abort();
  assert.equal(((await brain) as LlmError).kind, "cancelled");
});

test("a held gpu-box slot does make the next gpu-box call wait (concurrency 1)", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const t = setup(fakeModel("gpu-box", async (req) => (calls++, await gate, end("done", req.model))));
  t.store.setAssignments({ roles: { standard: "qwen-14b" } });
  const first = t.llm.forOwner("a").generate({ prompt: "1" });
  const second = t.llm.forOwner("b").generate({ prompt: "2" });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});

test("local server off: unavailable after the retries, and nothing goes to Gemini", async () => {
  const t = setup(fakeModel("gpu-box", async () => { throw new ProviderError("transient", "network", "connect ECONNREFUSED 192.168.1.90:11434"); }));
  t.store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  await assert.rejects(t.llm.forOwner("brain").generate({ prompt: "p" }), (e) => e instanceof LlmError && e.kind === "unavailable" && /ECONNREFUSED/.test(e.message));
  assert.equal(t.local.requests.length, 3);
  assert.equal(t.gemini.requests.length, 0);
  assert.match(t.lines[0], /^llm: \[brain\] gpu-box\/qwen3:14b unavailable: .*\(3 attempts: network wait/);
});

test("a local model without usage: the log names gpu-box/qwen3:14b and marks the counts estimated", async () => {
  const t = setup(fakeModel("gpu-box", async (req) => ({ finish: "stop", model: req.model, message: { role: "assistant", text: "z".repeat(40) } })));
  t.store.setAssignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
  const r = await t.llm.forOwner("brain").generate({ system: "s".repeat(100), prompt: "p".repeat(300) });
  assert.deepEqual(r.usage, { inputTokens: 100, outputTokens: 10, thoughtTokens: 0 });
  assert.match(t.lines[0], /^llm: \[brain\] gpu-box\/qwen3:14b ok in=~100 out=~10 /);
});

const qwen = { provider: "gpu-box", model: "qwen3:14b", modelId: "qwen-14b", label: "Qwen 14B" };

test("a model test: one short call, logged under models:test, answering with the model, duration and usage", async () => {
  const t = setup();
  const r = await t.llm.test(qwen);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && [r.model, r.usage, r.estimated, typeof r.durationMs], ["qwen3:14b", usage, false, "number"]);
  assert.equal(t.local.requests[0].maxOutputTokens, 16);
  assert.match(t.lines[0], /^llm: \[models:test\] gpu-box\/qwen3:14b ok /);
});

test("a model test of an unreachable server answers with the error instead of rejecting", async () => {
  const t = setup(fakeModel("gpu-box", async () => { throw new ProviderError("transient", "network", "connect ECONNREFUSED"); }));
  const r = await t.llm.test(qwen);
  assert.deepEqual(r, { ok: false, kind: "unavailable", message: "model unreachable: connect ECONNREFUSED" });
});

test("a model test makes one attempt only, with a short limit, and stops when its caller goes away", async () => {
  const t = setup(fakeModel("gpu-box", async () => { throw new ProviderError("transient", "503", "busy"); }));
  const r = await t.llm.test(qwen);
  assert.deepEqual([r.ok, t.local.requests.length], [false, 1], "a 503 is not retried");
  assert.match(t.lines[0], /\(1 attempt: 503\)$/);

  const slow = setup(fakeModel("gpu-box", hang));
  const ac = new AbortController();
  const pending = slow.llm.test(qwen, ac.signal);
  await new Promise((r) => setImmediate(r));
  ac.abort();
  assert.deepEqual(await pending, { ok: false, kind: "cancelled", message: "text generation was cancelled" });
  // The slot is free again: gpu-box (concurrency 1) takes the next call at once.
  slow.store.setAssignments({ roles: { standard: "qwen-14b" } });
  const next = slow.llm.forOwner("brain").generate({ prompt: "p", timeoutMs: 20 }).catch((e) => e);
  assert.match(String((await next).message), /timed out after 20 ms/, "it reached the model instead of waiting for the slot");
  assert.equal(TEST_TIMEOUT_MS, 30_000);
});

test("a model test takes a slot of its provider like any other call", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const t = setup(fakeModel("gpu-box", async (req) => (calls++, await gate, end("OK", req.model))));
  t.store.setAssignments({ roles: { standard: "qwen-14b" } });
  const busy = t.llm.forOwner("brain").generate({ prompt: "p" });
  const tested = t.llm.test(qwen);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1, "the test waits for the brain's call");
  release();
  await busy;
  assert.equal((await tested).ok, true);
  assert.equal(calls, 2);
});

test("a stream call on a stored provider's target names it in the log", async () => {
  const t = setup();
  t.store.setAssignments({ roles: { chat: "qwen-14b" } });
  const target = t.llm.resolve({ kind: "chat" });
  await t.llm.streamCall("chat", { target, messages: [{ role: "user", text: "hi" }] }, () => {});
  assert.equal(t.local.requests[0].model, "qwen3:14b");
  assert.match(t.lines[0], /^llm: \[chat\] gpu-box\/qwen3:14b ok /);
});
