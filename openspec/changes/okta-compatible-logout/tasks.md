# Tasks

## 1. Provider name in configuration and /api/me

- [x] 1.1 Read `FRIDAY_AUTH_PROVIDER_NAME` in `authMode` (`packages/core/src/auth/config.ts`) into `OidcSettings.providerName`: trimmed, and empty counts as unset. Verify with new cases in `packages/core/test/auth-config.test.ts` (set, unset, whitespace only).
- [x] 1.2 Expose the name through `Auth`, and add `authProvider` (string or null; null in dev mode) to `GET /api/me` in `user-routes.ts`. Verify in `packages/core/test/users-api.test.ts` that `authProvider` is `"Okta"` when it is set, null when it is unset, and null for the dev user.

## 2. Keep the ID token per session and build the hinted end-session URL

- [x] 2.1 Add the core migration (next free version in `packages/core/src/storage/db.ts`) that adds nullable `id_token_ct`, `id_token_iv` and `id_token_tag` BLOB columns to `sessions`. Verify that the migration tests pass and that an existing database with sessions migrates with the new columns null.
- [x] 2.2 Seal the ID token in `SessionStore` under AAD `auth` / `session/id_token`: `create(userId, refreshToken?, idToken?)`, `idToken(id)` (undefined when missing or unreadable), and `markRefreshed(id, refreshToken?, idToken?)` replacing it, while `replaceRefreshToken` leaves it alone. Verify in `packages/core/test/session-store.test.ts` that the row holds no plaintext JWT, that it round-trips, that a refresh replaces it, that an older session without one returns undefined, and that a refresh-token ciphertext can't be read as the ID token.
- [x] 2.3 Make `OidcClient.finish()` return the raw `idToken`, make `refresh()` return `idToken` when the token response has one, and change `endSessionUrl(idTokenHint?)` to add `id_token_hint` to the discovered endpoint, keeping its query and returning undefined for a missing or non-http(s) endpoint. Verify with OIDC tests against `oidc-fixture.ts`: a hint is added, an existing query is kept, no hint gives the bare URL, a missing endpoint gives undefined, and a `javascript:` endpoint gives undefined.

## 3. Logout, refusal pages and refresh use the hint, with neutral wording

- [x] 3.1 In the callback, store `result.idToken` with the new session, and build the refusal pages' link (no group, conflicting email, disabled user) with that login's ID token. Verify in `packages/core/test/auth-flow.test.ts` that the no-access page links to the fixture's end-session endpoint with `id_token_hint` set to that login's ID token, and that no session or user row is created.
- [x] 3.2 Make `POST /auth/logout` read the session's ID token before it ends the session, and answer `endSessionUrl` with the hint. Verify in auth-flow tests that after a login, `endSessionUrl` carries the session's ID token; that without a session it is the bare endpoint; and that the cross-origin 403 still keeps the session.
- [x] 3.3 Store the refreshed ID token in `Auth.refreshClaims` (`markRefreshed`). Verify in `packages/core/test/auth-session.test.ts` that after a claim refresh with a new ID token from the fixture, logout's `endSessionUrl` carries the new token.
- [x] 3.4 Replace "Authentik" in `routes.ts` with the configured name, or "your login provider" / "Log out at your login provider to use another account" when it is unset. Verify with auth-flow tests for both cases, and with `grep -rn Authentik packages/core/src` finding no user-facing text.
- [x] 3.5 Check that no log line contains an ID token. Verify with a test that captures the auth log during login, refresh, refusal and logout, and asserts that the fixture's ID tokens never appear in it.

## 4. Portal wording

- [ ] 4.1 Add `authProvider: string | null` to `Me` (`packages/portal/src/lib/auth.ts`), and have `useSession.logout()` put it in `loggedOut` before clearing `me`. Verify in `packages/portal/test/auth.test.ts` that `loggedOut` holds the end-session URL and the provider name.
- [ ] 4.2 Make `LoggedOut.vue` name the provider ("Your Okta login is still active", `Log out of Okta`) or speak of "your login provider" when it is null, and show the provider link only with an end-session URL. Verify with a component test that covers named, unnamed and no-URL.
- [ ] 4.3 Make the help text on `UsersPage.vue` name `me.authProvider`, or "your login provider". Verify with a component test, or a case in `packages/portal/test/users.test.ts`, and with `grep -rn Authentik packages/portal/src` finding nothing.

## 5. Docs and deploy

- [ ] 5.1 Make the README's "Users and login" section provider-neutral, document `FRIDAY_AUTH_PROVIDER_NAME` and the hinted logout link, and add an "Okta" part: issuer (`…/oauth2/default` or the org URL, exactly as in discovery), a Web app with the Refresh Token grant and redirect `<public URL>/auth/callback`, a `groups` claim filtered to Friday's groups and included in any scope, the 7-day refresh idle window and how to raise it, and that signing out of Okta's dashboard always works. Verify that the section reads correctly and that every variable it names exists in `config.ts`.
- [ ] 5.2 Document `FRIDAY_AUTH_PROVIDER_NAME` in `.env.example` with neutral wording around it, set it to `Authentik` as a plain `env` value in `deploy/k8s.yaml`, and update the auth paragraph of `openspec/config.yaml` (stored ID token, hinted end-session URL, provider name). Verify with `kubectl apply --dry-run=client -f deploy/k8s.yaml` (or a YAML parse) and `openspec validate okta-compatible-logout --strict`.

## 6. Integration checks

- [ ] 6.1 With a dev server against the homelab's Authentik (needs the user: a localhost redirect URI on the `friday` provider, or a check after deploy), log in, wait until the ID token has expired (more than an hour), log out, and follow `Log out of Authentik`. Verify that Authentik ends its session and shows no error. If it rejects the expired hint, stop and revisit the design before merging.
- [ ] 6.2 Optional, needs an Okta developer tenant: set up Friday per the README's Okta section, then log in, log out and follow `Log out of Okta`. Verify that Okta ends its session without the 400 `id_token_hint` error, and that a user outside the Friday groups gets the no-access page with a working Okta logout link.
