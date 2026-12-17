import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createSemaphoreModule } from "../src/index.js";
import { fakeSemaphore } from "./fake-semaphore.js";
import { household } from "./fixtures.js";

const READ = ["semaphore_list_templates", "semaphore_list_tasks", "semaphore_task_status", "semaphore_task_output"];
const TOOLS = [...READ, "semaphore_run_task", "semaphore_confirm_run", "semaphore_start_task"];

async function host(s = fakeSemaphore(household()), extra: Parameters<typeof createTestHost>[1] = {}) {
  return createTestHost(createSemaphoreModule({ fetch: s.fetch }), { env: s.env, ...extra });
}

test("reading is on every channel, preview + confirm on voice and chat, the direct start for agents only; not owner-only", async () => {
  const sanne = { id: "sanne", name: "Sanne", role: "member" as const };
  const h = await host(undefined, { user: sanne, owner: { id: "raymond", name: "Raymond" } });
  assert.deepEqual([...h.tools].sort(), [...TOOLS].sort());
  const offered = (channel: "voice" | "chat" | "agent") => h.toolsIn(channel).filter((t) => t.startsWith("semaphore_")).sort();
  assert.deepEqual(offered("voice"), [...READ, "semaphore_confirm_run", "semaphore_run_task"].sort());
  assert.deepEqual(offered("chat"), [...READ, "semaphore_confirm_run", "semaphore_run_task"].sort());
  assert.deepEqual(offered("agent"), [...READ, "semaphore_start_task"].sort());
  const r = await h.call("semaphore_list_templates", {});
  assert.ok(!("error" in r.result), JSON.stringify(r.result));
});

test("module access narrows the tools to chosen users", async () => {
  const sanne = { id: "sanne", name: "Sanne", role: "member" as const };
  const h = await host(undefined, { user: sanne, owner: { id: "raymond", name: "Raymond" }, access: (u) => u?.id === "raymond" });
  assert.deepEqual(h.toolsIn("chat").filter((t) => t.startsWith("semaphore_")), []);
  assert.ok(h.toolsIn("chat", { id: "raymond", name: "Raymond" }).includes("semaphore_list_templates"));
  assert.match(JSON.stringify((await h.call("semaphore_list_templates", {})).result), /isn't available to you/);
});

test("two projects are listed with their templates sorted by name", async () => {
  const h = await host();
  const r = (await h.call("semaphore_list_templates", {})).result as { projects: { name: string; templates: { name: string }[] }[] };
  assert.deepEqual(r.projects.map((p) => [p.name, p.templates.map((t) => t.name)]), [
    ["Homelab", ["Deploy", "Deploy core", "Nightly backup", "Prune images", "Rotate secrets"]],
    ["Media", ["Café cleanup", "Deploy jellyfin"]],
  ]);
});

test("one project asked for", async () => {
  const s = fakeSemaphore(household());
  const h = await host(s);
  const r = (await h.call("semaphore_list_templates", { project: "media" })).result as { projects: { name: string }[] };
  assert.deepEqual(r.projects.map((p) => p.name), ["Media"]);
  assert.deepEqual(s.requests.map((q) => `${q.path}${q.search}`), ["/api/projects", "/api/project/2/templates?sort=name&order=asc"]);
});

test("templates are compact: app (ansible when empty), description when set, survey with values and defaults", async () => {
  const h = await host();
  const r = (await h.call("semaphore_list_templates", { project: "Homelab" })).result as { projects: { templates: unknown[] }[] };
  const [deploy, core, backup, prune, rotate] = r.projects[0]!.templates;
  assert.deepEqual(deploy, { id: 12, name: "Deploy", app: "ansible", options: ["dryRun", "diff"] });
  assert.deepEqual(core, { id: 11, name: "Deploy core", app: "ansible", options: ["dryRun", "diff", "limit"] });
  assert.deepEqual(backup, {
    id: 10, name: "Nightly backup", app: "ansible", description: "Back up the NAS shares", options: ["dryRun", "diff"],
    survey: [
      { name: "target", title: "Target", type: "enum", required: true, values: ["nas", "cloud"] },
      { name: "keep", type: "int", required: false, default: "7" },
      { name: "note", type: "text", required: false },
    ],
  });
  assert.deepEqual(prune, { id: 14, name: "Prune images", app: "bash", survey: [{ name: "token", type: "secret", required: false }] });
  assert.deepEqual(rotate, { id: 13, name: "Rotate secrets", app: "bash", survey: [{ name: "vault_password", type: "secret", required: true }] });
});

test("run options follow the template: none for Bash, none when an Ansible template hides them all", async () => {
  const h = await host();
  const r = (await h.call("semaphore_list_templates", { project: "Media" })).result as { projects: { templates: Record<string, unknown>[] }[] };
  assert.deepEqual(r.projects[0]!.templates.map((t) => [t.name, t.options]), [["Café cleanup", undefined], ["Deploy jellyfin", undefined]]);
});

test("a secret variable's default is never shown", async () => {
  const state = household();
  state.templates![4]!.survey_vars = [{ name: "token", type: "secret", required: false, default_value: "hunter2" }];
  const h = await host(fakeSemaphore(state));
  assert.ok(!JSON.stringify((await h.call("semaphore_list_templates", {})).result).includes("hunter2"));
});

test("a token the server rejects is the tool's error, and a saved new value is used without a reload", async () => {
  const s = fakeSemaphore(household());
  const env: Record<string, string> = { ...s.env, SEMAPHORE_API_TOKEN: "old-token" };
  const h = await createTestHost(createSemaphoreModule({ fetch: s.fetch }), { env });
  const denied = await h.call("semaphore_list_templates", {});
  assert.match(JSON.stringify(denied.result), /rejected the API token\. Update SEMAPHORE_API_TOKEN under Settings > Configuration/);
  env.SEMAPHORE_API_TOKEN = s.env.SEMAPHORE_API_TOKEN;
  assert.ok(!("error" in (await h.call("semaphore_list_templates", {})).result));
});
