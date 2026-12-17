import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createSemaphoreModule } from "../src/index.js";
import { checkRunOptions } from "../src/run.js";
import { fakeSemaphore, TOKEN } from "./fake-semaphore.js";
import { household } from "./fixtures.js";

const RAYMOND = { id: "raymond", name: "Raymond", role: "admin" as const };
const SANNE = { id: "sanne", name: "Sanne", role: "member" as const };

function setup(opts: { now?: () => Date; state?: ReturnType<typeof household> } = {}) {
  const s = fakeSemaphore(opts.state ?? household());
  const make = () => createTestHost(createSemaphoreModule({ fetch: s.fetch, now: opts.now }), { env: s.env, user: RAYMOND });
  return { s, make };
}

const posts = (s: ReturnType<typeof fakeSemaphore>) => s.requests.filter((r) => r.method === "POST");
const err = (r: { result: Record<string, unknown> }) => String(r.result.error ?? "");

test("a preview starts nothing and returns the options, a token and the instruction", async () => {
  const { s, make } = setup();
  const h = await make();
  const r = await h.call("semaphore_run_task", { template: "backup", survey: { target: "nas" } });
  const res = r.result as { preview: unknown; token: string; expiresInSeconds: number; instruction: string };
  assert.deepEqual(res.preview, {
    project: "Homelab", template: "Nightly backup", app: "ansible", description: "Back up the NAS shares",
    options: { survey: { target: "nas", keep: 7 } },
  });
  assert.match(res.token, /^[a-z2-9]{6}$/);
  assert.equal(res.expiresInSeconds, 300);
  assert.match(res.instruction, /Nothing has started.*only after they agree/);
  assert.equal(posts(s).length, 0);
});

test("the tool description says the preview starts nothing and to confirm only after the user agreed", async () => {
  const { make } = setup();
  const h = await make();
  const d = h.registry.declarations("chat").find((x) => x.name === "semaphore_run_task");
  assert.match(d!.description!, /This starts NOTHING/);
  assert.match(d!.description!, /only after they agreed/);
  assert.deepEqual((d as { parametersJsonSchema?: { required?: string[] } }).parametersJsonSchema?.required, ["template"]);
});

test("a missing required survey variable fails naming it, and no token is issued", async () => {
  const { s, make } = setup();
  const h = await make();
  const r = await h.call("semaphore_run_task", { template: "Nightly backup" });
  assert.match(err(r), /Nightly backup needs the survey variable target \(one of: nas, cloud\)\./);
  assert.equal(r.result.token, undefined);
  assert.equal(posts(s).length, 0);
});

test("a survey value outside the choices fails listing the allowed values; case is forgiven", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "backup", survey: { target: "usb" } })), /target must be one of: nas, cloud\./);
  const ok = await h.call("semaphore_run_task", { template: "backup", survey: { target: "NAS" } });
  assert.deepEqual((ok.result as { preview: { options: unknown } }).preview.options, { survey: { target: "nas", keep: 7 } });
});

test("an unknown survey variable fails naming it and the template's variables", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "backup", survey: { tagret: "nas" } })),
    /Nightly backup has no survey variable tagret\. Its survey variables are: target, keep, note\./);
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy core", survey: { x: "1" } })), /Deploy core has no survey variables, so x can't be given\./);
});

test("int variables must be whole numbers and are sent as numbers", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "backup", survey: { target: "nas", keep: "seven" } })), /keep must be a whole number\./);
  const ok = await h.call("semaphore_run_task", { template: "backup", survey: { target: "nas", keep: "30", note: " weekly " } });
  assert.deepEqual((ok.result as { preview: { options: unknown } }).preview.options, { survey: { target: "nas", keep: 30, note: "weekly" } });
});

test("a required secret survey variable without a default refuses the template; a secret value is never taken", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "Rotate secrets" })),
    /Rotate secrets needs the secret survey variable vault_password, which Friday doesn't pass\. Start it in SemaphoreUI itself\./);
  assert.match(err(await h.call("semaphore_run_task", { template: "Prune images", survey: { token: "x" } })),
    /token is a secret survey variable, which Friday doesn't pass\. Start it in SemaphoreUI itself\./);
  assert.ok(!("error" in (await h.call("semaphore_run_task", { template: "Prune images" })).result));
});

test("dry run, diff and limit on Ansible are previewed and sent in the POST body", async () => {
  const { s, make } = setup();
  const h = await make();
  const r = await h.call("semaphore_run_task", { template: "Deploy core", dryRun: true, diff: true, limit: " nas " });
  const res = r.result as { preview: { options: unknown }; token: string };
  assert.deepEqual(res.preview.options, { dryRun: true, diff: true, limit: "nas" });
  const c = await h.call("semaphore_confirm_run", { token: res.token });
  assert.deepEqual(c.result, { taskId: 1000, project: "Homelab", template: "Deploy core", status: "waiting" });
  assert.deepEqual(posts(s).map((p) => [p.path, p.body, p.authorization]), [
    ["/api/project/1/tasks", { template_id: 11, message: "Started by Friday for Raymond", params: { dry_run: true, diff: true, limit: ["nas"] } }, `Bearer ${TOKEN}`],
  ]);
});

test("a limit is refused when the template doesn't allow overriding it, because Semaphore would ignore it", async () => {
  const { s, make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy", limit: "nas" })),
    /Deploy doesn't allow overriding the host limit, so SemaphoreUI would run it on every host\./);
  assert.match(err(await h.call("semaphore_start_task", { template: "Deploy", limit: "nas" }, { user: RAYMOND, channel: "agent" })), /doesn't allow overriding the host limit/);
  assert.equal(posts(s).length, 0);
});

test("dry run and diff are refused when the template hides them", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy jellyfin", dryRun: true })), /Deploy jellyfin doesn't offer a dry run/);
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy jellyfin", diff: true })), /Deploy jellyfin doesn't offer diff/);
  assert.ok(!("error" in (await h.call("semaphore_run_task", { template: "Deploy jellyfin" })).result));
});

test("Ansible options on a Bash template are refused; false flags are not 'setting' them", async () => {
  const { make } = setup();
  const h = await make();
  assert.match(err(await h.call("semaphore_run_task", { template: "Café cleanup", dryRun: true })),
    /Dry run, diff and limit apply only to Ansible templates, and Café cleanup runs bash\./);
  assert.match(err(await h.call("semaphore_run_task", { template: "Café cleanup", limit: "nas" })), /only to Ansible templates/);
  assert.ok(!("error" in (await h.call("semaphore_run_task", { template: "Café cleanup", dryRun: false, diff: false })).result));
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy core", limit: "  " })), /limit must name the hosts or groups/);
});

test("a template with an empty app counts as Ansible", async () => {
  const { make } = setup();
  const h = await make();
  const r = await h.call("semaphore_run_task", { template: "Deploy", dryRun: true });
  assert.deepEqual((r.result as { preview: { app: string; options: unknown } }).preview, { project: "Homelab", template: "Deploy", app: "ansible", options: { dryRun: true } });
});

test("confirming sends exactly the previewed body once, with survey values as the environment JSON", async () => {
  const { s, make } = setup();
  const h = await make();
  const { token } = (await h.call("semaphore_run_task", { template: "backup", survey: { target: "cloud" } })).result as { token: string };
  const c = await h.call("semaphore_confirm_run", { token: token.toUpperCase() });
  assert.deepEqual(c.result, { taskId: 1000, project: "Homelab", template: "Nightly backup", status: "waiting" });
  assert.deepEqual(posts(s).map((p) => p.body), [{ template_id: 10, message: "Started by Friday for Raymond", environment: JSON.stringify({ target: "cloud", keep: 7 }) }]);
});

test("a token used twice fails the second time and starts nothing more", async () => {
  const { s, make } = setup();
  const h = await make();
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" })).result as { token: string };
  await h.call("semaphore_confirm_run", { token });
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /unknown or was already used, so nothing was started\. Preview the run again/);
  assert.equal(posts(s).length, 1);
});

test("an expired token fails and starts nothing", async () => {
  let t = Date.parse("2026-12-17T10:00:00Z");
  const { s, make } = setup({ now: () => new Date(t) });
  const h = await make();
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" })).result as { token: string };
  t += 6 * 60_000;
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /expired \(they last 5 minutes\), so nothing was started/);
  assert.equal(posts(s).length, 0);
});

test("another user's token is refused like an unknown one, and stays valid for its owner", async () => {
  const { s, make } = setup();
  const h = await make();
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" })).result as { token: string };
  assert.match(err(await h.call("semaphore_confirm_run", { token }, { user: SANNE })), /unknown or was already used/);
  assert.match(err(await h.call("semaphore_confirm_run", { token }, { user: undefined })), /unknown or was already used/);
  assert.equal(posts(s).length, 0);
  assert.equal((await h.call("semaphore_confirm_run", { token })).result.taskId, 1000);
});

test("a voice speaker can neither preview nor confirm; the Talk page (voice, no device) can", async () => {
  const { s, make } = setup();
  const h = await make();
  const refused = /can't be started from a voice speaker, because a speaker acts for the household owner whoever is talking\. Start it from chat or the Talk page\./;
  assert.match(err(await h.call("semaphore_run_task", { template: "Deploy core" }, { user: RAYMOND, channel: "voice", device: "kitchen" })), refused);
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" }, { user: RAYMOND, channel: "voice" })).result as { token: string };
  assert.match(err(await h.call("semaphore_confirm_run", { token }, { user: RAYMOND, channel: "voice", device: "kitchen" })), refused);
  assert.equal(posts(s).length, 0);
  assert.equal((await h.call("semaphore_confirm_run", { token }, { user: RAYMOND, channel: "voice" })).result.taskId, 1000);
});

test("an agent's direct start starts at once, says an agent started it, and checks options like a preview", async () => {
  const { s, make } = setup();
  const h = await make();
  const r = await h.call("semaphore_start_task", { template: "backup", survey: { target: "nas" }, dryRun: true }, { user: RAYMOND, channel: "agent" });
  assert.deepEqual(r.result, { taskId: 1000, project: "Homelab", template: "Nightly backup", status: "waiting", options: { survey: { target: "nas", keep: 7 }, dryRun: true } });
  assert.deepEqual(posts(s).map((p) => p.body), [{ template_id: 10, message: "Started by a Friday agent for Raymond", environment: JSON.stringify({ target: "nas", keep: 7 }), params: { dry_run: true } }]);
  assert.match(err(await h.call("semaphore_start_task", { template: "backup" }, { user: RAYMOND, channel: "agent" })), /needs the survey variable target/);
  assert.equal(posts(s).length, 1);
});

test("the direct start's description asks for approve mode, and preview + confirm aren't offered to agents", async () => {
  const { make } = setup();
  const h = await make();
  const d = h.registry.declarations("agent").find((x) => x.name === "semaphore_start_task");
  assert.match(d!.description!, /mode `approve`/);
  assert.match(err(await h.call("semaphore_confirm_run", { token: "abcdef" }, { user: RAYMOND, channel: "agent" })), /unknown tool/);
  assert.match(err(await h.call("semaphore_start_task", { template: "Deploy core" }, { user: RAYMOND, channel: "chat" })), /unknown tool/);
});

test("a call without a user previews and confirms with the plain message", async () => {
  const { s, make } = setup();
  const h = await make();
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" }, { user: undefined })).result as { token: string };
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /unknown or was already used/, "a user can't take a userless token");
  assert.equal((await h.call("semaphore_confirm_run", { token }, { user: undefined })).result.taskId, 1000);
  assert.equal((posts(s)[0]!.body as { message: string }).message, "Started by Friday");
});

test("a token is used up when Semaphore refuses the task", async () => {
  const { s, make } = setup();
  const h = await make();
  s.override.set("POST /api/project/1/tasks", { status: 403 });
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" })).result as { token: string };
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /The SemaphoreUI user behind the API token isn't allowed to start tasks in project Homelab\./);
  s.override.delete("POST /api/project/1/tasks");
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /unknown or was already used/);
  assert.equal(s.tasks.length, 0);
});

test("a timed-out start says the task may have started and to check before retrying", async () => {
  const state = household();
  const s = fakeSemaphore(state);
  const fetchImpl: typeof fetch = async (u, init) => {
    if ((init?.method ?? "GET") === "POST") throw new DOMException("timed out", "TimeoutError");
    return s.fetch(u, init);
  };
  const h = await createTestHost(createSemaphoreModule({ fetch: fetchImpl }), { env: s.env, user: RAYMOND });
  const { token } = (await h.call("semaphore_run_task", { template: "Deploy core" })).result as { token: string };
  assert.match(err(await h.call("semaphore_confirm_run", { token })), /did not answer within 15 seconds\. .*may have started anyway: check semaphore_list_tasks/);
});

test("checkRunOptions refuses a survey that isn't an object and odd flag values", () => {
  const t = household().templates![1]!;
  assert.throws(() => checkRunOptions(t, { survey: ["a"] }), /survey must be an object/);
  assert.throws(() => checkRunOptions(t, { dryRun: "yes" }), /dryRun must be true or false/);
  assert.deepEqual(checkRunOptions(t, {}).body, { template_id: 11, message: "Started by Friday" });
});
