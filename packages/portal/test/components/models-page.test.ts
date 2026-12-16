import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import ModelsPage from "../../src/pages/settings/ModelsPage.vue";
import { button, fakeApi, field, flushPromises, routerAt, type ApiRoutes } from "./helpers.js";

const api = vi.hoisted(() => ({ impl: (async () => undefined) as (path: string, init?: object) => Promise<unknown> }));
vi.mock("../../src/composables/useApi.js", () => ({ api: (path: string, init?: object) => api.impl(path, init) }));

const gemini = { id: "gemini", label: "Gemini", kind: "gemini", concurrency: 2, hasKey: true, builtin: true };
const gpu = { id: "gpu-box", label: "GPU box", kind: "openai", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1, hasKey: true, builtin: false };
const qwen = { id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B", everyone: false };
const flash = { provider: "gemini", model: "gemini-flash-latest", label: "gemini-flash-latest" };
const assignments = (o: object = {}) => ({
  roles: { standard: { default: flash }, fast: { default: flash }, chat: { default: flash }, agent: { default: flash } },
  modules: [],
  moduleIds: ["brain", "travel"],
  ...o,
});

async function page(routes: ApiRoutes = {}) {
  const fake = fakeApi({
    "GET /api/llm/providers": { keysEnabled: true, providers: [gemini, gpu] },
    "GET /api/llm/models": { models: [qwen] },
    "GET /api/llm/assignments": assignments(),
    ...routes,
  });
  api.impl = fake.api;
  const router = await routerAt("/settings/models");
  const w = mount(ModelsPage, { global: { plugins: [router], stubs: { teleport: true } } });
  await flushPromises();
  return { w, calls: fake.calls };
}

const rowOf = (w: ReturnType<typeof mount>, text: string) => w.findAll("tr").find((r) => r.text().includes(text))!;

describe("ModelsPage: providers", () => {
  it("lists the built-in Gemini provider and the stored ones, with whether a key is set", async () => {
    const { w } = await page();
    expect(rowOf(w, "Gemini").text()).toContain("built in");
    expect(rowOf(w, "GPU box").text()).toContain("http://192.168.1.90:11434/v1");
    expect(rowOf(w, "GPU box").text()).toContain("set");
  });

  it("saving a provider sends the key only when one was typed", async () => {
    const { w, calls } = await page({ "PUT /api/llm/providers/gpu-box": { ...gpu, label: "GPU box (attic)" } });
    await rowOf(w, "GPU box").trigger("click");
    await field(w, "Label").setValue("GPU box (attic)");
    await button(w, "Save").trigger("click");
    await flushPromises();
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.json).toEqual({ id: "gpu-box", label: "GPU box (attic)", kind: "openai", baseUrl: "http://192.168.1.90:11434/v1", concurrency: 1 });

    await rowOf(w, "GPU box").trigger("click");
    await field(w, "API key").setValue("sk-new");
    await button(w, "Save").trigger("click");
    await flushPromises();
    expect(calls.filter((c) => c.method === "PUT").at(-1)!.json).toMatchObject({ apiKey: "sk-new" });
  });

  it("the built-in provider opens no editor", async () => {
    const { w } = await page();
    await rowOf(w, "Gemini").trigger("click");
    expect(w.find("[role=dialog]").exists()).toBe(false);
  });

  it("a refused save keeps the drawer open with the API's message", async () => {
    const { w } = await page({ "POST /api/llm/providers": () => { throw new Error('provider "gpu-box" already exists'); } });
    await button(w, "New provider").trigger("click");
    await field(w, "Id").setValue("gpu-box");
    await field(w, "Label").setValue("Again");
    await field(w, "Base URL").setValue("http://x:1/v1");
    await button(w, "Save").trigger("click");
    await flushPromises();
    expect(w.find("[role=dialog]").text()).toContain('provider "gpu-box" already exists');
  });
});

describe("ModelsPage: models", () => {
  it("the Everyone checkbox saves at once", async () => {
    const { w, calls } = await page({ "PUT /api/llm/models/qwen-14b": { ...qwen, everyone: true } });
    await w.find('input[aria-label="Everyone may use Qwen 14B"]').setValue(true);
    await flushPromises();
    expect(calls.find((c) => c.method === "PUT")?.json).toEqual({ id: "qwen-14b", provider: "gpu-box", name: "qwen3:14b", label: "Qwen 14B", everyone: true });
  });

  it("a refused Everyone save puts the checkbox back and shows why", async () => {
    const { w } = await page({ "PUT /api/llm/models/qwen-14b": () => { throw new Error("unknown provider \"gpu-box\""); } });
    const box = w.find('input[aria-label="Everyone may use Qwen 14B"]');
    await box.setValue(true);
    await flushPromises();
    expect((box.element as HTMLInputElement).checked).toBe(false);
    expect(w.text()).toContain('unknown provider "gpu-box"');
  });

  it("Test shows the result in the row, for a working and an unreachable model", async () => {
    let ok = true;
    const { w } = await page({
      "POST /api/llm/models/qwen-14b/test": () => (ok ? { ok: true, model: "qwen3:14b", durationMs: 800, usage: { inputTokens: 9, outputTokens: 1 }, estimated: true } : { ok: false, kind: "unavailable", message: "model unreachable: connect ECONNREFUSED" }),
    });
    await button(w, "Test").trigger("click");
    await flushPromises();
    expect(w.find("[data-test-result]").text()).toBe("OK in 0.8 s, ~9 in / ~1 out");
    ok = false;
    await button(w, "Test").trigger("click");
    await flushPromises();
    expect(w.find("[data-test-result]").text()).toBe("unavailable: model unreachable: connect ECONNREFUSED");
  });

  it("a refused removal shows the API's message", async () => {
    const { w } = await page({ "DELETE /api/llm/models/qwen-14b": () => { throw new Error("model \"qwen-14b\" is in use by brain's standard tier; assign another model first"); } });
    await rowOf(w, "Qwen 14B").trigger("click");
    await button(w, "Remove").trigger("click");
    await button(w, "Confirm remove").trigger("click");
    await flushPromises();
    expect(w.find("[role=dialog]").text()).toContain("in use by brain's standard tier");
  });
});

describe("ModelsPage: assignments", () => {
  it("default named: an unassigned role shows the environment model it resolves to", async () => {
    const { w } = await page();
    const chat = w.find('select[aria-label="Chat"]');
    expect(chat.findAll("option")[0].text()).toBe("Default (gemini-flash-latest)");
    expect((chat.element as HTMLSelectElement).value).toBe("");
  });

  it("put the brain on the local model: add an override and save it with one PUT", async () => {
    const saved = assignments({ modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
    const { w, calls } = await page({ "PUT /api/llm/assignments": saved });
    await button(w, "Add").trigger("click");
    const row = w.find("[data-override]");
    await row.find('select[aria-label="Module"]').setValue("brain");
    await row.find('select[aria-label="Tier"]').setValue("standard");
    await row.find('select[aria-label="Model"]').setValue("qwen-14b");
    await button(w, "Save assignments").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PUT")?.json).toEqual({ roles: {}, modules: [{ module: "brain", tier: "standard", model: "qwen-14b" }] });
    expect(w.findAll("[data-override]")).toHaveLength(1);
    expect(w.text()).toContain("Assignments saved");
  });

  it("a role assigned to a model is sent by its id", async () => {
    const { w, calls } = await page({ "PUT /api/llm/assignments": assignments({ roles: { ...assignments().roles, agent: { model: "qwen-14b", default: flash } } }) });
    await w.find('select[aria-label="Agents"]').setValue("qwen-14b");
    await button(w, "Save assignments").trigger("click");
    await flushPromises();
    expect(calls.find((c) => c.method === "PUT")?.json).toEqual({ roles: { agent: "qwen-14b" }, modules: [] });
  });
});
