import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createSemaphoreModule } from "../src/index.js";
import { instantOf, localTime } from "../src/tasks.js";
import { fakeSemaphore, type FakeTask } from "./fake-semaphore.js";
import { household } from "./fixtures.js";

const NOW = Date.parse("2026-12-17T10:00:00Z");

function tasks(): FakeTask[] {
  return [
    { id: 410, project_id: 1, template_id: 10, status: "success", created: "2026-12-16T02:00:00Z", start: "2026-12-16T02:00:05Z", end: "2026-12-16T02:03:05Z", user_name: "friday", message: "Started by Friday for Raymond" },
    { id: 411, project_id: 1, template_id: 11, status: "error", created: "2026-12-17T09:00:00Z", start: "2026-12-17T09:00:02Z", end: "2026-12-17T09:01:02Z", user_name: "raymond", message: "" },
    { id: 412, project_id: 2, template_id: 20, status: "running", created: "2026-12-17T09:58:00Z", start: "2026-12-17T09:58:30Z", end: null },
    { id: 413, project_id: 1, template_id: 10, status: "waiting", created: "2026-12-17T09:59:00Z", start: null, end: "0001-01-01T00:00:00Z" },
    { id: 414, project_id: 2, template_id: 21, status: "paused_for_lunch", created: "2026-12-17T08:00:00Z", start: "2026-12-17T08:00:00Z" },
  ];
}

async function host(env: Record<string, string> = {}) {
  const state = household();
  state.tasks = tasks();
  const s = fakeSemaphore(state);
  const h = await createTestHost(createSemaphoreModule({ fetch: s.fetch, now: () => new Date(NOW) }), { env: { ...s.env, ...env } });
  return { s, h };
}

test("times are read from Semaphore and shown in the household zone with their offset", () => {
  assert.equal(instantOf("0001-01-01T00:00:00Z"), undefined);
  assert.equal(instantOf(""), undefined);
  assert.equal(instantOf(null), undefined);
  assert.equal(instantOf("nonsense"), undefined);
  assert.equal(localTime(Date.parse("2026-12-17T09:00:00Z"), "Europe/Amsterdam"), "2026-12-17T10:00:00+01:00");
  assert.equal(localTime(Date.parse("2026-07-01T09:00:00Z"), "Europe/Amsterdam"), "2026-07-01T11:00:00+02:00");
  assert.equal(localTime(Date.parse("2026-07-01T09:00:00Z"), "UTC"), "2026-07-01T09:00:00Z");
});

test("a running task is unfinished and its duration counts up to now", async () => {
  const { h } = await host();
  assert.deepEqual((await h.call("semaphore_task_status", { taskId: 412 })).result, {
    id: 412, project: "Media", template: "Deploy jellyfin", status: "running", finished: false,
    created: "2026-12-17T10:58:00+01:00", started: "2026-12-17T10:58:30+01:00", durationSeconds: 90,
  });
});

test("a failed task is finished, with its times in Europe/Amsterdam", async () => {
  const { h } = await host();
  assert.deepEqual((await h.call("semaphore_task_status", { taskId: "411", project: "homelab" })).result, {
    id: 411, project: "Homelab", template: "Deploy core", status: "error", finished: true,
    created: "2026-12-17T10:00:00+01:00", started: "2026-12-17T10:00:02+01:00", ended: "2026-12-17T10:01:02+01:00", durationSeconds: 60,
  });
});

test("FRIDAY_TIMEZONE sets the zone of the times", async () => {
  const { h } = await host({ FRIDAY_TIMEZONE: "America/New_York" });
  assert.equal((await h.call("semaphore_task_status", { taskId: 411 })).result.started, "2026-12-17T04:00:02-05:00");
});

test("an unknown status is passed on as is and counts as unfinished; a waiting task has no start", async () => {
  const { h } = await host();
  const odd = (await h.call("semaphore_task_status", { taskId: 414 })).result;
  assert.equal(odd.status, "paused_for_lunch");
  assert.equal(odd.finished, false);
  const waiting = (await h.call("semaphore_task_status", { taskId: 413 })).result;
  assert.deepEqual(waiting, { id: 413, project: "Homelab", template: "Nightly backup", status: "waiting", finished: false, created: "2026-12-17T10:59:00+01:00" });
});

test("a bad or unknown task id fails", async () => {
  const { h } = await host();
  assert.match(JSON.stringify((await h.call("semaphore_task_status", { taskId: "abc" })).result), /taskId must be a SemaphoreUI task number/);
  assert.match(JSON.stringify((await h.call("semaphore_task_status", { taskId: 999 })).result), /Task 999 wasn't found in SemaphoreUI\./);
});

test("recent tasks across projects, newest first, with who started them", async () => {
  const { h } = await host();
  const r = (await h.call("semaphore_list_tasks", {})).result as { tasks: { id: number; startedBy?: string; message?: string }[] };
  assert.deepEqual(r.tasks.map((t) => t.id), [413, 412, 411, 414, 410]);
  assert.equal(r.tasks[2]!.startedBy, "raymond");
  assert.equal(r.tasks[2]!.message, undefined, "an empty message is left out");
  assert.equal(r.tasks[4]!.message, "Started by Friday for Raymond");
});

test("the default is 5 tasks and a limit is capped at 20", async () => {
  const state = household();
  state.tasks = Array.from({ length: 30 }, (_, i) => ({ id: 500 + i, project_id: 1, template_id: 11, status: "success", created: new Date(NOW - (30 - i) * 60_000).toISOString() }));
  const s = fakeSemaphore(state);
  const h = await createTestHost(createSemaphoreModule({ fetch: s.fetch, now: () => new Date(NOW) }), { env: s.env });
  const ids = async (args: Record<string, unknown>) => ((await h.call("semaphore_list_tasks", args)).result as { tasks: { id: number }[] }).tasks.map((t) => t.id);
  assert.deepEqual(await ids({}), [529, 528, 527, 526, 525]);
  assert.equal((await ids({ limit: 100 })).length, 20);
  assert.equal((await ids({ limit: 0 })).length, 1);
});

test("the last runs of a template, newest first, reading only its project", async () => {
  const { s, h } = await host();
  const before = s.requests.length;
  const r = (await h.call("semaphore_list_tasks", { template: "nightly backup", limit: 3 })).result as { tasks: { id: number; template: string }[] };
  assert.deepEqual(r.tasks.map((t) => [t.id, t.template]), [[413, "Nightly backup"], [410, "Nightly backup"]]);
  assert.deepEqual(s.requests.slice(before).filter((q) => q.path.endsWith("/tasks/last")).map((q) => q.path), ["/api/project/1/templates/10/tasks/last"]);
});

test("a rarely run template is not crowded out of the project's last 200 tasks", async () => {
  const state = household();
  state.tasks = [
    { id: 1, project_id: 1, template_id: 10, status: "success", created: "2026-12-01T02:00:00Z" },
    ...Array.from({ length: 250 }, (_, i) => ({ id: 100 + i, project_id: 1, template_id: 11, status: "success", created: new Date(NOW - (250 - i) * 60_000).toISOString() })),
  ];
  const s = fakeSemaphore(state);
  const h = await createTestHost(createSemaphoreModule({ fetch: s.fetch, now: () => new Date(NOW) }), { env: s.env });
  const r = (await h.call("semaphore_list_tasks", { template: "Nightly backup" })).result as { tasks: { id: number }[] };
  assert.deepEqual(r.tasks.map((t) => t.id), [1]);
  assert.ok(s.requests.some((q) => q.path === "/api/project/1/templates/10/tasks/last"));
});

test("a server without the per-template list falls back to the project's list", async () => {
  const { s, h } = await host();
  s.override.set("GET /api/project/1/templates/10/tasks/last", { status: 404, body: { error: "not found" } });
  const r = (await h.call("semaphore_list_tasks", { template: "nightly backup" })).result as { tasks: { id: number }[] };
  assert.deepEqual(r.tasks.map((t) => t.id), [413, 410]);
});

test("a project narrows the list", async () => {
  const { h } = await host();
  const r = (await h.call("semaphore_list_tasks", { project: "Media" })).result as { tasks: { id: number }[] };
  assert.deepEqual(r.tasks.map((t) => t.id), [412, 414]);
});
