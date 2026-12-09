## ADDED Requirements

### Requirement: The provider's end-session URL carries an ID token hint

Wherever Friday offers a link to log out at the provider, the URL SHALL be the `end_session_endpoint` from the provider's discovery document, with the parameters it already has, plus `id_token_hint` set to the ID token that link belongs to, when Friday has one. Without an ID token, the URL SHALL be the bare end-session endpoint. When the provider advertises no end-session endpoint, or it is not an `http` or `https` URL, no link SHALL be offered. Friday SHALL NOT add `post_logout_redirect_uri`. An ID token SHALL NOT be written to the log. It SHALL only be sent to the browser of the user it belongs to, as part of this URL.

#### Scenario: Session with an ID token
- **WHEN** the provider advertises `https://idp.example/oauth2/default/v1/logout` and the session's latest ID token is `eyJ...`
- **THEN** the end-session URL is `https://idp.example/oauth2/default/v1/logout?id_token_hint=eyJ...`

#### Scenario: Endpoint with its own query
- **WHEN** the provider advertises `https://idp.example/logout?tenant=home`
- **THEN** the end-session URL keeps `tenant=home` and adds `id_token_hint`

#### Scenario: Session from before ID tokens were kept
- **WHEN** a session has no stored ID token and its user logs out
- **THEN** the end-session URL is the bare end-session endpoint

#### Scenario: No end-session endpoint
- **WHEN** the provider's discovery document has no `end_session_endpoint`
- **THEN** no link to log out at the provider is offered

## MODIFIED Requirements

### Requirement: Authentication is configured through the environment

Core SHALL read its OpenID Connect settings from `FRIDAY_AUTH_ISSUER` (the provider's issuer URL), `FRIDAY_AUTH_CLIENT_ID` and `FRIDAY_AUTH_CLIENT_SECRET`, and the group names from `FRIDAY_AUTH_USER_GROUP` (default `friday-users`) and `FRIDAY_AUTH_ADMIN_GROUP` (default `friday-admins`). Authentication SHALL count as configured when `FRIDAY_AUTH_ISSUER` is set. When it is configured, core SHALL refuse to start, with an error naming the missing key, when `FRIDAY_AUTH_CLIENT_ID`, `FRIDAY_AUTH_CLIENT_SECRET` or `FRIDAY_MASTER_KEY` is missing. The redirect URI SHALL be `<FRIDAY_PUBLIC_URL>/auth/callback`, without a doubled slash. When authentication is configured and `FRIDAY_PUBLIC_URL` is unset, core SHALL refuse to start. The optional `FRIDAY_AUTH_PROVIDER_NAME` SHALL be the provider's name as Friday shows it to users, trimmed, as plain text. When it is unset or empty, or authentication is not configured, Friday SHALL name no provider and say "your login provider" instead.

#### Scenario: Complete configuration
- **WHEN** the issuer, client id, client secret, master key and `FRIDAY_PUBLIC_URL=https://friday.thewhite.nl` are set
- **THEN** core starts with authentication enabled and uses `https://friday.thewhite.nl/auth/callback` as redirect URI

#### Scenario: Missing client secret
- **WHEN** `FRIDAY_AUTH_ISSUER` is set and `FRIDAY_AUTH_CLIENT_SECRET` is not
- **THEN** core exits at startup with an error naming `FRIDAY_AUTH_CLIENT_SECRET`

#### Scenario: Missing master key
- **WHEN** authentication is configured and `FRIDAY_MASTER_KEY` is not set
- **THEN** core exits at startup with an error naming `FRIDAY_MASTER_KEY`

#### Scenario: Provider named
- **WHEN** authentication is configured with `FRIDAY_AUTH_PROVIDER_NAME=Okta`
- **THEN** the pages that mention the provider name Okta

#### Scenario: Provider not named
- **WHEN** authentication is configured and `FRIDAY_AUTH_PROVIDER_NAME` is unset
- **THEN** the pages that mention the provider say "your login provider" and never "Authentik"

### Requirement: Only members of Friday's groups get in

A login SHALL succeed only when the `groups` claim contains the user group or the admin group. Otherwise core SHALL answer the callback with a 403 page saying the account has no access to Friday and that an admin has to add it to a Friday group at the provider (named as in "Authentication is configured through the environment"). The page SHALL link to log out at the provider, with the ID token of that login as its hint (see "The provider's end-session URL carries an ID token hint"). Core SHALL start no session, SHALL NOT create a user, SHALL NOT store the ID token, and SHALL log the subject and the groups received. A missing `groups` claim SHALL count as no groups. The other refusals of the callback, for a conflicting email and for a disabled user, SHALL offer the same link.

#### Scenario: Not in a Friday group
- **WHEN** a person whose groups are `["family"]` completes the login
- **THEN** they see the no-access page, no session is started and no user is created

#### Scenario: Member group
- **WHEN** a person whose groups include `friday-users` completes the login
- **THEN** a session is started

#### Scenario: Switching accounts after a refusal
- **WHEN** a person not in a Friday group is refused, and the provider advertises an end-session endpoint
- **THEN** the no-access page links to that endpoint with `id_token_hint` set to the ID token of their refused login

### Requirement: Sessions are kept by Friday

A successful login SHALL start a session identified by a random token of at least 256 bits. Core SHALL store only the token's SHA-256 hash, the user, the provider's refresh token and the latest ID token the provider issued for the session (both encrypted with `FRIDAY_MASTER_KEY`), and the times it was created, last used and last refreshed. The cookie SHALL be named `__Host-friday_session` with `Secure`, `HttpOnly`, `SameSite=Lax` and `Path=/`. When the public URL is plain `http`, it SHALL be named `friday_session`, without `Secure`.
- A session SHALL end when it has not been used for 30 days.
- When a session's claims were last refreshed more than 24 hours ago, the next request SHALL first refresh them with the refresh token. Core SHALL update the user from the new claims, applying the group rule. When the refresh brings a new ID token, it SHALL replace the stored one.
- When the provider refuses the refresh, or the user is no longer in a Friday group, the session SHALL end and the request SHALL be answered as having no session.
- When the provider can't be reached, the session SHALL be kept and refreshing SHALL be retried on a later request.
- A request with an unknown, ended or malformed session cookie SHALL be answered as having no session.

#### Scenario: Idle session
- **WHEN** a session was last used 31 days ago
- **THEN** the next request with its cookie is answered as having no session

#### Scenario: Removed in the provider
- **WHEN** a user's session is 25 hours past its last refresh and the provider refuses the refresh token
- **THEN** the session ends and the request gets 401

#### Scenario: Provider down
- **WHEN** a session is due for a refresh and the provider can't be reached
- **THEN** the request is handled with the existing session, and the refresh is tried again later

#### Scenario: Token not stored
- **WHEN** a session is started
- **THEN** `friday.db` holds the token's hash, not the token

#### Scenario: ID token sealed
- **WHEN** a session is started from a login whose token response held an ID token
- **THEN** `friday.db` holds that ID token only in encrypted form

#### Scenario: Refreshed ID token
- **WHEN** a session's claims are refreshed and the provider's response holds a new ID token
- **THEN** a later logout's end-session URL carries the new ID token

### Requirement: Users can log out

`POST /auth/logout` SHALL end the current session, clear the cookie and answer 200 with `{ "endSessionUrl": <url or null> }`, also without a session. The URL SHALL be the provider's end-session URL when the provider advertises one, so the portal can offer it. It SHALL carry the session's latest ID token as `id_token_hint`, read before the session ends (see "The provider's end-session URL carries an ID token hint"). Without a session, the URL SHALL have no hint. It SHALL be subject to the cross-origin rule of `http-server`. It SHALL NOT end the session at the provider.

#### Scenario: Log out
- **WHEN** a logged-in user posts `/auth/logout`
- **THEN** the session is ended, the cookie is cleared, and a later request with the old cookie gets 401

#### Scenario: Cross-site logout
- **WHEN** a request to `POST /auth/logout` carries `Origin: https://evil.example`
- **THEN** the response is 403 and the session is kept

#### Scenario: Okta-style end-session endpoint
- **WHEN** a user whose session holds an ID token posts `/auth/logout`, and the provider advertises an end-session endpoint
- **THEN** `endSessionUrl` is that endpoint with `id_token_hint` set to the session's ID token

#### Scenario: Logout without a session
- **WHEN** a request without a session cookie posts `/auth/logout`
- **THEN** the response is 200 and `endSessionUrl` is the bare end-session endpoint, or null

### Requirement: Users API

Core SHALL serve:
- `GET /api/me`: the current user's `id`, `name`, `email`, `role` and `owner` (boolean), `authEnabled`, and `authProvider`, the configured provider name or null.
- `GET /api/users` (admin): every user with `id`, `name`, `email`, `role`, `owner`, `disabled`, `firstLoginAt` and `lastLoginAt`.
- `POST /api/users/:id/disable` and `POST /api/users/:id/enable` (admin): answer with the user.

Unknown ids SHALL respond 404. No response SHALL contain a session token, a refresh token or a subject. The only response that may contain an ID token is the end-session URL of the user's own logout or refused login.

#### Scenario: Who am I
- **WHEN** a member requests `GET /api/me`
- **THEN** the response holds their id, name, email, role `member` and `owner: false`

#### Scenario: Provider name reported
- **WHEN** `FRIDAY_AUTH_PROVIDER_NAME=Okta` is set and a user requests `GET /api/me`
- **THEN** the response holds `authProvider: "Okta"`

#### Scenario: List users
- **WHEN** an admin requests `GET /api/users`
- **THEN** each user is listed with role, owner flag, disabled flag and login times, and no tokens

### Requirement: Users page

The portal SHALL provide `System > Users` at `/settings/users` for admins. It SHALL show one table row per user: a status dot (active or disabled), name, email, role, an `owner` badge for the owner, and first and last login. Clicking a row SHALL open a drawer with `Disable` (with confirmation) or `Enable`. The drawer SHALL NOT offer `Disable` for the current user or the dev user. Help text SHALL explain that users appear after their first login, and that access and roles are managed in Friday's groups at the login provider, named by `authProvider` from `/api/me`, or "your login provider" when it is null.

#### Scenario: Disable from the page
- **WHEN** an admin opens member `Sanne` on the Users page and confirms `Disable`
- **THEN** the row for `Sanne` shows the disabled status

#### Scenario: Own row
- **WHEN** an admin opens their own row
- **THEN** no `Disable` action is offered

#### Scenario: Help text names the provider
- **WHEN** `authProvider` is `Okta` and an admin opens the Users page
- **THEN** the help text says access and roles are managed in Friday's groups in Okta
