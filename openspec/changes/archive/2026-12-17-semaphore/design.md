# Design

## Context

See `proposal.md` (Why) for the motivation and `specs/semaphore/spec.md` for the behaviour. What exists to build on:

- Modules with an HTTP client over an injectable `fetch` and typed errors with user-facing messages: `modules/spotify/src/spotify.ts` (`SpotifyError`, `errorFor`, timeout through `AbortSignal.timeout`) and `modules/travel` (config read per call, client rebuilt when the key changes).
- Preview and confirm tokens: `modules/calendar/src/tokens.ts` (`TokenStore`: random 6 characters from an unambiguous alphabet, 5 minutes, single use, expired entries swept on issue). It isn't bound to a conversation, because a voice session's first exchange has no conversation id yet.
- Module access (`module-access`) already narrows a module's tools per user, and agent approve mode already parks a tool call until a person approves it.
- Household zone helpers in `@friday/sdk` (`householdTimeZone`, `offsetMinutes`, `formatOffset`).
- Semaphore's REST API (Swagger `api-docs.yml`, release 2.20): everything under `/api`, bearer API tokens that act as the Semaphore user who created them, projects, templates (with `app` and `survey_vars`), `POST /project/{p}/tasks`, `GET /project/{p}/tasks/{t}`, `GET /project/{p}/tasks/{t}/output`, `GET /project/{p}/tasks/last`.

## Goals / Non-Goals

**Goals:**
- One self-contained module that depends only on `@friday/sdk`, tested against a fake Semaphore, with no core change beyond listing it.
- Nothing starts on Semaphore without a confirm call that a person (or an approved agent action) made.
- Tool results small enough for voice and for the chat tool loop.

**Non-Goals:**
- Caching projects, templates or tasks. The server is on the LAN and every call reads fresh, so a template edited in Semaphore is seen at once.
- Supporting Semaphore versions older than the 2.x API in `api-docs.yml`.

## Decisions

### 1. Layout

```
modules/semaphore/
  src/index.ts      createSemaphoreModule({ fetch?, now? }), manifest, init → defineSemaphoreTools
  src/client.ts     baseUrl(config) check, request(), SemaphoreError, errorFor(status, body)
  src/resolve.ts    normalize(), pickOne(candidates, value) for projects and templates, findTask()
  src/templates.ts  appOf(), templateView(), surveyView(): templates as the tools show them
  src/types.ts      the parts of Semaphore's API objects the module reads
  src/run.ts        checkRunOptions(template, args) → the POST body; survey validation
  src/tokens.ts     RunTokens: the calendar TokenStore pattern, entries keyed to the caller
  src/tasks.ts      taskView(): status, finished, local times, duration
  src/output.ts     stripAnsi, tail/match, line and total caps
  src/tools.ts      the six tool definitions
  test/fake-semaphore.ts   in-memory server behind an injectable fetch, records requests
```

The client is built per call from `ctx.config` (two `get`s and a URL parse, no state worth keeping), so a saved token or URL is used by the next call without a reload. *Alternative:* cache the client and rebuild it when the values change, like travel. That isn't needed: travel caches only to keep its geocode cache.

### 2. Requests

- `SEMAPHORE_URL` is parsed with `new URL`. Only `http:`/`https:` is accepted. A trailing `/` and a trailing `/api` are removed, and requests go to `<base>/api<path>`.
- Headers are `Authorization: Bearer <token>` and `Accept: application/json`, with a 15 s timeout. The client sets `redirect: "manual"` and treats any 3xx as the redirect error. With `redirect: "error"`, undici throws a `TypeError` that can't be told apart from a network failure, and following a redirect could carry the bearer token to another host.
- `errorFor` maps statuses to the spec's messages. For 400 it reads Semaphore's JSON `{ "error": "..." }` (else the text body), cut to 300 characters. The token is never put into a message: messages are built from the status and Semaphore's body only. A test checks that no thrown message contains the token.

### 3. Lookups

- Projects: `GET /api/projects`. Templates: `GET /api/project/{p}/templates?sort=name&order=asc`; `sort` and `order` are required by the API.
- `normalize(s)` = NFD, combining marks removed, lowercase, only `\p{L}\p{N}` kept (the same rule Sonos uses for speakers). `pickOne` first tries a numeric id, then an exact normalized match, then a unique containment match. It fails with up to 10 candidates on ambiguity.
- A template without `project` is looked up across all projects (one templates request per project). Semaphore task ids are global, but the API needs the project, so `findTask(id)` tries `GET /project/{p}/tasks/{id}` per project, and a 404 moves on to the next one. Households have few projects, so the extra requests don't matter.

### 4. Preview and confirm

- `semaphore_run_task` resolves the template, runs `checkRunOptions` and stores `{ projectId, projectName, templateId, templateName, body, userKey }` in `RunTokens`. `userKey` is `user:<id>`, or `none` for a call without a user.
- `semaphore_confirm_run` calls `take(token, userKey)`. When the key doesn't match, it fails like an unknown token and **leaves the entry in place**, so another user can't use up or probe someone's token. Otherwise the entry is removed before the POST, so a retry after a failed start needs a new preview. That is deliberate: a timeout after the POST may still have started the task.
- *Alternative:* start immediately. Rejected by the user: a voice misunderstanding could run a playbook against real machines. *Alternative:* bind the token to the conversation. Not possible, as calendar found: the first voice exchange has no conversation id. Binding it to the user is what matters now that the tools aren't owner-only.
- Voice speakers: a device's session always acts for the household owner, whoever is talking, so module access (and the user in the message) can't tell who asked. `semaphore_run_task` and `semaphore_confirm_run` refuse a call with `call.device` set; the Talk page (voice, no device, a logged-in user) and chat can start tasks. Reading stays available by speaker. *Alternative:* allow it and document it, as calendar does. Rejected by the user after the code review.
- Agents: approve mode parks an exact call and runs it after approval, possibly days later, so a 5-minute token can't survive it. Agents therefore don't get preview + confirm (`channels: ["voice", "chat"]`) but `semaphore_start_task` (`channels: ["agent"]`): the same `prepare` (template lookup and `checkRunOptions`) and the same `start` (POST, timeout wording), no token. The parked call is the preview; approving it confirms. Its description asks for mode `approve`; Friday can't force it, so with `auto` an agent starts directly, which the README says. The message says `Started by a Friday agent for <creator>`. *Alternatives:* no starting by agents (what dependency-track does), or 7-day tokens for agent previews. The user chose the direct start.

### 5. Run options and survey values

- `checkRunOptions` builds `{ template_id, message, environment?, params? }`, with the Ansible options in `params` as `{ dry_run?, diff?, limit?: [pattern] }`, the way Semaphore's own form sends them since 2.10. The live check against 2.20.26 showed that the top-level `dry_run`/`diff`/`limit` in `api-docs.yml`'s POST body are accepted but not applied (the stored task has no `params`), so a "dry run" would have run for real.
- Which of those Semaphore applies depends on the template's `task_params` (Semaphore source, `LocalExecutor.getPlaybookArgs` in 2.20.26): `--check` and `--diff` unless `hide_dry_run`/`hide_diff`; `--limit` from the task only with `allow_override_limit`, otherwise the template's own limit, with the task's stored and silently ignored (seen live: a limited `Ping` ran on every host). `runOptionsOf(template)` mirrors those rules; `checkRunOptions` refuses an option the template would drop, and `semaphore_list_templates` shows the allowed ones as `options`. A silently ignored limit is the dangerous case: "only the NAS" would run everywhere.
- Ansible means `app` is `ansible` or empty (templates from older Semaphore versions have no `app`). `dryRun`, `diff` and `limit` are refused for any other `app`.
- Survey values are checked against `survey_vars` (unknown name, missing required without `default_value`, `int` must be an integer, `values` must contain it, `secret` refused). Values are sent as strings, except `int`, which is sent as a number. They go into `environment` as a JSON string (`JSON.stringify({ name: value })`), which is what Semaphore's own task form sends. `api-docs.yml` only types `environment` as a string, so this is checked by hand against the homelab server (task 6.2) before merge.
- A non-secret variable the user didn't give gets its `default_value` in the request (shown in the preview), as Semaphore's form pre-fills it. Secret variables are never sent: one with a default is left to Semaphore, and a required one without a default refuses the template.
- `semaphore_run_task` declares its parameters as JSON Schema (`parametersJsonSchema`, as MCP tools do). Gemini refuses a `Type.OBJECT` parameter without declared properties, and `survey` is an open map. Its values are strings, and `int` values are parsed.
- `message` is `Started by Friday for <call.user.name>` (or `Started by Friday`). Semaphore records the token's user as the starter, so the message is the only place the actual person shows up in Semaphore.

### 6. Task view

- `finished` = status in `{success, error, stopped, rejected}`. Any other value, an unknown one included, is in progress. The spec has no status enum, so the raw value is always passed on.
- `created`/`start`/`end` from Semaphore (RFC 3339, UTC) are formatted in the household zone as `YYYY-MM-DDTHH:MM:SS±HH:MM`. Null, empty and Go's zero time (`0001-01-01...`) count as absent. `durationSeconds` = end − start, or now − start while running (`now` injectable for tests).
- Template names for a task come from the project's templates (one request, also needed for `template` filters).
- `semaphore_list_tasks` reads `GET /project/{p}/tasks/last` (Semaphore's 200 newest) per project, or with `template` that template's own `GET /project/{p}/templates/{t}/tasks/last`, so a rarely run template isn't crowded out of the project's 200 (a 404 falls back to filtering the project's list). Rows are merged and sorted by `created`, then id, both descending, before slicing to `limit`, so the server's order doesn't matter. `GET /tasks` is avoided because it has no limit. `startedBy` comes from `user_name` when the server includes it.

### 7. Output

- `GET /project/{p}/tasks/{t}/output` returns `[{ task_id, time, output }]`. Each `output` is split on `\n` (an element may hold several lines). ANSI CSI/OSC sequences are stripped with one regex, `\r` is dropped, and fully empty trailing lines are dropped.
- With `match`, the lines are filtered case-insensitively first (`matched` = count). Then the last `lines` lines are taken, each cut to 500 characters, and the oldest are dropped until the total is ≤ 8000 characters (`truncated`).
- *Alternative:* `raw_output` (text/plain). It works too, but the JSON form is what the Swagger documents with a schema, and it keeps line boundaries explicit.

## Risks / Trade-offs

- [The Swagger file is incomplete or stale in places: the bearer prefix, the status values and `environment` as JSON aren't all spelled out] → the code keeps the raw status and treats unknown values as unfinished. Task 6.2 runs each tool once against the homelab Semaphore before merge, and fixes or updates the spec if the live server differs.
- [The tools are offered to every user by default, and the token may be able to run anything its Semaphore user can] → the README tells admins to give Friday a dedicated Semaphore user with only the roles it needs, and shows how to narrow module access (for example `restricted` patterns `semaphore_run_task` and `semaphore_confirm_run` for chosen users).
- [An agent previews and confirms by itself] → approve mode on `semaphore_confirm_run`, documented.
- [Tokens live in memory] → a restart or module reload drops pending previews. The user previews again. Nothing is lost that matters.
- [A timed-out start may still have started the task] → the token is already used up, so no blind retry. The error message says to check `semaphore_list_tasks` before trying again.
- [Very large logs] → the whole output array is fetched to count and tail it. That is acceptable for homelab playbooks, and the result itself stays capped at 8000 characters.

## Migration Plan

No database change. Deploy, then set `SEMAPHORE_URL` and `SEMAPHORE_API_TOKEN` in Settings > Configuration (or the k8s Secret) and reload the module. Until then it shows as failed for the missing keys, like travel without a key. Rollback is the previous image. The stored keys stay and do nothing. Not a risky deploy.

## Open Questions

- Whether to add a `url` (link to the task in Semaphore's UI) to results for chat. Semaphore's front-end route for a single task should be confirmed on the live server first. This only adds a field.
