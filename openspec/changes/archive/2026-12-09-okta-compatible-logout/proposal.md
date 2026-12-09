# Proposal

## Why

Friday's login is plain OpenID Connect, so it can run behind other providers than the homelab's Authentik, such as Okta. Two things get in the way. Friday links to the provider's end-session endpoint without any parameters. Authentik accepts that, but Okta requires `id_token_hint` and shows a 400 error page without it. Also, the portal and the login pages say "Authentik" in several places, so an Okta deployment would point its users to the wrong product.

## What Changes

- The "log out at the provider" links send the user to the provider's end-session endpoint with `id_token_hint`, as in OpenID Connect RP-Initiated Logout. This applies to the portal's logged-out page and to the login refusal page.
- Each session keeps the latest ID token the provider issued, sealed with `FRIDAY_MASTER_KEY` like the refresh token. A claim refresh replaces it when the provider sends a new one. Sessions started before this change have none, and get the bare end-session URL as today.
- The refusal page after a login (not in a Friday group, a conflicting email, a disabled account) uses the ID token from that login. Friday doesn't store it.
- A new optional `FRIDAY_AUTH_PROVIDER_NAME` (for example `Authentik` or `Okta`) is the name Friday shows for the login provider. Without it, the text says "your login provider". This affects the logged-out page, the login refusal page and the help text on the Users page. `/api/me` reports the name so the portal can show it.
- Docs: the README's login section becomes provider-neutral and adds a short guide for running Friday behind Okta (issuer, groups claim, refresh token grant and idle window, sign-out). `.env.example` documents the new variable, and `deploy/k8s.yaml` sets it to `Authentik` so the homelab keeps its wording.

Not changing: the login flow itself, how Friday validates tokens, the group and role rules, and which users exist. Moving an existing install from one provider to another (users are keyed on issuer and subject) is out of scope.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `user-auth`: configuration gains `FRIDAY_AUTH_PROVIDER_NAME`; sessions also keep the sealed ID token; the end-session URL from `POST /auth/logout` and on the no-access page carries `id_token_hint`; `/api/me` reports the provider's name; the Users page's help text names the configured provider instead of Authentik.
- `portal-shell`: the user menu's logged-out page names the configured provider, or "your login provider", instead of Authentik.

## Impact

- Core: `packages/core/src/auth/` (`config.ts` for the name; `oidc.ts`, which returns the raw ID token from login and refresh and builds the end-session URL with a hint; `sessions.ts`, which seals and reads the ID token; `auth.ts`, which stores the refreshed ID token; `routes.ts` for the logout response and the neutral page text; `user-routes.ts` for `/api/me`). There is a core migration in `storage/db.ts` that adds three nullable columns to `sessions` (the next free version: `llm-providers` plans to take 15, so the number is settled at merge time).
- Portal: `shell/LoggedOut.vue`, `composables/useSession.ts`, `lib/auth.ts` (`Me`), `pages/settings/UsersPage.vue`.
- API: `/api/me` gains `authProvider` (string or null). `POST /auth/logout` keeps its shape, but its `endSessionUrl` may now carry a query string.
- Docs and deploy: `README.md`, `.env.example`, `deploy/k8s.yaml`, the auth paragraph of `openspec/config.yaml`.
- Deploy risk: the migration only adds nullable columns, and an older image ignores them. The deploy isn't risky.
- Other changes in flight: `llm-providers` and `per-user-calendars` also add core migrations. Whichever change merges later renumbers its migration.
