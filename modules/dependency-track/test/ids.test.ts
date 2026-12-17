import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeId, sourcesFor } from "../src/ids.js";
import { DtrackError } from "../src/errors.js";

test("Lower-case CVE: trimmed and upper-cased", () => {
  assert.equal(normalizeId(" cve-2021-44228 "), "CVE-2021-44228");
});

test("GHSA id: upper-case prefix, lower-case rest", () => {
  assert.equal(normalizeId("ghsa-JFH8-C2JP-5V3Q"), "GHSA-jfh8-c2jp-5v3q");
});

test("Lower-case OSV id: the letters before the first - are upper-cased", () => {
  assert.equal(normalizeId("pysec-2021-19"), "PYSEC-2021-19");
  assert.equal(normalizeId("go-2022-0603"), "GO-2022-0603");
  assert.equal(normalizeId("Rustsec-2023-0001"), "RUSTSEC-2023-0001");
});

test("other ids are used as given", () => {
  assert.equal(normalizeId("PYSEC-2021-19"), "PYSEC-2021-19");
  assert.equal(normalizeId("GO-2022-0603"), "GO-2022-0603");
  assert.equal(normalizeId("SNYK-JAVA-ORGAPACHELOGGINGLOG4J-2314720"), "SNYK-JAVA-ORGAPACHELOGGINGLOG4J-2314720");
  assert.equal(normalizeId("RUSTSEC-2023-0001:x.1_y"), "RUSTSEC-2023-0001:x.1_y");
});

test("empty, too long and bad-character ids are refused", () => {
  const refused = (raw: unknown, re: RegExp) =>
    assert.throws(() => normalizeId(raw), (e: unknown) => e instanceof DtrackError && e.kind === "invalid" && re.test(e.message));
  refused("", /Give a vulnerability id/);
  refused("   ", /Give a vulnerability id/);
  refused(undefined, /Give a vulnerability id/);
  refused("A".repeat(65), /longer than 64/);
  refused("CVE-2021-44228; DROP", /isn't a vulnerability id/);
  refused("CVE 2021 44228", /isn't a vulnerability id/);
  refused("../../etc", /isn't a vulnerability id/);
  refused("..", /isn't a vulnerability id/);
  refused(".:-", /isn't a vulnerability id/);
  assert.equal(normalizeId("A".repeat(64)), "A".repeat(64));
});

test("sources per id kind", () => {
  assert.deepEqual(sourcesFor("CVE-2021-44228"), ["NVD", "GITHUB", "OSV"]);
  assert.deepEqual(sourcesFor("GHSA-jfh8-c2jp-5v3q"), ["GITHUB", "OSV"]);
  assert.deepEqual(sourcesFor("PYSEC-2021-19"), ["OSV"]);
});
