# Proposal

## Why

When a new CVE makes the news, the first question is "are we affected, and where?" OWASP Dependency-Track already knows the answer. It holds the SBOMs of the portfolio and matches them against NVD, GitHub advisories and OSV. Getting the answer out of it means clicking through its UI, though, or knowing its API. Friday should answer that question directly, by voice or in chat: "are we vulnerable to CVE-2021-44228?" gives a list of affected projects (hosts, images, applications), with the component and version that causes it and whether someone has already triaged it. Friday should also handle the follow-up triage ("mark it not affected on the build servers"), with the same preview-and-confirm step the calendar uses for edits.

## What Changes

- New in-process module `dependency-track` (`modules/dependency-track`, `@friday/module-dependency-track`). It talks to a **Dependency-Track 5** API server (5.2 or later) over its REST API (`/api/v1`, plus `/api/v2/components` for component search), authenticating with an API key in `X-Api-Key`.
- Two required configuration keys: `DTRACK_URL` (the API server's base URL) and secret `DTRACK_API_KEY`. Like the other modules, the module is `failed` until both are set. Changed values take effect on the next call, without a reload.
- Read tools, on voice, chat and agent:
  - `dtrack_vulnerability_impact`: "are we vulnerable to X?" Takes a CVE, GHSA or other advisory id. It finds the vulnerability and its aliases, then every finding of those ids across the portfolio, and groups them per project. For each project it gives name, version, tags and classifier, the affected components (name, version, purl) and the analysis state. Triaged findings (not affected, false positive, resolved, suppressed) are listed apart from open ones. The tool says plainly when Dependency-Track doesn't know the id at all, and that "no findings" only covers projects with an SBOM.
  - `dtrack_find_component`: "where do we run log4j-core?" Takes a name or a purl prefix, optionally with a version, and gives the active projects that contain it.
  - `dtrack_project_findings`: "what's vulnerable on host X?" Takes a project name, optionally with a version, and gives the severity counts plus the open findings, most severe first, with an optional minimum severity.
  - `dtrack_portfolio_summary`: the current portfolio metrics, such as vulnerable projects, findings per severity and how many are audited.
- Triage tools, on voice and chat only:
  - `dtrack_set_analysis`: previews an analysis decision (state, optional justification and vendor response, a required reason, and optionally suppress) for one or more findings that an earlier result listed. It returns the before and after of each finding and a single-use confirmation token valid for 5 minutes.
  - `dtrack_confirm`: applies the previewed decision with `PUT /api/v1/analysis`. The audit comment names the Friday user. A finding whose analysis changed since the preview is skipped, not overwritten.
- Findings in results carry short in-memory references, like the calendar's event ids. Triage can then only aim at findings Friday actually listed, and the model never has to copy UUIDs.
- Access goes through the existing module access (Settings > Modules). Admins can limit the whole module, or only the triage tools, to chosen users. Nothing is owner-only.

Out of scope: Dependency-Track 4 (its API differs in pagination, search and error behaviour), uploading SBOMs, changing projects, policy violations, notifications or a scheduled "new critical" digest (an agent can do that with the read tools), mapping projects to hosts beyond what project names and tags say, a portal page, and more than one Dependency-Track instance.

## Capabilities

### New Capabilities

- `dependency-track`: the `dependency-track` module, its configuration and connection to a Dependency-Track 5 server, the vulnerability impact, component, project and portfolio tools, and the preview-and-confirm triage of findings.

### Modified Capabilities

None. The module uses the existing module, tool, configuration and module-access contracts unchanged.

## Impact

- New `modules/dependency-track` (index, Dependency-Track client, id normalisation and alias resolution, finding references, confirmation tokens, tools) with tests against a fake Dependency-Track server built from recorded 5.2 responses.
- `packages/core/src/modules.ts`, `packages/core/package.json` and the module-list test: register the module. `Dockerfile`: copy the package manifest before install. `pnpm-lock.yaml`.
- `scripts/smoke.env`: placeholders for `DTRACK_URL` (an `.invalid` host) and `DTRACK_API_KEY`, so the boot check loads the module.
- Docs: README (modules table, overview, a Dependency-Track section with the API key's permissions), `.env.example`, the `deploy/k8s.yaml` secret comment, `openspec/config.yaml` context.
- No migration, no new runtime dependencies, no portal changes. Not a risky deploy.
- Writes to an external system: `dtrack_confirm` records analysis decisions in Dependency-Track. The API key decides whether that's possible: without `VULNERABILITY_ANALYSIS_UPDATE` the triage tools fail with a message naming the missing permission.
- In flight: `document-store` also adds a module to `modules.ts`, the README, `.env.example` and `openspec/config.yaml`. The conflicts are mechanical, and whichever merges second rebases. `per-user-calendars` doesn't overlap.
