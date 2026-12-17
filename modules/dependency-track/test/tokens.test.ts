import { test } from "node:test";
import assert from "node:assert/strict";
import { TokenStore, TOKEN_TTL_MS, type PendingTriage } from "../src/tokens.js";

const clock = () => {
  let t = Date.parse("2026-12-17T10:00:00Z");
  return { now: () => new Date(t), advance: (ms: number) => void (t += ms) };
};

const triage = (userId: string | null): PendingTriage => ({ userId, decision: { state: "IN_TRIAGE", details: "looking" }, findings: [] });

test("a token is 6 characters, works once, and expires after 5 minutes", () => {
  const c = clock();
  const tokens = new TokenStore(c.now);
  const { token, expiresInSeconds } = tokens.issue(triage("u1"));
  assert.match(token, /^[a-km-z2-9]{6}$/);
  assert.equal(expiresInSeconds, 300);
  assert.equal(tokens.take(` ${token.toUpperCase()} `, "u1").decision.state, "IN_TRIAGE");
  assert.throws(() => tokens.take(token, "u1"), /unknown or was already used/);

  const second = tokens.issue(triage("u1")).token;
  c.advance(TOKEN_TTL_MS + 1);
  assert.throws(() => tokens.take(second, "u1"), /expired \(they last 5 minutes\)/);
});

test("another user's token reads as unknown and stays usable for its owner", () => {
  const tokens = new TokenStore(clock().now);
  const { token } = tokens.issue(triage("u1"));
  assert.throws(() => tokens.take(token, "u2"), /unknown or was already used/);
  assert.throws(() => tokens.take(token, null), /unknown or was already used/);
  assert.equal(tokens.take(token, "u1").userId, "u1");
});

test("calls without a user share the null user", () => {
  const tokens = new TokenStore(clock().now);
  const { token } = tokens.issue(triage(null));
  assert.equal(tokens.take(token, null).userId, null);
});

test("garbage is refused", () => {
  const tokens = new TokenStore(clock().now);
  assert.throws(() => tokens.take(undefined, "u1"), /unknown/);
  assert.throws(() => tokens.take(123, "u1"), /unknown/);
});
