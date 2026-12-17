import { test } from "node:test";
import assert from "node:assert/strict";
import { FindingRefs, REF_TTL_MS, type FindingRef } from "../src/refs.js";
import { DtrackError } from "../src/errors.js";

const clock = (start = Date.parse("2026-12-17T10:00:00Z")) => {
  let t = start;
  return { now: () => new Date(t), advance: (ms: number) => void (t += ms) };
};

const finding = (n: number): FindingRef => ({
  projectUuid: `p${n}`, componentUuid: `c${n}`, vulnUuid: `v${n}`, project: `web-0${n}`, component: "log4j-core 2.14.1", vulnId: "CVE-2021-44228",
});

test("a ref is f plus 4 characters from the unambiguous alphabet", () => {
  const refs = new FindingRefs(clock().now);
  for (let i = 0; i < 50; i++) assert.match(refs.idFor(finding(i)), /^f[a-km-z2-9]{4}$/);
});

test("Same finding listed twice: the same ref, refreshed", () => {
  const c = clock();
  const refs = new FindingRefs(c.now);
  const id = refs.idFor(finding(1));
  c.advance(REF_TTL_MS - 1000);
  assert.equal(refs.idFor({ ...finding(1), project: "renamed" }), id);
  c.advance(REF_TTL_MS - 1000); // still live: the second listing refreshed it
  assert.equal(refs.get(id).project, "renamed");
});

test("Expired ref: refused saying it expired and to list the findings again", () => {
  const c = clock();
  const refs = new FindingRefs(c.now);
  const id = refs.idFor(finding(1));
  c.advance(3 * 60 * 60_000);
  assert.throws(() => refs.get(id), (e: unknown) => e instanceof DtrackError && /expired.*List the findings again/.test(e.message));
  assert.throws(() => refs.get(id), /isn't a finding reference Friday knows/);
  assert.notEqual(refs.idFor(finding(1)), undefined);
});

test("an unknown ref is refused; refs are read case-insensitively", () => {
  const refs = new FindingRefs(clock().now);
  const id = refs.idFor(finding(1));
  assert.equal(refs.get(` ${id.toUpperCase()} `).vulnUuid, "v1");
  assert.throws(() => refs.get("fzzzz"), /"fzzzz" isn't a finding reference Friday knows.*List the findings again/);
  assert.throws(() => refs.get(42), /isn't a finding reference/);
});

test("the least recently listed ref is dropped first when full", () => {
  const refs = new FindingRefs(clock().now, REF_TTL_MS, 3);
  const a = refs.idFor(finding(1));
  const b = refs.idFor(finding(2));
  refs.idFor(finding(3));
  refs.idFor(finding(1)); // a listed again: b is now the oldest
  refs.idFor(finding(4));
  assert.equal(refs.get(a).vulnUuid, "v1");
  assert.throws(() => refs.get(b), /isn't a finding reference/);
});
