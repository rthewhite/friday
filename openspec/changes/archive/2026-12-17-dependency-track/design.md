# Design

## Context

Dependency-Track 5 is GA (5.2.3 on 2026-12-09; the v4 line continues as 4.14.x). The API facts below were checked in the 5.2.3 source (`apiserver/src/main/java/org/dependencytrack/resources/v1/*Resource.java`, `api/src/main/openapi/`), because the published `/docs/next` API reference is rendered from the live server's OpenAPI document:

- Auth: `X-Api-Key` header (team API keys, or v5 service accounts `svc:*` with their own keys). Unauthenticated `GET /api/version`.
- `GET /api/v1/vulnerability/source/{source}/vuln/{vulnId}` (VIEW_PORTFOLIO): 404 when unknown; the record carries `aliases` (built by `JSONB_VULN_ALIASES`), EPSS, `isKev`/kev, severity, CVSS v3/v4. Sources: NVD, GITHUB, OSV, VULNDB, OSSINDEX, SNYK, INTERNAL, CX, JVN, UNKNOWN.
- `GET /api/v1/vulnerability/source/{source}/vuln/{vulnId}/projects` (VIEW_PORTFOLIO): affected projects with only `uuid, name, version, active, affectedComponentUuids`, without analysis state. An unknown vulnerability gives 200 with an empty list.
- `GET /api/v1/finding` (VIEW_VULNERABILITY): portfolio findings, paginated (`pageNumber`, `pageSize`, default 100, `X-Total-Count` plus `X-Total-Count-Type`), filters `showSuppressed`, `showInactive`, `severity`, `analysisStatus`, `textSearchField` (`VULNERABILITY_ID`, `COMPONENT_NAME`, `PROJECT_NAME`, ...) and `textSearchInput`. The text filter is a SQL `LIKE '%input%'` on the vulnerability's own id, so aliases don't match and substrings do. Each row has `component{uuid,name,group,version,purl,project,projectName,projectVersion}`, `vulnerability{uuid,source,vulnId,title,severity,severityRank,cvssV3BaseScore,cvssV4Score,epssScore,isKev,aliases[{cveId,ghsaId,osvId,...}],published}` and `analysis{state,isSuppressed,detail}`.
- `GET /api/v1/finding/project/{uuid}` (VIEW_VULNERABILITY): `suppressed` flag, paginated like the above.
- `GET /api/v1/analysis?project=&component=&vulnerability=` (VIEW_VULNERABILITY, 404 "No analysis exists") and `PUT /api/v1/analysis` (VULNERABILITY_ANALYSIS or VULNERABILITY_ANALYSIS_UPDATE) with `{project, component, vulnerability, analysisState, analysisJustification, analysisResponse, analysisDetails, comment, isSuppressed}`. States: EXPLOITABLE, IN_TRIAGE, FALSE_POSITIVE, NOT_AFFECTED, RESOLVED, NOT_SET. Justifications and responses as listed in the spec.
- Projects: `GET /api/v1/project/lookup?name=&version=`, `GET /api/v1/project/concise?name=&active=` (exact filters), `GET /api/v1/project?searchText=&excludeInactive=` (substring), `GET /api/v1/project/{uuid}` (tags, classifier, `isLatest`, `lastBomImport`).
- Components: `GET /api/v1/component/identity` is deprecated in v5 "for removal", in favour of `GET /api/v2/components` (`name_contains`, `version_contains`, `purl_prefix`, `project_state=ACTIVE`, `limit` ≤ 1000, `page_token`, response `{items[{uuid,name,group,version,purl,project{uuid,name,version}}], total, next_page_token}`).
- Metrics: `GET /api/v1/metrics/portfolio/current`, `GET /api/v1/metrics/project/{uuid}/current` (VIEW_PORTFOLIO).

The module follows `modules/travel` and `modules/spotify`: a small client over an injectable `fetch` with typed errors, config read per call, and tool handlers that throw for errors (the registry turns a throw into `{ error }` with `INTERRUPT`). The preview-and-confirm triage copies the calendar's `TokenStore` (`modules/calendar/src/tokens.ts`) and `EventHandles` (`src/handles.ts`).

## Goals / Non-Goals

**Goals:**
- One tool call answers "are we vulnerable to X, and where", including findings recorded under an alias (GHSA, OSV).
- Results small enough to read out by voice, with refs for follow-up triage.
- An API key with read permissions only is enough for the read tools. Triage works only when the key also has `VULNERABILITY_ANALYSIS_UPDATE`.

**Non-Goals:**
- Caching portfolio data, or a local index of it. Every call asks Dependency-Track.
- Retrying failed requests. A failed call fails the tool, and the user asks again.
- Anything listed as out of scope in the proposal.

## Decisions

### Portfolio findings, not the "affected projects" endpoint

`dtrack_vulnerability_impact` reads `GET /api/v1/finding?textSearchField=VULNERABILITY_ID&textSearchInput=<id>&showSuppressed=true` for each id. The obvious endpoint, `.../vuln/{id}/projects`, is cheaper, but it has no analysis state or suppression, and no component names (only UUIDs). Without those, Friday can't tell open findings from triaged ones, and that difference is the point of the question. The findings rows carry the project name and version, the component and the analysis in one paginated response. `showInactive` stays false, so inactive projects are left out. The client drops rows whose `vulnerability.vulnId` doesn't equal a searched id exactly, because the server matches substrings. It reads pages of 100 and stops at 500 rows (`incomplete: true` in the result).

Alternative: `GET /api/v1/finding/grouped`. It groups by vulnerability, not by project, so it doesn't answer "where".

### Alias resolution before the search

A CVE often reaches a project as a GitHub or OSV advisory (for example a Maven component matched by GitHub advisories). Searching only the CVE id would then say "not affected" when the project is affected. So the tool first looks up the id's record concurrently in the plausible sources (CVE: NVD, GITHUB, OSV; GHSA: GITHUB, OSV; others: OSV), where 404 counts as absent. It collects every id from the records' `aliases` (`cveId`, `ghsaId`, `osvId`, `snykId`, `sonatypeId`, `vulnDbId`) and searches findings for each one, at most 10 ids. The details shown come from the first record found, in source order. Findings of the same component and vulnerability UUID are counted once.

Limitation: when the source holding the CVE isn't mirrored and the finding's own record doesn't list the CVE as an alias, the finding is missed. The result's "only covers projects whose SBOM is in Dependency-Track" note doesn't cover that case. Dependency-Track's own UI has the same blind spot, because its vulnerability search uses the same id match.

### Project details for "hosts"

The finding rows have no tags or classifier. For the listed projects only (at most 25 affected and 10 triaged), the tool reads `GET /api/v1/project/{uuid}`, 4 at a time, and adds `tags` and `classifier`. When one of those reads fails, the project is still listed without them. Projects aren't mapped to hosts (the user's portfolio has no fixed convention). The names and tags are given as they are, and the tool description says projects can be hosts, images or applications.

### Component search on API v2

`dtrack_find_component` uses `GET /api/v2/components`, because the v1 identity endpoint is deprecated for removal in v5 and does exact-match lookups only. It sends `name_contains` or `purl_prefix`, plus `version_contains` and `project_state=ACTIVE`, `limit=500`, without following `next_page_token`, and groups the results by `project.uuid`. The total comes from `total`.

### Project resolution

With a version: `/project/lookup`. Without one: `/project/concise?name=<exact>&active=true`, and when that returns several versions, the one with `isLatest`, else the most recent `lastBomImport`. With no exact match: `/project?searchText=<text>&excludeInactive=true&pageSize=11`. One result is used, and several are refused with the names. Counts come from `/metrics/project/{uuid}/current`. Findings come from `/finding/project/{uuid}` (`suppressed=true` only for `includeSuppressed`) with `sortName=vulnerability.severity&sortOrder=desc`, at most 500 rows read. A live host had 1,409 findings: unsorted, the first 500 held 36 of its 69 criticals, so the server-side sort is what makes the cap safe (5.2.1 refuses `vulnerability.severityRank` as a sort field and sorts `vulnerability.severity` by rank, stable across pages). They are filtered by `minSeverity` and closed state, sorted by severity and then id in the client, and cut to 50. Past the cap, the list is still complete for a `minSeverity` the rows read already go below.

### Refs and tokens, as in the calendar

`FindingRefs` maps `f` plus 4 characters (alphabet `abcdefghijkmnpqrstuvwxyz23456789`) to `{ projectUuid, componentUuid, vulnUuid, project label, component label, vulnId }`. It is keyed by the three UUIDs so the same finding keeps its ref, has a 2-hour TTL refreshed on every listing, and is LRU-bounded at 2000. That is twice the calendar's bound, because one impact query can list hundreds of findings. Refs keep UUIDs out of the model's hands, and a triage call can only aim at something Friday showed.

`TokenStore` holds `{ userId, findings, decision, before[] }` under a 6-character token for 5 minutes, single use. `take(token, userId)` refuses another user's token with the same message as an unknown one, so a token reveals nothing. It doesn't use it up either, so one user can't cancel another's pending confirmation. This follows the direction `per-user-calendars` takes for `calendar_confirm`. Calls without a user (a device session before an owner is recorded) share the `null` user.

### Optimistic check instead of a conditional write

`PUT /api/v1/analysis` has no ETag or version. Before each write, `dtrack_confirm` re-reads the analysis and compares state and suppression with the preview's `before`. A difference skips the finding. The window between that read and the write is small, so this is acceptable for triage. Writes are sequential, so the audit trail stays in preview order and the server isn't hit in parallel.

### Triage tools stay off the agent channel

An agent's `approve` mode parks the exact call and runs it later. A confirmation token would have expired by then, and an `auto` agent could preview and confirm on its own. So `dtrack_set_analysis` and `dtrack_confirm` are offered on voice and chat only. Agents get the read tools, which is enough for a scheduled "new criticals" report. If agent triage is wanted later, it needs a single direct write tool for `approve` mode, which is out of scope here.

### Version check

`GET /api/version` (no auth) is read once per normalised `DTRACK_URL`. When it says major < 5, every tool fails with the version-4 message (v4's `/api/v1` differs in pagination, the 404-vs-empty behaviour and search). When it can't be read, the module goes ahead and lets the real request fail or succeed. The answer is cached until the URL changes. A failed read is not cached, so it is retried on the next call.

### Errors

`DtrackError` kinds, following Spotify's: `credential` (401), `permission` (403, carrying the permission the request needs, set per call site), `not_found`, `redirect`, `version`, `unavailable` (timeouts, network errors, unreadable JSON, other statuses). The key is sent only in the header, and the client also redacts it from any text it quotes, in case a proxy echoes headers. Requests use `redirect: "manual"`: a 3xx (or an opaque redirect) is a `redirect` error. This is the same no-forwarding rule as the OpenAI adapter's `redirect: "error"`, but with a clearer message. Timeout: `AbortSignal.timeout(15_000)` per request. Several requests in one call (lookups, pages, project details) each get the full 15 s. The tool-call timeout of the channel stays the outer bound.

### Result shaping for voice

Results leave out UUIDs, descriptions, references, CVSS vectors and empty fields. Dates are `YYYY-MM-DD`. Severity is upper case as Dependency-Track gives it. Sorting is done in the module, so the model can read from the top.

## Risks / Trade-offs

- [The alias JSON shape or a field name differs on a live 5.2 server from what the source suggests] → The fake server's fixtures are recorded from a real 5.2 instance in task 2.1. If one isn't reachable from the worktree, they are built from the 5.2.3 source and marked as such, and the first real call is checked by hand before archiving.
- [A big portfolio makes one impact query read 500 findings over 5 pages, plus up to 35 project reads] → The caps keep a voice turn bounded. The result says when it is incomplete. The project reads run 4 at a time.
- [Search by substring matches too much (`CVE-2021-4422` also gives `CVE-2021-44228`)] → Exact filtering in the client, with a test.
- [Portfolio access control hides projects from the key's team, so "not affected" is wrong for those] → The README says to give the key's team access to the whole portfolio, or `PORTFOLIO_ACCESS_CONTROL_BYPASS`. A 403 on a project names portfolio access control.
- [A triage write by voice from a misheard request] → Preview first, a 5-minute single-use token bound to the user, a required reason, an audit comment naming the user, and the option to limit the triage tools to chosen users.
- [The module is `failed` on Friday instances without Dependency-Track] → Same as travel: turn it off under System > Modules. The README says so.

## Migration Plan

No data migration. Deploy as usual, then set `DTRACK_URL` and `DTRACK_API_KEY` in Settings > Configuration and reload the module once. Rollback: the previous image, since nothing is stored.

## Open Questions

- The URL of the work Dependency-Track instance and whether Friday's pod can reach it. This only affects deployment, not the module.
