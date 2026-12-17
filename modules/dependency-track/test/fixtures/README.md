# Dependency-Track fixtures

Response bodies of a Dependency-Track **5.2.3** API server, used by `../fake-dtrack.ts`.

**Source: built from the 5.2.3 source, then checked against a live 5.2.1 server (see the end).** Field names, nesting and value formats follow the 5.2.3 code at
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

Dates are epoch milliseconds (Jackson's default, `WRITE_DATES_AS_TIMESTAMPS`), except in the vulnerability record:
5.2.1 sends its `published` and `updated` as ISO strings (`"2026-10-22T14:17:37Z"`), while the same vulnerability inside
a finding has epoch milliseconds. The client accepts both.

`projects.json`, `findings.json` and `components-v2.json` are generated from one small portfolio (web-01, batch-02,
legacy-03, web-02 and two webshop versions) so that their UUIDs agree. The names are made up.

## Checked against a live 5.2.1 server (task 7.2, 2026-12-17)

Every endpoint above was called on a real 5.2.1 instance and its body compared key by key with these fixtures. The
fixtures stay synthetic, so no names from that instance are committed, but their shapes were aligned with it:

- The vulnerability record's dates are ISO strings (see above); `vulnerabilities.json` now has them that way.
- Fields the live server sends and the fixtures leave out are ones the module doesn't read: `references`,
  `affectedComponents` and the project counts in the record; `description`, `references` and CVSS vectors in findings;
  `metrics`, `parent`, `children`, `versions` and `metadata` in projects; `hashes` and `resolved_license` in v2
  components; the policy-violation counts in metrics.
- Optional fields absent from some live rows are optional in the client too: `title` (NVD records have none),
  `aliases` (left out of the record when empty, `[]` in findings), `group` (none for apk and deb packages).
- `GET /api/v1/analysis` answers 404 `No analysis exists.` for a finding never analysed, as the fake does.
- `/api/v1/finding/project/{uuid}` takes `sortName=vulnerability.severity&sortOrder=desc` and sorts by severity rank,
  stable across pages; `vulnerability.severityRank` is refused with a 400 `invalid-sort-field` problem. The fake
  does the same.
- 153 of one host's 1,409 findings had only a CVSS v4 score, which the client falls back to.
