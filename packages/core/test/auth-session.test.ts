import { test } from "node:test";
import assert from "node:assert/strict";
import { admin, member, startAuthApp, type AuthApp } from "./auth-harness.js";
import { REFRESH_RETRY_MS } from "../src/auth/auth.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function me(app: AuthApp, b: ReturnType<AuthApp["browser"]>) {
  const res = await b.fetch("/api/me");
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as { name: string; role: string }) : undefined };
}

test("a session is used until it has been idle for 30 days", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    assert.equal((await me(app, b)).status, 200);
    app.advance(20 * HOUR);
    assert.equal((await me(app, b)).status, 200);
    app.advance(31 * DAY);
    assert.equal((await me(app, b)).status, 401);
  } finally {
    await app.close();
  }
});

test("claims refreshed after a day promote a member to admin", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    assert.equal((await b.fetch("/api/config")).status, 403);
    app.provider.person = { ...member, groups: ["friday-admins"], name: "Sanne V." };
    app.advance(23 * HOUR);
    assert.equal((await me(app, b)).body?.role, "member", "not refreshed within a day");
    assert.equal(app.provider.calls.refresh_token, 0);
    app.advance(2 * HOUR);
    const after = await me(app, b);
    assert.deepEqual(after.body && { role: after.body.role, name: after.body.name }, { role: "admin", name: "Sanne V." });
    assert.equal(app.provider.calls.refresh_token, 1);
    assert.notEqual((await b.fetch("/api/config")).status, 403);
    assert.equal(app.provider.calls.refresh_token, 1, "the next refresh is a day later");
  } finally {
    await app.close();
  }
});

test("an admin removed from the admin group is a member after the refresh", async () => {
  const app = await startAuthApp({ person: admin });
  try {
    const b = app.browser();
    await b.login();
    app.provider.person = { ...admin, groups: ["friday-users"] };
    app.advance(25 * HOUR);
    assert.equal((await me(app, b)).body?.role, "member");
    assert.equal((await b.fetch("/api/users")).status, 403);
  } finally {
    await app.close();
  }
});

test("the session ends when the provider refuses the refresh, or the user lost every Friday group", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const refused = app.browser();
    await refused.login();
    const removed = app.browser();
    await removed.login();
    app.advance(25 * HOUR);
    app.provider.refuseRefresh = true;
    assert.equal((await me(app, refused)).status, 401);
    assert.ok(app.logs.some((l) => /provider refused the refresh/.test(l)));
    app.provider.refuseRefresh = false;
    app.provider.person = { ...member, groups: ["family"] };
    assert.equal((await me(app, removed)).status, 401);
    assert.ok(app.logs.some((l) => /no longer in a Friday group/.test(l)));
    app.provider.person = member;
    assert.equal((await me(app, removed)).status, 401, "ended, not just refused once");
  } finally {
    await app.close();
  }
});

test("refreshed claims about another subject end the session", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    app.provider.person = { ...member, sub: "someone-else" };
    app.advance(25 * HOUR);
    assert.equal((await me(app, b)).status, 401);
  } finally {
    await app.close();
  }
});

test("when the provider is down the session is kept and the refresh is tried again later", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    app.advance(25 * HOUR);
    app.provider.down = true;
    assert.equal((await me(app, b)).status, 200);
    assert.ok(app.logs.some((l) => /could not refresh the claims .* keeping the session/.test(l)));
    app.provider.down = false;
    app.provider.person = { ...member, name: "Sanne V." };
    const calls = app.provider.calls.refresh_token;
    assert.equal((await me(app, b)).body?.name, "Sanne", "requests don't wait for the provider again right away");
    assert.equal(app.provider.calls.refresh_token, calls);
    app.advance(REFRESH_RETRY_MS);
    assert.equal((await me(app, b)).body?.name, "Sanne V.", "retried after the backoff");
  } finally {
    await app.close();
  }
});

test("without a refresh token the session ends once its claims are due", async () => {
  const app = await startAuthApp({ person: member });
  try {
    app.provider.noRefreshToken = true;
    const b = app.browser();
    await b.login();
    assert.equal((await me(app, b)).status, 200);
    app.advance(25 * HOUR);
    assert.equal((await me(app, b)).status, 401);
  } finally {
    await app.close();
  }
});

test("a disabled user's session no longer works, and an unknown or tampered cookie is no session", async () => {
  const app = await startAuthApp();
  try {
    const owner = app.browser();
    await owner.login("/", admin);
    const sanne = app.browser();
    await sanne.login("/", member);
    const sanneId = app.users.list().find((u) => u.name === "Sanne")!.id;
    app.users.setDisabled(sanneId, true, app.users.ownerId()!);
    assert.equal((await me(app, sanne)).status, 401);
    const forged = app.browser();
    forged.cookies.set("friday_session", "A".repeat(43));
    assert.equal((await me(app, forged)).status, 401);
    forged.cookies.set("friday_session", "not-a-token");
    assert.equal((await me(app, forged)).status, 401);
  } finally {
    await app.close();
  }
});

test("requests arriving together refresh the claims once, so a rotated refresh token is not reused", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    app.advance(25 * HOUR);
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => me(app, b)));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200]);
    assert.equal(app.provider.calls.refresh_token, 1);
  } finally {
    await app.close();
  }
});

test("a userinfo outage during the refresh keeps the session instead of ending it", async () => {
  const app = await startAuthApp({ person: member });
  try {
    app.provider.groupsOnlyInUserinfo = true;
    const b = app.browser();
    await b.login();
    app.advance(25 * HOUR);
    app.provider.userinfoDown = true;
    assert.equal((await me(app, b)).status, 200);
    assert.ok(app.logs.some((l) => /keeping the session/.test(l) && /userinfo answered 503/.test(l)));
    app.provider.userinfoDown = false;
    app.advance(REFRESH_RETRY_MS);
    assert.equal((await me(app, b)).status, 200);
  } finally {
    await app.close();
  }
});

test("a provider that never answers the refresh is given up on, and the request is served", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    app.advance(25 * HOUR);
    app.provider.hang = true;
    const started = Date.now();
    assert.equal((await me(app, b)).status, 200);
    assert.ok(Date.now() - started < 3000, "bounded by the provider timeout");
    assert.ok(app.logs.some((l) => /timed out/.test(l)));
  } finally {
    await app.close();
  }
});

test("a claim refresh that brings a new ID token replaces the session's, so logout hints with the new one", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    const first = app.provider.idTokens.at(-1)!;
    app.advance(25 * HOUR);
    assert.equal((await me(app, b)).status, 200);
    assert.equal(app.provider.calls.refresh_token, 1);
    const refreshed = app.provider.idTokens.at(-1)!;
    assert.notEqual(refreshed, first);
    const { endSessionUrl } = (await (await b.fetch("/auth/logout", { method: "POST" })).json()) as { endSessionUrl: string };
    assert.equal(new URL(endSessionUrl).searchParams.get("id_token_hint"), refreshed);
  } finally {
    await app.close();
  }
});

test("no ID token is ever written to the log: login, refresh, refusal, a lost group and logout", async () => {
  const app = await startAuthApp({ person: member });
  try {
    const b = app.browser();
    await b.login();
    app.advance(25 * HOUR);
    await me(app, b);
    await app.browser().login("/", { sub: "sub-guest", email: "guest@example.org", groups: ["family"] });
    await b.fetch("/auth/logout", { method: "POST" });
    const c = app.browser();
    await c.login("/", member);
    app.advance(25 * HOUR);
    app.provider.person = { ...member, groups: [] };
    assert.equal((await me(app, c)).status, 401, "lost every Friday group");
    assert.ok(app.provider.idTokens.length >= 4);
    assert.ok(app.logs.length > 0);
    for (const jwt of app.provider.idTokens) {
      const payload = jwt.split(".")[1]!;
      assert.ok(app.logs.every((l) => !l.includes(jwt) && !l.includes(payload)), "an ID token in the log");
    }
  } finally {
    await app.close();
  }
});
