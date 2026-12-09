import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import LoggedOut from "../../src/shell/LoggedOut.vue";

const END = "https://idp.example/oauth2/default/v1/logout?id_token_hint=eyJ";

describe("LoggedOut", () => {
  it("names the configured provider and links to its end-session URL", () => {
    const w = mount(LoggedOut, { props: { endSessionUrl: END, authProvider: "Okta" } });
    expect(w.text()).toContain("Your Okta login is still active");
    expect(w.text()).toContain("To switch accounts, log out of Okta too.");
    const link = w.findAll("a").find((a) => a.text() === "Log out of Okta");
    expect(link?.attributes("href")).toBe(END);
  });

  it("speaks of your login provider when none is named, never of Authentik", () => {
    const w = mount(LoggedOut, { props: { endSessionUrl: END, authProvider: null } });
    expect(w.text()).toContain("You are still logged in at your login provider");
    expect(w.findAll("a").some((a) => a.text() === "Log out at your login provider")).toBe(true);
    expect(w.text()).not.toContain("Authentik");
  });

  it("offers only the login again without an end-session URL", () => {
    const w = mount(LoggedOut, { props: { endSessionUrl: null, authProvider: "Okta" } });
    expect(w.findAll("a").map((a) => a.text())).toEqual(["Log in again"]);
    expect(w.text()).not.toContain("To switch accounts");
  });
});
