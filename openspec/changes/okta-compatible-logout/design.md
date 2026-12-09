# Design

## Context

See proposal.md (Why). Today:

- `OidcClient` (`packages/core/src/auth/oidc.ts`) reads `end_session_endpoint` from discovery, and `endSessionUrl()` returns it as is. `finish()` and `refresh()` check the ID token but return only the claims and the refresh token, so the raw ID token is dropped.
- `POST /auth/logout` (`routes.ts`) ends the session first and then answers `{ endSessionUrl }`. The callback's refusal pages (`noAccess`) link to the same bare URL.
- `SessionStore` (`sessions.ts`) seals only the refresh token (`encrypt(masterKey, "auth", "session/refresh_token", …)`), in `refresh_token_ct/iv/tag`.
- The portal keeps `me` from `/api/me` in `useSession.ts`. It clears `me` on logout and shows `LoggedOut.vue` with `endSessionUrl`.
- "Authentik" is hard-coded in `routes.ts` (refusal text and link label), `LoggedOut.vue` and `UsersPage.vue`.

Okta's `/logout` requires `id_token_hint`. Okta's docs say an expired but otherwise valid ID token is accepted, as long as its subject matches the Okta session. That matters here, because ID tokens live about an hour and Friday refreshes claims only once a day, so a stored ID token is nearly always expired by the time someone logs out.

## Goals / Non-Goals

**Goals:**
- A provider logout link that works on Okta and keeps working on Authentik.
- No product name in user-facing text unless the operator sets one.

**Non-Goals:**
- `post_logout_redirect_uri`, which brings the browser back to Friday after the provider's logout. Both providers would need it registered, and Friday's logged-out page is gone by then anyway. It can come later.
- Back-channel or front-channel logout, where the provider ends Friday's session.
- Ending the provider session automatically when someone logs out of Friday. It stays a link the user chooses, as the user-auth spec requires.
- Provider-specific code paths. Everything stays plain OIDC.

## Decisions

### Friday builds the hinted URL on the server

`OidcClient.endSessionUrl(idTokenHint?: string)` takes the discovered endpoint. It returns `undefined` when the endpoint is missing or isn't an http(s) URL, appends `id_token_hint=<encodeURIComponent(token)>` to the endpoint's query as it is (not through `URLSearchParams`, which would re-encode the endpoint's own parameters), and returns the string. The portal never builds it.

*Alternative:* return the endpoint and the ID token separately and let the portal join them. That spreads the logic across two places and gains nothing, because the token reaches the browser either way.

### The ID token goes to the browser inside the URL

The logout response's `endSessionUrl` carries the token, and so does the refusal page's link. The token belongs to the person receiving it. Its audience is Friday's client id, and Friday never accepts an ID token as a credential. A GET redirect to the provider puts it in the URL whatever Friday does, so this adds no exposure beyond what RP-initiated logout always has.

*Alternative:* a Friday route (`GET /auth/end-session`) that reads the hint from a short-lived HttpOnly cookie set at logout and redirects. It keeps the token out of page script, but it adds a cookie, a route and an expiry for a token the user already holds. Rejected as machinery without a real gain.

### Store the latest ID token per session, sealed

A core migration adds `id_token_ct`, `id_token_iv` and `id_token_tag` (nullable BLOBs) to `sessions`. The token is sealed with the master key under AAD `auth` / `session/id_token`, apart from the refresh token's AAD, so neither ciphertext can be swapped for the other. `SessionStore.create(userId, refreshToken?, idToken?)` stores it, `idToken(id)` reads it (undefined when missing or unreadable, like `refreshToken`), and `markRefreshed(id, refreshToken?, idToken?)` replaces it when the refresh brought one. Sealing follows the existing pattern. The token carries the user's email, name and groups, and `friday.db` is not meant to hold those in readable form outside the users table.

`OidcClient.finish()` returns `idToken` (the raw JWT it already checked), and `refresh()` returns `idToken` when the response has one. `Auth.refreshClaims` passes it to `markRefreshed`. The unreachable path (`replaceRefreshToken`) leaves the ID token as it is.

*Alternative:* don't store anything, and offer a hinted link only on the refusal page, where the login's token is at hand. The portal's logout, the main path, would still fail on Okta. Rejected.

### Logout reads the hint before it ends the session

`POST /auth/logout` resolves the cookie to a session id, reads `sessions.idToken(id)`, ends the session, and then answers `endSessionUrl` with that hint. A request without a session gets the bare endpoint, as today.

### Refusal pages use the token from that login

In the callback, the three refusals (no Friday group, conflicting email, disabled user) build their link with `result.idToken`. Nothing is stored for them.

### Provider name: env, `/api/me`, captured by the portal

`authMode` reads `FRIDAY_AUTH_PROVIDER_NAME` (trimmed, empty means unset) into `OidcSettings.providerName`. `Auth` exposes it, and `/api/me` reports `authProvider` (null in dev mode or when unset). `useSession.logout()` copies `me.authProvider` into `loggedOut` before it clears `me`, so `LoggedOut.vue` doesn't need another request. The server pages and the portal share the same fallback wording, "your login provider" ("Log out at your login provider" for the link). The name is plain text: `page()` escapes it, and Vue interpolation escapes it.

*Alternative:* derive the name from the issuer host. That gives names like `auth.thewhite.nl` or `dev-123.okta.com`, which are worse than the neutral wording. Rejected.

### No `client_id` parameter

RP-Initiated Logout allows `client_id`, but Okta's docs ask only for `id_token_hint`, and it's unclear how either provider treats both together. Friday sends only the hint. If a provider turns out to need `client_id`, it can be added later without a spec change to the hint itself.

## Risks / Trade-offs

- [Authentik rejects an expired `id_token_hint` and the homelab's "Log out of Authentik" link breaks] → Task 6.1 checks it against the homelab's Authentik before merging. If Authentik rejects it, stop and revisit (for example, send the hint only when the ID token hasn't expired) instead of shipping.
- [Okta rejects a stored hint despite its docs, for example after its keys rotate] → Okta shows its error page. Friday's own logout has already succeeded, so the user is logged out of Friday either way. The README's Okta section says that signing out of the Okta dashboard always works.
- [ID tokens in URLs end up in browser history and the provider's access logs] → This is inherent to RP-initiated logout over GET. The token is the user's own and expired. Friday itself never logs it, and tests check the log output for that.
- [Sessions from before the migration have no ID token] → They get the bare URL until their next daily refresh, if the provider returns an ID token on refresh (Okta and Authentik do with `openid` granted), or until the next login. On Authentik the bare URL keeps working as today.
- [Larger rows] → An ID token is 1–3 KB per session, which is negligible.

## Migration Plan

- One core migration: `ALTER TABLE sessions ADD COLUMN id_token_ct BLOB` (likewise `_iv` and `_tag`). Its number is the next free one at merge time. `llm-providers` plans to take 15, so this one is probably 16.
- Deploy: set `FRIDAY_AUTH_PROVIDER_NAME=Authentik` in `deploy/k8s.yaml` (a plain `env` value, not a secret), so the homelab's wording stays the same.
- Rollback: the previous image ignores the new columns and the new variable. Not a risky deploy; no backup is needed under CLAUDE.md's rules.
