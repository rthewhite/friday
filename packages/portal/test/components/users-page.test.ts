import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import UsersPage from "../../src/pages/settings/UsersPage.vue";
import { me } from "../../src/composables/useSession.js";
import { fakeApi, flushPromises, routerAt } from "./helpers.js";

const api = vi.hoisted(() => ({ impl: (async () => undefined) as (path: string, init?: object) => Promise<unknown> }));
vi.mock("../../src/composables/useApi.js", () => ({ api: (path: string, init?: object) => api.impl(path, init) }));

let w: VueWrapper | undefined;
afterEach(() => {
  w?.unmount();
  me.value = undefined;
});

async function page(authProvider: string | null) {
  me.value = { id: "u1", name: "Raymond", email: null, role: "admin", owner: true, authEnabled: true, authProvider };
  api.impl = fakeApi({ "GET /api/users": { users: [] } }).api;
  const router = await routerAt("/settings/users");
  w = mount(UsersPage, { global: { plugins: [router], stubs: { teleport: true } } });
  await flushPromises();
  return w;
}

describe("UsersPage", () => {
  it("says access and roles are managed in the named provider's groups", async () => {
    expect((await page("Okta")).text()).toContain("decided by the Friday groups in Okta;");
  });

  it("speaks of your login provider when none is named", async () => {
    const text = (await page(null)).text();
    expect(text).toContain("decided by the Friday groups at your login provider;");
    expect(text).not.toContain("Authentik");
  });
});
