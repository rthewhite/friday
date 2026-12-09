import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import AgentEditor from "../../src/pages/AgentEditor.vue";
import { button, fakeApi, field, flushPromises, routerAt, type ApiRoutes } from "./helpers.js";

const api = vi.hoisted(() => ({ impl: (async () => undefined) as (path: string, init?: object) => Promise<unknown> }));
vi.mock("../../src/composables/useApi.js", () => ({ api: (path: string, init?: object) => api.impl(path, init) }));

const created = { name: "weekly-review", description: "Sums up my week", instructions: "Read my calendar.", enabled: true, startable: false, tools: [], budgets: { maxToolCalls: 30, maxTokens: 200_000, maxMinutes: 10 }, unmatched: [], running: false };

async function editor(routes: ApiRoutes) {
  const fake = fakeApi({ "GET /api/agents/tools": { tools: [{ name: "calendar_list_events", owner: "calendar", description: "" }] }, ...routes });
  api.impl = fake.api;
  const router = await routerAt("/agents/new");
  const w = mount(AgentEditor, { props: { name: "new" }, global: { plugins: [router], stubs: { teleport: true } } });
  await flushPromises();
  return { w, router, calls: fake.calls };
}

async function fillNew(w: Awaited<ReturnType<typeof editor>>["w"]) {
  await field(w, "Name").setValue(" weekly-review ");
  await field(w, "Description").setValue("Sums up my week");
  await w.find("textarea").setValue("Read my calendar.");
}

describe("AgentEditor", () => {
  it("creates a new agent with the form's body and opens its page", async () => {
    const { w, router, calls } = await editor({ "POST /api/agents": created });
    expect(button(w, "Create").attributes("disabled")).toBeDefined();
    await fillNew(w);
    expect(button(w, "Create").attributes("disabled")).toBeUndefined();
    await button(w, "Create").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "POST")).toEqual({
      path: "/api/agents",
      method: "POST",
      json: { name: "weekly-review", description: "Sums up my week", instructions: "Read my calendar.", schedule: null, enabled: true, startable: false, tools: [], budgets: { maxToolCalls: 30, maxTokens: 200_000, maxMinutes: 10 }, model: null },
    });
    expect(router.currentRoute.value.path).toBe("/agents/weekly-review");
    // The new page's editor reads the notice from the history entry (memory history here).
    expect(router.options.history.state.notice).toBe("Saved");
  });

  it("shows the server's error when it refuses the agent, and stays on the new-agent page", async () => {
    const { w, router } = await editor({ "POST /api/agents": () => { throw new Error("an agent named weekly-review already exists"); } });
    await fillNew(w);
    await button(w, "Create").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("an agent named weekly-review already exists");
    expect(router.currentRoute.value.path).toBe("/agents/new");
    expect(button(w, "Create").attributes("disabled")).toBeUndefined();
  });
});

const agentModels = {
  models: [{ id: "small", label: "Llama 3B", provider: "gpu-box", providerLabel: "GPU box" }],
  default: { label: "gemini-flash-latest", provider: "gemini", model: "gemini-flash-latest" },
};

describe("AgentEditor: model (llm-providers)", () => {
  it("pick a model: Default names what it resolves to, and the chosen model is saved by id", async () => {
    const { w, calls } = await editor({ "GET /api/agents/models": agentModels, "POST /api/agents": { ...created, model: "small" } });
    const select = w.find('select[aria-label="Model"]');
    expect(select.findAll("option").map((o) => o.text())).toEqual(["Default (gemini-flash-latest)", "Llama 3B (GPU box)"]);
    await fillNew(w);
    await select.setValue("small");
    await button(w, "Create").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "POST")?.json).toMatchObject({ model: "small" });
  });

  it("without model settings the editor still works, with only Default", async () => {
    const { w } = await editor({});
    expect(w.find('select[aria-label="Model"]').findAll("option").map((o) => o.text())).toEqual(["Default"]);
  });

  it("a stored model the user may no longer pick stays selected, marked, instead of being cleared", async () => {
    const fake = fakeApi({
      "GET /api/agents/tools": { tools: [] },
      "GET /api/agents/models": agentModels,
      "GET /api/agents/weekly-review": { ...created, model: "qwen-14b", lastRun: null, nextRunAt: null, pendingActions: 0 },
      "GET /api/agents/weekly-review/runs": { runs: [] },
    });
    api.impl = fake.api;
    const router = await routerAt("/agents/weekly-review");
    const w = mount(AgentEditor, { props: { name: "weekly-review" }, global: { plugins: [router], stubs: { teleport: true } } });
    await flushPromises();
    const select = w.find('select[aria-label="Model"]');
    expect((select.element as HTMLSelectElement).value).toBe("qwen-14b");
    expect(w.text()).toContain("no longer available to you");
  });

  it("when the models can't be loaded, the agent's model isn't marked unavailable", async () => {
    const fake = fakeApi({
      "GET /api/agents/tools": { tools: [] },
      "GET /api/agents/models": () => { throw new Error("503 model settings are not available"); },
      "GET /api/agents/weekly-review": { ...created, model: "qwen-14b", lastRun: null, nextRunAt: null, pendingActions: 0 },
      "GET /api/agents/weekly-review/runs": { runs: [] },
    });
    api.impl = fake.api;
    const router = await routerAt("/agents/weekly-review");
    const w = mount(AgentEditor, { props: { name: "weekly-review" }, global: { plugins: [router], stubs: { teleport: true } } });
    await flushPromises();
    expect(w.text()).not.toContain("no longer available to you");
  });

  it("a run's estimated tokens are marked with ~", async () => {
    const run = { id: "r1", agent: "weekly-review", trigger: "portal", request: null, startedAt: "2026-12-09T10:00:00Z", endedAt: "2026-12-09T10:01:00Z", outcome: "ok", error: null, summary: "Done", toolCalls: 1, tokens: 1234, tokensEstimated: true, conversationId: null };
    const fake = fakeApi({
      "GET /api/agents/tools": { tools: [] },
      "GET /api/agents/models": agentModels,
      "GET /api/agents/weekly-review": { ...created, lastRun: run, nextRunAt: null, pendingActions: 0 },
      "GET /api/agents/weekly-review/runs": { runs: [run] },
      "GET /api/agents/runs/r1": { ...run, actions: [] },
    });
    api.impl = fake.api;
    const router = await routerAt("/agents/weekly-review");
    const w = mount(AgentEditor, { props: { name: "weekly-review" }, global: { plugins: [router], stubs: { teleport: true } } });
    await flushPromises();
    await w.findAll("tr").find((r) => r.text().includes("Done"))!.trigger("click");
    await flushPromises();
    const tokens = w.findAll("dt").find((d) => d.text() === "Tokens")!.element.nextElementSibling!.textContent!;
    expect(tokens).toMatch(/^~1,234 of 200,000$/);
  });
});
