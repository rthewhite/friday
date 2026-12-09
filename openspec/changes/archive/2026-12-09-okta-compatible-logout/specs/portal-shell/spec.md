## MODIFIED Requirements

### Requirement: User menu

The sidebar SHALL end with a user menu showing the current user's name and role. It SHALL offer `Log out`, which posts `/auth/logout` and then shows a logged-out page with a link to log in again. When the logout response holds the provider's end-session URL, the page SHALL also link to it, so the user can log out at the provider too. The page SHALL name the provider by the `authProvider` that `/api/me` reported for the user who logged out, or say "your login provider" when that was null. It SHALL NOT name a provider that isn't configured. Without configured authentication, the menu SHALL show the dev user and no `Log out`.

#### Scenario: Log out
- **WHEN** a user chooses `Log out`
- **THEN** their session ends and the logged-out page is shown

#### Scenario: Dev user
- **WHEN** the portal runs without configured authentication
- **THEN** the menu shows `Dev` and offers no `Log out`

#### Scenario: Named provider
- **WHEN** `authProvider` is `Okta` and the user logs out
- **THEN** the logged-out page says their Okta login is still active and offers `Log out of Okta`, linking to the end-session URL from the logout response

#### Scenario: Unnamed provider
- **WHEN** `authProvider` is null and the user logs out
- **THEN** the logged-out page speaks of "your login provider" and never of Authentik
