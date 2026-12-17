# Dependency-Track fixtures

Response bodies of a Dependency-Track **5.2.3** API server, used by `../fake-dtrack.ts`.

**Source: built from the 5.2.3 source, not recorded from a live server.** No 5.2 instance was reachable when these
were written (2026-12-17). Field names, nesting and value formats follow the 5.2.3 code at
https://github.com/DependencyTrack/dependency-track/tree/5.2.3:

| Fixture | Endpoint | Shape taken from |
|---|---|---|
| `version.json` | `GET /api/version` | `alpine/alpine-model/.../About.java` |
| `vulnerabilities.json` | `GET /api/v1/vulnerability/source/{source}/vuln/{vulnId}` | `model/Vulnerability.java` (`isKev`, `epssScore`, `aliases` from `model/VulnerabilityAlias.java`) |
| `findings.json` | `GET /api/v1/finding`, `GET /api/v1/finding/project/{uuid}` | `model/Finding.java` (component / vulnerability / attribution / analysis maps; `severityRank` is the enum ordinal, so CRITICAL is 0) |
| `projects.json` | `GET /api/v1/project/{uuid}`; the fake derives `/project/concise`, `/project/lookup` and `/project?searchText=` from it | `model/Project.java`, `resources/v1/vo/ConciseProject.java` (`isLatest`, tags as `{ name }`) |
| `components-v2.json` | `GET /api/v2/components` items | `api/src/main/openapi/resources/components/schemas/list-components-response-item.yaml` |
| `portfolio-metrics.json`, `project-metrics.json` | `GET /api/v1/metrics/portfolio/current`, `GET /api/v1/metrics/project/{uuid}/current` | `metrics/PortfolioMetrics.java`, `metrics/ProjectMetrics.java` |
| `analysis.json` | `GET /api/v1/analysis` | `resources/v1/vo/AnalysisTrailResponse.java` |

Dates are epoch milliseconds: Dependency-Track keeps Jackson's default (`WRITE_DATES_AS_TIMESTAMPS`). The client
accepts ISO strings too.

`projects.json`, `findings.json` and `components-v2.json` are generated from one small portfolio (web-01, batch-02,
legacy-03, web-02 and two webshop versions) so that their UUIDs agree. The names are made up.

Replace these with recorded responses (names redacted) once a real 5.2 server is available, and fix the client where
they differ (task 7.2).
