import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, SemaphoreError } from "../src/client.js";
import { findTask, findTemplate, normalize, pickOne, projectsIn, taskIdOf } from "../src/resolve.js";
import { fakeSemaphore, TOKEN, URL_BASE } from "./fake-semaphore.js";
import { household } from "./fixtures.js";

function setup(extra: Parameters<typeof fakeSemaphore>[0] = {}) {
  const s = fakeSemaphore({ ...household(), ...extra });
  return { s, c: createClient(URL_BASE, TOKEN, { fetch: s.fetch }) };
}

test("names are compared without case, accents or punctuation", () => {
  assert.equal(normalize("Café  Clean-up!"), "cafecleanup");
  assert.equal(normalize("Küche 2"), "kuche2");
});

test("pickOne takes an id, then an exact name, then the one name containing the value", () => {
  const choices = ["Deploy", "Deploy staging", "Backup"].map((name, i) => ({ item: name, id: i + 1, name, label: name }));
  assert.equal(pickOne(choices, 3, "template"), "Backup");
  assert.equal(pickOne(choices, "2", "template"), "Deploy staging");
  assert.equal(pickOne(choices, "deploy", "template"), "Deploy");
  assert.equal(pickOne(choices, "STAGING", "template"), "Deploy staging");
  assert.throws(() => pickOne(choices, "nothing", "template"), /No SemaphoreUI template matches "nothing"/);
  assert.throws(() => pickOne(choices, "  ", "template"), /Name a SemaphoreUI template/);
});

test("more than 10 candidates are listed as 10 and a count", () => {
  const choices = Array.from({ length: 13 }, (_, i) => ({ item: i, id: i + 1, name: `Job ${i}`, label: `P / Job ${i}` }));
  assert.throws(() => pickOne(choices, "job", "template"), (e: unknown) => {
    assert.ok(e instanceof SemaphoreError);
    assert.match(e.message, /several SemaphoreUI templates: P \/ Job 0, .*P \/ Job 9 and 3 more\. Say which one\./);
    assert.ok(!e.message.includes("Job 10"));
    return true;
  });
});

test("a template is found by partial name across projects", async () => {
  const { c } = setup();
  const found = await findTemplate(c, "backup");
  assert.equal(found.project.name, "Homelab");
  assert.equal(found.template.name, "Nightly backup");
});

test("an exact name wins over longer names containing it", async () => {
  const { c } = setup();
  assert.equal((await findTemplate(c, "deploy")).template.id, 12);
});

test("an ambiguous name fails listing Project / Template candidates", async () => {
  const { c } = setup();
  await assert.rejects(findTemplate(c, "dep"), /several SemaphoreUI templates: Homelab \/ Deploy, Homelab \/ Deploy core, Media \/ Deploy jellyfin\./);
});

test("the project narrows the search, by name or id, accents and case ignored", async () => {
  const { c } = setup();
  assert.equal((await findTemplate(c, "deploy j", "media")).template.id, 20);
  assert.equal((await findTemplate(c, "cafe", 2)).template.name, "Café cleanup");
  await assert.rejects(findTemplate(c, "backup", "Media"), /No SemaphoreUI template matches "backup"/);
  await assert.rejects(projectsIn(c, "garden"), /No SemaphoreUI project matches "garden"/);
});

test("a template is found by id", async () => {
  const { c } = setup();
  assert.equal((await findTemplate(c, 21)).project.name, "Media");
});

test("a task without a project is looked for in each project; 404s move on", async () => {
  const { s, c } = setup({ tasks: [{ id: 412, project_id: 2, template_id: 20, status: "running" }] });
  const found = await findTask(c, 412);
  assert.equal(found.project.name, "Media");
  assert.equal(found.task.status, "running");
  assert.deepEqual(s.requests.map((r) => r.path), ["/api/projects", "/api/project/1/tasks/412", "/api/project/2/tasks/412"]);
});

test("a task found in no project is not found; with a project the message names it", async () => {
  const { c } = setup({ tasks: [{ id: 412, project_id: 2, template_id: 20, status: "running" }] });
  await assert.rejects(findTask(c, 999), /^SemaphoreError: Task 999 wasn't found in SemaphoreUI\.$/);
  await assert.rejects(findTask(c, 412, "Homelab"), /Task 412 wasn't found in SemaphoreUI in project Homelab\./);
});

test("a task lookup that fails otherwise stops there", async () => {
  const { s, c } = setup();
  s.override.set("GET /api/project/1/tasks/5", { status: 403 });
  await assert.rejects(findTask(c, 5), /isn't allowed to do that in project Homelab/);
});

test("task ids are positive whole numbers", () => {
  assert.equal(taskIdOf(412), 412);
  assert.equal(taskIdOf(" 412 "), 412);
  for (const bad of [0, -1, 1.5, "abc", undefined, null]) assert.throws(() => taskIdOf(bad), /taskId must be a SemaphoreUI task number/);
});
