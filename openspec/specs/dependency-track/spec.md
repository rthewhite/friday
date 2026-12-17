# dependency-track Specification

## Purpose

Lets Friday answer "are we vulnerable to this CVE, and where?" and related portfolio questions from an OWASP Dependency-Track 5 server, and record triage decisions on its findings after a confirmation step, as the `dependency-track` module.

## Requirements

### Requirement: Dependency-Track module and configuration

An in-process module with id `dependency-track` SHALL register `dtrack_vulnerability_impact`, `dtrack_find_component`, `dtrack_project_findings` and `dtrack_portfolio_summary` on the voice, chat and agent channels, and `dtrack_set_analysis` and `dtrack_confirm` on the voice and chat channels only. It SHALL declare `DTRACK_URL` (the API server's base URL) and secret `DTRACK_API_KEY` as required configuration keys, so it fails to load, with an error naming the missing keys, when either is unset. Changed values SHALL be used from the next call on, without a reload. No tool SHALL be owner-only; who may use the module, or only its triage tools, is set with module access.

#### Scenario: Not configured
- **WHEN** the module loads without `DTRACK_API_KEY`
- **THEN** it fails with an error naming `DTRACK_API_KEY` and registers no tools

#### Scenario: Configured
- **WHEN** the module loads with both keys set
- **THEN** the four read tools are offered on voice, chat and agent, and the two triage tools on voice and chat only

#### Scenario: Corrected key
- **WHEN** a call fails because the key was rejected and an admin then saves a new `DTRACK_API_KEY`
- **THEN** the next call uses the new key without reloading the module

#### Scenario: Triage limited to chosen users
- **WHEN** an admin restricts `dtrack_set_analysis` and `dtrack_confirm` to chosen users in the module's access settings
- **THEN** other members can still use the read tools but are not offered the triage tools

### Requirement: Connection to Dependency-Track

`DTRACK_URL` SHALL be an absolute `http` or `https` URL. A trailing slash and a trailing `/api` SHALL be ignored, so `https://dtrack.example/`, `https://dtrack.example/api` and `https://dtrack.example` reach the same API. Any other value SHALL fail the call with a message naming `DTRACK_URL`. Every request SHALL send the key in the `X-Api-Key` header, never in the URL. A request SHALL NOT follow redirects, so the key is never sent to another address. Every request SHALL time out after 15 seconds. The key SHALL NOT appear in logs, tool results or error messages.

The module SHALL support Dependency-Track 5 only. Before its first request to a URL, it SHALL read the server version from `GET /api/version`. When that reports a major version below 5, every tool SHALL fail with a message saying Friday needs Dependency-Track 5 and naming the version found. When the version can't be read, the call SHALL go ahead. The version SHALL be checked again when `DTRACK_URL` changes.

#### Scenario: URL with /api
- **WHEN** `DTRACK_URL` is `https://dtrack.example/api/`
- **THEN** a vulnerability lookup requests `https://dtrack.example/api/v1/vulnerability/source/NVD/vuln/CVE-2021-44228`

#### Scenario: Redirect refused
- **WHEN** the server answers a request with a redirect
- **THEN** the redirect is not followed and the tool fails saying Dependency-Track answered with a redirect, so `DTRACK_URL` probably needs to point at the API server

#### Scenario: Version 4 server
- **WHEN** `GET /api/version` reports `4.14.8`
- **THEN** the tool fails with a message that Friday needs Dependency-Track 5 and the server runs 4.14.8, and no other request is made

#### Scenario: Key never leaks
- **WHEN** any request fails for any reason
- **THEN** neither the log line nor the tool's error contains the API key

### Requirement: Dependency-Track errors are explained

A failed request SHALL fail the tool with a message naming the cause:
- 401: Dependency-Track rejected the API key, so check `DTRACK_API_KEY`;
- 403: the key lacks a permission, naming the permission that request needs (`VIEW_PORTFOLIO`, `VIEW_VULNERABILITY` or `VULNERABILITY_ANALYSIS_UPDATE`), or portfolio access control hides the project from the key's team;
- a timeout, a connection error, an unreadable body or any other status: Dependency-Track is unavailable, with the status when there is one.

#### Scenario: Missing triage permission
- **WHEN** `dtrack_confirm` writes an analysis and Dependency-Track answers 403
- **THEN** that finding fails with a message that the API key needs `VULNERABILITY_ANALYSIS_UPDATE`

#### Scenario: Server down
- **WHEN** the server doesn't answer within 15 seconds
- **THEN** the tool fails with a message that Dependency-Track is unavailable

### Requirement: Vulnerability ids

A tool that takes a vulnerability id SHALL trim it and accept any case. A `CVE-` id SHALL be read in upper case. A `GHSA-` id SHALL get an upper-case prefix and keep the rest in lower case. Other ids (such as `PYSEC-`, `GO-`, `OSV-` or `SNYK-` ids) SHALL get the letters before their first `-` in upper case and keep the rest as given. An empty id, one with characters other than letters, digits, `-`, `_`, `.` and `:`, one without any letter or digit, or one longer than 64 characters, SHALL be refused without any request.

#### Scenario: Lower-case CVE
- **WHEN** `dtrack_vulnerability_impact` is called with ` cve-2021-44228 `
- **THEN** it looks up `CVE-2021-44228`

#### Scenario: GHSA id
- **WHEN** it is called with `ghsa-JFH8-C2JP-5V3Q`
- **THEN** it looks up `GHSA-jfh8-c2jp-5v3q`

#### Scenario: Lower-case OSV id
- **WHEN** it is called with `pysec-2021-19` and a project has a finding of `PYSEC-2021-19`
- **THEN** it looks up `PYSEC-2021-19` and lists that project as affected

### Requirement: Vulnerability impact

`dtrack_vulnerability_impact` SHALL take a required vulnerability `id` and answer whether the portfolio is affected and where.

It SHALL look up the id as a vulnerability record. A `CVE-` id is looked up in the NVD, GitHub and OSV sources, a `GHSA-` id in GitHub and OSV, and any other id in OSV. The aliases of every record found SHALL be added to the set of ids to search, at most 10 in all. It SHALL then gather the portfolio's findings for each id in the set, suppressed ones included and inactive projects excluded, and keep only findings whose vulnerability id equals one of the ids, ignoring case. Findings of the same component and vulnerability SHALL be counted once.

The result SHALL have:
- `vulnerability`: the id asked for, plus from the first record found its `source`, `title`, `severity`, the CVSS v3 or v4 score, the EPSS score, whether it is a known exploited vulnerability (`kev`), `published` (date only), and the `aliases`;
- `affected`: one entry per project with at least one open finding, sorted by project name and then version. Each entry has the project `name`, `version` (when set), `tags` and `classifier` (when set), and its open findings, each with the component `name`, `group` (when set), `version`, `purl` (when set), the vulnerability id as Dependency-Track recorded it, the analysis `state` (when set), and a finding `ref`;
- `triaged`: the same shape, for projects whose findings of this vulnerability are all closed;
- `totals`: the number of affected projects, triaged projects and open findings.

A finding is closed when it is suppressed or its analysis state is `NOT_AFFECTED`, `FALSE_POSITIVE` or `RESOLVED`. Every other finding, including `EXPLOITABLE` and `IN_TRIAGE`, is open. At most 25 projects SHALL be listed in `affected` and 10 in `triaged`, each followed by a count of the ones left out. At most 500 findings SHALL be read; past that, the result SHALL say it is incomplete.

When no record and no finding is found, the result SHALL say Dependency-Track doesn't know the id. When findings are found without a record, the result SHALL list them with only the id in `vulnerability`. When the vulnerability is known but nothing is affected, the result SHALL say no project in Dependency-Track has it. Every result without open findings SHALL also say that this only covers projects whose SBOM is in Dependency-Track.

#### Scenario: Affected projects
- **WHEN** `CVE-2021-44228` has open findings on `log4j-core` 2.14.1 in projects `web-01` and `batch-02`, and one suppressed finding in `legacy-03`
- **THEN** `affected` lists `web-01` and `batch-02` with the component, version, purl and a `ref` per finding, `triaged` lists `legacy-03`, and `totals` gives 2 affected projects, 1 triaged and 2 open findings

#### Scenario: Finding recorded under a GitHub advisory
- **WHEN** the NVD record of `CVE-2022-22965` has alias `GHSA-36p3-wjmg-h94x`, and a project's finding is recorded as `GHSA-36p3-wjmg-h94x`
- **THEN** that project is listed as affected for `CVE-2022-22965`, and its finding shows `GHSA-36p3-wjmg-h94x`

#### Scenario: Substring matches are dropped
- **WHEN** the portfolio search for `CVE-2021-4422` also returns findings of `CVE-2021-44228`
- **THEN** those findings are not in the result

#### Scenario: Unknown id
- **WHEN** no source has a record of `CVE-2031-99999` and no finding has that id
- **THEN** the result says Dependency-Track doesn't know `CVE-2031-99999`

#### Scenario: Known but not affected
- **WHEN** NVD has a record of `CVE-2014-0160` and no project has a finding of it or its aliases
- **THEN** the result has the vulnerability details, empty `affected`, and says no project in Dependency-Track has it, which only covers projects whose SBOM is in Dependency-Track

#### Scenario: Many projects
- **WHEN** 40 projects are affected
- **THEN** `affected` lists 25 of them and says 15 more are affected

### Requirement: Component search

`dtrack_find_component` SHALL take a required `query` and an optional `version`. A query that starts with `pkg:` SHALL match components whose purl starts with it, and any other query components whose name contains it (case-insensitive). `version`, when given, SHALL match components whose version contains it. Only components of active projects SHALL count. The result SHALL list the matching projects (`name`, `version` when set), each with its matching components (`name`, `group` when set, `version`, `purl` when set), sorted by project name and version, at most 25 projects, plus the total number of matching components. A purl query that isn't a valid purl with at least a type and a name SHALL be refused without a request. No match SHALL be an empty list, not an error.

#### Scenario: By name
- **WHEN** called with `query: "log4j-core"`
- **THEN** the result lists every active project containing a component whose name contains `log4j-core`, with the versions found

#### Scenario: By purl and version
- **WHEN** called with `query: "pkg:maven/org.apache.logging.log4j/log4j-core"` and `version: "2.14"`
- **THEN** only components with that purl prefix and a version containing `2.14` are listed

### Requirement: Project findings

`dtrack_project_findings` SHALL take a required `project` name, an optional `version`, an optional `minSeverity` (`CRITICAL`, `HIGH`, `MEDIUM` or `LOW`) and an optional `includeSuppressed` (default false).

The project SHALL be resolved as follows. With a `version`, it is the project with exactly that name and version. Without one, it is the active project with exactly that name, and when several versions are active, the one flagged as latest. When there is no exact match, active projects whose name contains the text are offered: one candidate is used, several are refused with up to 10 names to choose from, and none is refused saying no project matches.

The result SHALL give the project (`name`, `version`, `tags`, `classifier`, last BOM import), its current counts (critical, high, medium, low, unassigned, suppressed and total findings) as Dependency-Track reports them (it reports zeros for a project whose metrics it hasn't computed yet, and the counts are left out when it answers with no content), and its findings, most severe first, then by vulnerability id. Each finding has the vulnerability id, severity, title (when set), the component `name`, `version`, `purl` (when set), the analysis `state` (when set), `suppressed` (only when true) and a `ref`. Without `includeSuppressed`, suppressed findings and findings with state `NOT_AFFECTED`, `FALSE_POSITIVE` or `RESOLVED` SHALL be left out. At most 50 findings SHALL be listed, followed by the count of the ones left out. Findings SHALL be read from Dependency-Track most severe first, at most 500. When the project has more, the result SHALL say it is incomplete and give no count of the ones left out, unless `minSeverity` is given and the findings read already go below it, which makes the list complete for that severity.

#### Scenario: Host by name
- **WHEN** called with `project: "web-01"` and one active project has that exact name
- **THEN** the result has its counts and its open findings, critical ones first, each with a `ref`

#### Scenario: Ambiguous name
- **WHEN** called with `project: "web"` and no exact match exists, and `web-01`, `web-02` and `webshop` are active projects
- **THEN** the tool fails listing those three names

#### Scenario: Minimum severity
- **WHEN** called with `minSeverity: "HIGH"`
- **THEN** only critical and high findings are listed, and the counts still cover every severity

#### Scenario: More findings than Friday reads
- **WHEN** the project has 1,409 open findings, 69 of them critical
- **THEN** the 500 most severe are read, the 50 listed are all critical, and the result says it is incomplete
- **AND** with `minSeverity: "CRITICAL"` the result lists 50 of the 69 criticals with 19 left out, and isn't marked incomplete

### Requirement: Portfolio summary

`dtrack_portfolio_summary` SHALL take no parameters and return the portfolio's current metrics: projects, vulnerable projects, components, vulnerable components, findings per severity (critical, high, medium, low, unassigned), total, audited and suppressed findings, the inherited risk score, and when the metrics were last computed. Before Dependency-Track's first metrics run, when it answers with no content, the result SHALL say the metrics aren't computed yet instead of failing.

#### Scenario: Summary
- **WHEN** called
- **THEN** the result has the current counts and the time they were computed

### Requirement: Finding references

Every finding a read tool lists SHALL carry a `ref`: a short id of a letter `f` and 4 characters from an unambiguous lower-case alphabet. It stands for that project, component and vulnerability. A ref SHALL stay the same while it is live, and SHALL stay valid for 2 hours after the finding was last listed. At most 2000 refs SHALL be kept, the least recently listed dropped first. Refs SHALL be kept in memory only, so a restart forgets them. The triage tools SHALL accept only refs, never UUIDs. An unknown or expired ref SHALL be refused, saying to list the findings again.

#### Scenario: Same finding listed twice
- **WHEN** the same finding appears in a `dtrack_vulnerability_impact` result and then in a `dtrack_project_findings` result
- **THEN** both show the same `ref`

#### Scenario: Expired ref
- **WHEN** `dtrack_set_analysis` gets a ref last listed 3 hours ago
- **THEN** it fails saying the reference expired and to list the findings again, and makes no request

### Requirement: Triage preview

`dtrack_set_analysis` SHALL take `findings` (1 to 50 refs), a required `state` (`EXPLOITABLE`, `IN_TRIAGE`, `FALSE_POSITIVE`, `NOT_AFFECTED` or `RESOLVED`), an optional `justification` (`CODE_NOT_PRESENT`, `CODE_NOT_REACHABLE`, `REQUIRES_CONFIGURATION`, `REQUIRES_DEPENDENCY`, `REQUIRES_ENVIRONMENT`, `PROTECTED_BY_COMPILER`, `PROTECTED_AT_RUNTIME`, `PROTECTED_AT_PERIMETER` or `PROTECTED_BY_MITIGATING_CONTROL`), an optional `response` (`CAN_NOT_FIX`, `WILL_NOT_FIX`, `UPDATE`, `ROLLBACK` or `WORKAROUND_AVAILABLE`), a required `details` (the reason, 1 to 2000 characters) and an optional `suppress` (true or false). A `justification` SHALL be accepted only with state `NOT_AFFECTED`. Every argument SHALL be checked before any request.

It SHALL NOT change anything. It SHALL read the current analysis of each finding and return a preview: per finding, the project, component, vulnerability id, its current state, justification, vendor response and suppression, and what they would become. A state other than `NOT_AFFECTED` SHALL clear the justification (to `NOT_SET`). A justification, response or suppression the decision doesn't give SHALL stay as it is. It SHALL also return a confirmation `token` (6 characters) and that the token expires in 5 minutes. The description SHALL say to read the preview to the user and call `dtrack_confirm` only after they agree.

#### Scenario: Preview not affected
- **WHEN** called with two refs, `state: "NOT_AFFECTED"`, `justification: "CODE_NOT_REACHABLE"`, `details: "JNDI lookups disabled"` and `suppress: true`
- **THEN** the result lists both findings with their current state (for example `NOT_SET`, not suppressed) and the new one, plus a token, and nothing is written to Dependency-Track

#### Scenario: Leaving not affected
- **WHEN** a finding is `NOT_AFFECTED` with justification `CODE_NOT_REACHABLE` and response `WILL_NOT_FIX`, and is previewed and confirmed as `EXPLOITABLE` without a justification or response
- **THEN** the preview shows the justification becoming `NOT_SET` and the response staying `WILL_NOT_FIX`, and Dependency-Track records `EXPLOITABLE` with justification `NOT_SET` and response `WILL_NOT_FIX`

#### Scenario: Justification with the wrong state
- **WHEN** called with `state: "EXPLOITABLE"` and a `justification`
- **THEN** it fails saying a justification only goes with `NOT_AFFECTED`, and makes no request

### Requirement: Triage confirmation

`dtrack_confirm` SHALL take the `token` from a preview. A token SHALL work once, only within 5 minutes, and only for the user who previewed it. A token that is unknown, used, expired or another user's SHALL be refused with nothing changed, saying to preview again. For each finding, in the order previewed, it SHALL re-read the analysis. When the state or suppression differs from the preview, it SHALL skip that finding as changed meanwhile. Otherwise it SHALL record the decision with the previewed state, justification, response, details and suppression, sending a justification, response or suppression only when it changes, and an audit comment naming Friday and the user's name (or "Friday" alone for a call without a user). The result SHALL list the findings updated, skipped and failed, each with its reason. One finding failing SHALL NOT stop the others.

#### Scenario: Confirmed
- **WHEN** the user agrees and `dtrack_confirm` is called with the token within 5 minutes
- **THEN** both findings are recorded as `NOT_AFFECTED`, `CODE_NOT_REACHABLE`, suppressed, with the details and a comment naming Friday and the user, and the result lists both as updated

#### Scenario: Token used twice
- **WHEN** the same token is confirmed a second time
- **THEN** it fails saying the token is unknown or already used, and nothing is written

#### Scenario: Another user's token
- **WHEN** user B confirms a token that user A previewed
- **THEN** it fails like an unknown token, and nothing is written

#### Scenario: Changed meanwhile
- **WHEN** someone set one of the findings to `EXPLOITABLE` in Dependency-Track after the preview
- **THEN** that finding is skipped as changed meanwhile, and the other is updated
