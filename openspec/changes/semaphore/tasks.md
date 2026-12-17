# Tasks

## 1. Module scaffold and wiring

- [x] 1.1 Create `modules/semaphore` (`@friday/module-semaphore`: package.json, tsconfig.json, `src/index.ts` with `createSemaphoreModule({ fetch?, now? })` and the manifest: id `semaphore`, label `SemaphoreUI`, required `SEMAPHORE_URL` and secret `SEMAPHORE_API_TOKEN` with descriptions), modelled on `modules/travel`. Verify `pnpm install` and `pnpm --filter @friday/module-semaphore build` succeed.
- [x] 1.2 List the module in `packages/core/package.json`, `packages/core/src/modules.ts`, core's module-list test (`test/modules.test.ts`) and the Dockerfile's manifest copies, and add `SEMAPHORE_URL=http://semaphore.invalid` and `SEMAPHORE_API_TOKEN=placeholder` to `scripts/smoke.env`. Verify `pnpm --filter @friday/core build` and `pnpm --filter @friday/core test` pass.
- [x] 1.3 Add `test/module.test.ts`: the manifest declares the two required keys (the token secret) plus the optional `FRIDAY_TIMEZONE` for task times, the module loads in `createTestHost` with both keys set, and refuses to load without the token. Verify `pnpm --filter @friday/module-semaphore test` passes.
- [x] 1.4 Document the module: a row in the README's module table, a "SemaphoreUI" section with setup (a dedicated Semaphore user with only the roles Friday needs, creating its API token, the two keys in Settings > Configuration, reload once), the keys in `.env.example`, `SEMAPHORE_*` in the `deploy/k8s.yaml` module-config comment, and a short `semaphore` paragraph in the `openspec/config.yaml` context. Verify by reading the rendered README section.

## 2. Semaphore client and errors

- [x] 2.1 Implement `src/client.ts`: base URL check and normalisation (http/https only, trailing `/` and `/api` removed, message naming `SEMAPHORE_URL` otherwise), `request(method, path, body?)` with `Authorization: Bearer`, `Accept: application/json`, 15 s timeout and `redirect: "manual"`, and `SemaphoreError` built by `errorFor` for 400 (Semaphore's `error` text, at most 300 characters), 401, 403, 404, 3xx, other statuses, network errors and timeouts.
- [x] 2.2 Add `test/fake-semaphore.ts`: an in-memory Semaphore behind an injectable fetch (projects, templates with `app` and `survey_vars`, tasks, output, a canned status per path when needed), which records each request's method, path, headers and body.
- [x] 2.3 Add `test/client.test.ts`: URL normalisation (including `/api/`), a refused `ftp:` URL makes no request, the bearer header is sent, every status maps to its message, a 302 gives the redirect message, a timeout gives the 15-second message, and no error message contains the token. Verify `pnpm --filter @friday/module-semaphore test` and `typecheck` pass.

## 3. Projects, templates and naming

- [x] 3.1 Implement `src/resolve.ts`: `normalize` (NFD, marks removed, lowercase, letters and digits) and `pickOne` (numeric id, then exact normalized name, then unique containment, then failure listing up to 10 `Project / Template` candidates or saying nothing matched). Add the cross-project template lookup and `findTask(id, project?)`, which tries each project and moves on after a 404.
- [x] 3.2 Implement `semaphore_list_templates` in `src/tools.ts` (projects with templates sorted by name: `id`, `name`, `app`, `description` when set, `survey` with `name`, `title`, `type`, `required`, `values`, `default`, and no default for secret variables), offered on every channel, not owner-only.
- [x] 3.3 Add `test/resolve.test.ts` and `test/templates.test.ts` covering the spec scenarios: two projects, one project asked for, survey shown, partial name across projects, ambiguous name, exact name wins, accents and case ignored, task found in the second project, task not found. Also check that the tools are offered in voice, chat and agent, and that module access `mode: chosen` hides them from others (`createTestHost` `access`). Verify `pnpm --filter @friday/module-semaphore test` and `typecheck` pass.

## 4. Preview and confirm

- [x] 4.1 Implement `src/run.ts` `checkRunOptions(template, args, user)`: survey checks (unknown name, missing required without a default, `int`, allowed values, secret refused, required secret without a default refuses the template), Ansible-only `dryRun`, `diff` and `limit` (`app` `ansible` or empty), and the POST body with `environment` as a JSON string and the message `Started by Friday for <name>` or `Started by Friday`.
- [x] 4.2 Implement `src/tokens.ts` `RunTokens` (calendar's `TokenStore` pattern: 6 characters, 5 minutes, single use, sweep on issue). `take(token, userKey)` fails like an unknown token for another user's key and leaves that entry in place.
- [x] 4.3 Implement `semaphore_run_task` (resolve, check, issue a token, return `preview`, `token`, `expiresInSeconds` and the instruction to confirm only after the user agreed; the tool description says the same) and `semaphore_confirm_run` (take, then `POST /api/project/{p}/tasks`; result `taskId`, `project`, `template`, `status`; on a timeout, a message saying the task may have started and to check `semaphore_list_tasks`).
- [x] 4.4 Add `test/run.test.ts` covering the spec scenarios: preview starts nothing, missing required survey variable, value outside the choices, unknown variable, secret variable, dry run and limit on Ansible sent in the POST body, Ansible options on a Bash template refused, confirmed (exactly one POST with the previewed body and message), used twice, expired (injected `now`), another user's token refused while the owner can still confirm, a call without a user, and a token used up when Semaphore answers 403.
- [x] 4.5 Extend the README SemaphoreUI section with the preview and confirm flow, narrowing access with module access (for example a `restricted` pattern for `semaphore_run_task` and `semaphore_confirm_run`), and approve mode on `semaphore_confirm_run` for agents. Verify `pnpm --filter @friday/module-semaphore test` and `typecheck` pass.

## 5. Status, recent tasks and output

- [x] 5.1 Implement `src/tasks.ts` `taskView` (raw `status`; `finished` for success, error, stopped and rejected; `created`, `started`, `ended` in the household zone with offset, where null, empty or Go zero time count as absent; `durationSeconds`, running ones measured against `now`; template name; `message`; `startedBy` from `user_name`).
- [x] 5.2 Implement `semaphore_task_status` and `semaphore_list_tasks` (`/tasks/last` per project, newest first, `template` filter, merged across projects by `created`, `limit` default 5 and at most 20).
- [x] 5.3 Implement `src/output.ts` (split on newlines, strip ANSI CSI and OSC and `\r`, case-insensitive `match` with a `matched` count, last `lines` lines with default 40 and at most 200, each cut to 500 characters, oldest dropped to stay at or under 8000 characters with `truncated`) and `semaphore_task_output` (also returns `status`, `finished` and `totalLines`).
- [x] 5.4 Add `test/tasks.test.ts` and `test/output.test.ts` covering the spec scenarios: running task duration, failed task times in Europe/Amsterdam with offset, unknown status unfinished, last runs of a template, limit capped at 20, merge across projects, tail of 1200 lines, `match: "fatal"` across cases, colours stripped, a waiting task with no output, the 500-character and 8000-character caps. Verify `pnpm --filter @friday/module-semaphore test` and `typecheck` pass.
- [x] 5.5 Extend the README SemaphoreUI section with example questions ("did the backup finish?", "why did the deploy fail?") and what status and output return. Update the `openspec/config.yaml` context paragraph to match the final tools. Verify both read correctly against the implemented behaviour.

## 6. Integration checks

- [x] 6.1 Run `pnpm -r build && pnpm -r typecheck && pnpm -r test` in the worktree and verify it is green.
- [ ] 6.2 (needs the user: the homelab Semaphore URL and a token) Run Friday locally with the real `SEMAPHORE_URL` and `SEMAPHORE_API_TOKEN` and use each tool once in chat. List templates. Preview and confirm a harmless template (a dry run where possible). Check status while it runs and after it finishes, and read its output. Verify the bearer header is accepted, the status values match the spec's finished set, survey values sent as `environment` reach the playbook, and `semaphore_list_tasks` with a template uses the per-template list (no 404 fallback). If the live server differs, fix the code and update the spec and design before ticking this.

## 7. Code review follow-ups

- [x] 7.1 Read a template's runs from `GET /project/{p}/templates/{t}/tasks/last` (404 falls back to the project's list), sort merged rows by `created` then id descending, and make the fake return newest first like Semaphore. Verify the "rare template in a busy project" and fallback tests pass.
- [x] 7.2 Offer `semaphore_run_task` and `semaphore_confirm_run` on voice and chat only, and refuse both in a voice device's session (`call.device`). Verify the channel test and the "voice speaker can neither preview nor confirm; the Talk page can" test pass.
- [x] 7.3 Add `semaphore_start_task` (agent only, same checks, direct start, message `Started by a Friday agent for <name>`, description asks for approve mode). Update the spec, design, proposal, README and `openspec/config.yaml` context. Verify the agent start tests pass and `openspec validate semaphore --strict` is valid.
