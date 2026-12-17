import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestHost } from "@friday/sdk/test";
import { createSemaphoreModule } from "../src/index.js";
import { lineCount, outputLines, stripAnsi, tail } from "../src/output.js";
import { fakeSemaphore } from "./fake-semaphore.js";
import { household } from "./fixtures.js";

const at = "2026-12-17T09:00:00Z";

async function host(output: Record<number, { time: string; output: string }[]>, status = "success") {
  const state = household();
  state.tasks = [{ id: 7, project_id: 1, template_id: 10, status }, { id: 8, project_id: 1, template_id: 10, status: "waiting" }];
  state.output = output;
  const s = fakeSemaphore(state);
  return createTestHost(createSemaphoreModule({ fetch: s.fetch }), { env: s.env });
}

test("colour codes, OSC sequences and carriage returns are removed", () => {
  assert.equal(stripAnsi("\x1b[0;32mok: [nas]\x1b[0m"), "ok: [nas]");
  assert.equal(stripAnsi("\x1b]0;title\x07done \x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\"), "done link");
  assert.deepEqual(outputLines([{ output: "a\r\nb   \n" }, { output: "\x1b[31mc\x1b[0m" }, { output: "" }, { output: "  " }]), ["a", "b", "", "c"]);
});

test("the tail of 1200 lines: the last 40, with the total", async () => {
  const h = await host({ 7: Array.from({ length: 1200 }, (_, i) => ({ time: at, output: `line ${i + 1}` })) });
  const r = (await h.call("semaphore_task_output", { taskId: 7 })).result as { lines: string[]; totalLines: number; truncated: boolean; status: string; finished: boolean; template: string };
  assert.equal(r.totalLines, 1200);
  assert.equal(r.lines.length, 40);
  assert.equal(r.lines[0], "line 1161");
  assert.equal(r.lines[39], "line 1200");
  assert.equal(r.truncated, false);
  assert.equal(r.status, "success");
  assert.equal(r.finished, true);
  assert.equal(r.template, "Nightly backup");
});

test("lines asks for more or fewer, at most 200", () => {
  assert.equal(lineCount(undefined), 40);
  assert.equal(lineCount(5), 5);
  assert.equal(lineCount(1000), 200);
  assert.equal(lineCount(0), 1);
});

test("match keeps only the lines containing it, any case, and counts them", async () => {
  const h = await host({ 7: [
    { time: at, output: "TASK [x]\nfatal: [nas]: FAILED!\nok: [pi]" },
    { time: at, output: "FATAL error two\nFatal three\nPLAY RECAP" },
  ] });
  const r = (await h.call("semaphore_task_output", { taskId: 7, match: "fatal", lines: 2 })).result as { lines: string[]; matched: number; totalLines: number };
  assert.deepEqual(r.lines, ["FATAL error two", "Fatal three"]);
  assert.equal(r.matched, 3);
  assert.equal(r.totalLines, 6);
});

test("a task with no output yet is empty lines, not an error", async () => {
  const h = await host({});
  const r = (await h.call("semaphore_task_output", { taskId: 8 })).result;
  assert.deepEqual(r, { taskId: 8, project: "Homelab", template: "Nightly backup", status: "waiting", finished: false, totalLines: 0, lines: [], truncated: false });
});

test("each line is cut to 500 characters and the oldest are dropped to stay within 8000", () => {
  const long = "x".repeat(800);
  const cut = tail([long]).lines[0]!;
  assert.equal(cut.length, 500);
  assert.ok(cut.endsWith("…"));
  const r = tail(Array.from({ length: 40 }, (_, i) => `${i}`.padEnd(400, ".")), { lines: 40 });
  assert.equal(r.truncated, true);
  assert.equal(r.lines.length, 19);
  assert.ok(r.lines.reduce((n, l) => n + l.length + 1, 0) <= 8000);
  assert.ok(r.lines[18]!.startsWith("39"), "the newest lines are kept");
});
