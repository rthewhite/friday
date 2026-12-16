# Spec Delta

## MODIFIED Requirements

### Requirement: Settings section

The sidebar's `System` section SHALL contain `Modules`, `Configuration`, `Models`, `Connections`, `Voice devices`, `Alerts`, `Remote modules`, `Jobs` and `Users`, routing to `/settings/modules`, `/settings/config`, `/settings/models`, `/settings/connections`, `/settings/devices`, `/settings/alerts`, `/settings/keys`, `/settings/jobs` and `/settings/users`. A member who opens a route under `/settings/` SHALL see a page saying it is for admins only.

#### Scenario: Navigation
- **WHEN** an admin loads the portal
- **THEN** `System` shows all nine pages and they route to `/settings/modules`, `/settings/config`, `/settings/models`, `/settings/connections`, `/settings/devices`, `/settings/alerts`, `/settings/keys`, `/settings/jobs` and `/settings/users`

#### Scenario: Member opens a settings URL
- **WHEN** a member opens `/settings/config`, `/settings/models` or `/settings/modules` directly
- **THEN** the portal shows that the page is for admins only and requests no configuration
