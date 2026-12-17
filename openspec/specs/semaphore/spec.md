# semaphore Specification

## Purpose

Lets Friday work with the household's SemaphoreUI server as the `semaphore` module: list what can be run, start a task after the user confirms a preview, check a task's status and read its output.

## Requirements

### Requirement: SemaphoreUI module and configuration

An in-process module with id `semaphore` and label `SemaphoreUI` SHALL register seven tools. `semaphore_list_templates`, `semaphore_list_tasks`, `semaphore_task_status` and `semaphore_task_output` SHALL be offered on every channel (voice, chat and agent). `semaphore_run_task` and `semaphore_confirm_run` SHALL be offered on voice and chat only, and `semaphore_start_task` on agent only. None of them SHALL be owner-only. Who may use them SHALL be decided by module access, like any other module's tools.

The manifest SHALL declare two required keys: `SEMAPHORE_URL` (plain: the base URL of the Semaphore web UI, http or https) and `SEMAPHORE_API_TOKEN` (secret: a Semaphore API token). Both SHALL be read on every call, so a value saved in Settings > Configuration takes effect without reloading the module. A trailing `/` or `/api` on `SEMAPHORE_URL` SHALL be ignored. A value that is not an absolute http(s) URL SHALL fail the tool with a message naming `SEMAPHORE_URL`, without any request being made.

What Friday can see and start SHALL be exactly what the Semaphore user behind the token can. Friday SHALL NOT keep an allowlist of its own.

#### Scenario: Loaded with both keys
- **WHEN** Friday starts with `SEMAPHORE_URL` and `SEMAPHORE_API_TOKEN` set
- **THEN** the `semaphore` module is `loaded`, the four reading tools are offered in voice, chat and agent, preview and confirm in voice and chat, and `semaphore_start_task` in agent

#### Scenario: Not configured
- **WHEN** `SEMAPHORE_API_TOKEN` is unset
- **THEN** the module does not load and the Modules page shows it as failed for the missing key

#### Scenario: Corrected token
- **WHEN** a call fails because the token was rejected, and the admin saves a new token in Settings > Configuration
- **THEN** the next call uses the new token without a module reload

#### Scenario: Base URL with /api
- **WHEN** `SEMAPHORE_URL` is `https://semaphore.home/api/`
- **THEN** requests go to `https://semaphore.home/api/...`, not `/api/api/...`

#### Scenario: Restricted by module access
- **WHEN** an admin sets `semaphore` access to `mode: chosen` with only Raymond chosen
- **THEN** no other member is offered the `semaphore_*` tools

### Requirement: Listing projects and templates

`semaphore_list_templates` SHALL take an optional `project` and return, for each project the token can see (or only the named one), its `id`, `name` and `templates`. Each template SHALL have `id`, `name`, `app` (e.g. `ansible`, `terraform`, `bash`), `description` when not empty, `options` when it is an Ansible template that allows any run option (the subset of `dryRun`, `diff` and `limit` the template lets a task set), and `survey` when the template has survey variables: each with `name`, `title` when set, `type`, `required`, `values` (the allowed choices) when it has them and `default` when set. A secret survey variable SHALL be listed with `type: secret` and no default. Templates SHALL be sorted by name.

#### Scenario: Two projects
- **WHEN** the token sees projects `Homelab` and `Media`, each with templates
- **THEN** the result lists both projects with their templates sorted by name

#### Scenario: One project asked for
- **WHEN** called with `project: "homelab"`
- **THEN** only the `Homelab` project and its templates are returned

#### Scenario: Run options shown
- **WHEN** Ansible template `Ping` doesn't hide dry run or diff and doesn't allow overriding the limit
- **THEN** its `options` are `["dryRun", "diff"]`

#### Scenario: Survey shown
- **WHEN** template `Backup` has a required survey variable `target` with values `nas` and `cloud`
- **THEN** the template's `survey` lists `target` as required with those two values

### Requirement: Naming projects, templates and tasks

Wherever a tool takes `project` or `template`, the value SHALL be either the numeric id or a name. Names SHALL be compared normalized: case and accents ignored, only letters and digits kept. An exact normalized match SHALL win. Otherwise one template or project whose normalized name contains the value SHALL be used. When several match, the tool SHALL fail and list the candidates (as `Project / Template`, at most 10), and when none match it SHALL fail and say so. Without `project`, a template SHALL be looked up in every project the token can see.

A task SHALL be named by its numeric id. Without `project`, the task SHALL be looked up in each project the token can see, and a task found in none SHALL fail as not found.

#### Scenario: Template by partial name across projects
- **WHEN** `semaphore_run_task` is called with `template: "backup"`, and only `Homelab / Nightly backup` contains that name
- **THEN** that template is previewed

#### Scenario: Ambiguous name
- **WHEN** `template: "deploy"` matches `Homelab / Deploy core` and `Media / Deploy jellyfin`
- **THEN** the tool fails, lists both, and nothing is previewed

#### Scenario: Exact name wins
- **WHEN** templates `Deploy` and `Deploy staging` exist and `template: "deploy"` is given
- **THEN** `Deploy` is used

#### Scenario: Task without project
- **WHEN** `semaphore_task_status` is called with `taskId: 412` and no project, and task 412 is in project `Media`
- **THEN** the status of task 412 in `Media` is returned

### Requirement: Previewing a task

`semaphore_run_task` SHALL take `template` (required), an optional `project`, and the run options of the next requirement. It SHALL resolve and validate everything, and SHALL NOT start a task. In a voice device's session, `semaphore_run_task` and `semaphore_confirm_run` SHALL fail with a message saying tasks can't be started from a voice speaker, because a speaker acts for the household owner whoever is talking, and to use chat or the Talk page. The Talk page, which has no device, SHALL be allowed. It SHALL return a `preview` (project and template names, the template's `app` and `description`, and the options as they will be sent), a `token` and `expiresInSeconds`. The token SHALL be 6 characters, SHALL work once and SHALL expire after 5 minutes. It SHALL hold the exact request that confirming will send. The tool's description and result SHALL tell the model to say what will run and to call `semaphore_confirm_run` only after the user agreed.

#### Scenario: From a voice speaker
- **WHEN** someone at the kitchen speaker asks to run `Deploy core`, and the call comes from that device's session
- **THEN** `semaphore_run_task` fails saying tasks can't be started from a voice speaker and to use chat or the Talk page, and a `semaphore_confirm_run` call from that session fails the same way

#### Scenario: Preview starts nothing
- **WHEN** `semaphore_run_task` is called for `Nightly backup`
- **THEN** it returns a preview and a token, and Semaphore received no request to start a task

#### Scenario: Invalid options found before the preview
- **WHEN** a required survey variable is missing
- **THEN** the tool fails naming that variable, and no token is issued

### Requirement: Run options

`semaphore_run_task` SHALL accept:
- `survey`: an object from survey variable name to value. Every name SHALL be one of the template's survey variables. A required variable without a default SHALL be given. An `int` variable SHALL be an integer. A variable with allowed values SHALL get one of them. A `secret` variable SHALL be refused, with a message saying to start such runs in Semaphore. A template whose required secret variable has no default SHALL be refused the same way.
- `dryRun`, `diff` (booleans) and `limit` (a non-empty string of hosts or groups), only for Ansible templates. For other templates, setting any of them SHALL fail the tool. Semaphore applies them per the template's own settings and silently drops the rest, so Friday SHALL refuse them the same way: `dryRun` when the template hides dry run, `diff` when it hides diff, and `limit` unless the template allows overriding the limit. The message for a refused limit SHALL say Semaphore would otherwise run on every host.

A non-secret survey variable not given SHALL get its default, shown in the preview, as Semaphore's own form fills it in. A value from a list of allowed values SHALL be matched without regard to case and sent as listed. `dryRun` or `diff` set to false counts as not set. Survey values SHALL be sent to Semaphore as the task's environment, the way Semaphore's own UI sends them. Every task Friday starts SHALL carry the message `Started by Friday for <user name>`, or `Started by Friday` for a call without a user. A task an agent starts SHALL say `Started by a Friday agent for <user name>`.

#### Scenario: Survey value outside the choices
- **WHEN** `survey: { target: "usb" }` is given and `target` allows only `nas` and `cloud`
- **THEN** the tool fails saying which values are allowed

#### Scenario: Default filled in
- **WHEN** `survey: { target: "NAS" }` is given and the survey's `keep` (int) has default `7`
- **THEN** the preview's survey is `{ target: "nas", keep: 7 }`, and confirming sends exactly that as the environment

#### Scenario: Unknown survey variable
- **WHEN** `survey: { tagret: "nas" }` is given
- **THEN** the tool fails naming `tagret` and the template's survey variables

#### Scenario: Secret survey variable
- **WHEN** the template's survey has a required secret variable without a default
- **THEN** `semaphore_run_task` fails saying to start this template in Semaphore itself

#### Scenario: Dry run on Ansible
- **WHEN** `dryRun: true` and `limit: "nas"` are given for an Ansible template that allows overriding the limit
- **THEN** the preview shows both, and confirming starts the task with check mode and the limit

#### Scenario: Limit the template doesn't allow
- **WHEN** `limit: "nas"` is given for an Ansible template that doesn't allow overriding the limit
- **THEN** the tool fails saying the template doesn't allow overriding the host limit, so Semaphore would run it on every host, and nothing is previewed or started

#### Scenario: Dry run hidden on the template
- **WHEN** `dryRun: true` is given for a template that hides dry run
- **THEN** the tool fails saying the template doesn't offer a dry run

#### Scenario: Ansible options on a Bash template
- **WHEN** `dryRun: true` is given for a template whose app is `bash`
- **THEN** the tool fails saying dry run, diff and limit apply only to Ansible templates

### Requirement: Confirming a run

`semaphore_confirm_run` SHALL take the `token` and start exactly the previewed task. The token SHALL be usable only by the same user who previewed it (or, for a preview made without a user, only by a call without a user),. An unknown, used or expired token, or one from another user, SHALL fail with a message saying nothing was started and to preview again. A token SHALL be used up by its first confirm, including when Semaphore then refuses the task. On success the result SHALL have the new task's `taskId`, `project`, `template` and `status`.

#### Scenario: Confirmed
- **WHEN** the user agrees and `semaphore_confirm_run` is called with the preview's token
- **THEN** Semaphore receives one request to start the task, and the result has the new task id and its status

#### Scenario: Used twice
- **WHEN** the same token is confirmed a second time
- **THEN** the tool fails saying the token is unknown or already used, and no second task is started

#### Scenario: Expired
- **WHEN** the token is confirmed 6 minutes after the preview
- **THEN** the tool fails saying the token expired, and nothing is started

#### Scenario: Another user's token
- **WHEN** Sanne confirms a token from Raymond's preview
- **THEN** the tool fails as for an unknown token, and Raymond's token is still valid for him

### Requirement: Starting a task from an agent

`semaphore_start_task` SHALL take the same parameters as `semaphore_run_task`, check them the same way, and start the task at once, without a token. It is meant for agent approve mode, where the parked call is the preview and approving it is the confirmation. Its description SHALL say to give it the mode `approve`. On success the result SHALL have `taskId`, `project`, `template`, `status` and the `options` sent. Invalid options SHALL fail before anything is started.

#### Scenario: Approved agent start
- **WHEN** an agent with `semaphore_start_task` in mode `approve` asks to run `Nightly backup` with `survey: { target: "nas" }`, and the creator approves the parked action a day later
- **THEN** the task starts once with that survey and the message `Started by a Friday agent for <creator>`

#### Scenario: Invalid options from an agent
- **WHEN** an agent calls `semaphore_start_task` for `Nightly backup` without the required `target`
- **THEN** the tool fails naming `target`, and nothing is started

#### Scenario: Preview and confirm not offered to agents
- **WHEN** an agent's tools are resolved
- **THEN** `semaphore_run_task` and `semaphore_confirm_run` are not among them

### Requirement: Task status

`semaphore_task_status` SHALL take `taskId` and an optional `project` and return the task's `id`, `project`, `template`, `status` (Semaphore's own value, e.g. `waiting`, `running`, `success`, `error`, `stopped`), `finished` and, when Semaphore reports them, `message`, `created`, `started`, `ended` and `durationSeconds`. `finished` SHALL be true for `success`, `error`, `stopped` and `rejected`, and false for every other status, an unknown one included. Times SHALL be given in the household zone (FRIDAY_TIMEZONE) with their offset. While a task runs, `durationSeconds` SHALL be the time since it started.

#### Scenario: Running task
- **WHEN** task 412 is `running` and started 90 seconds ago
- **THEN** the result has `status: "running"`, `finished: false` and `durationSeconds: 90`

#### Scenario: Failed task
- **WHEN** task 412 ended with Semaphore status `error`
- **THEN** the result has `status: "error"`, `finished: true` and its start and end times

#### Scenario: Unknown status
- **WHEN** Semaphore reports a status Friday doesn't know
- **THEN** it is returned as is, with `finished: false`

### Requirement: Recent tasks

`semaphore_list_tasks` SHALL take an optional `project`, an optional `template` and an optional `limit` (default 5, at most 20). It SHALL return the most recent tasks, newest first, each with the same fields as `semaphore_task_status` plus `startedBy` when Semaphore reports a user name. With `template`, only that template's tasks SHALL be returned, read from the template's own task list, so a template that runs rarely isn't crowded out by others in the same project. Without `project`, tasks from every project the token can see SHALL be merged.

#### Scenario: Last runs of a template
- **WHEN** called with `template: "nightly backup"` and `limit: 3`
- **THEN** the three newest tasks of that template are returned, newest first

#### Scenario: Rare template in a busy project
- **WHEN** a project's 200 newest tasks are all of `Monitor`, and `Nightly backup` last ran a week ago
- **THEN** `semaphore_list_tasks` with `template: "nightly backup"` still returns that run

#### Scenario: Limit capped
- **WHEN** called with `limit: 100`
- **THEN** at most 20 tasks are returned

### Requirement: Task output

`semaphore_task_output` SHALL take `taskId`, an optional `project`, an optional `lines` (default 40, at most 200) and an optional `match`. It SHALL return the task's `status` and `finished`, `totalLines` (the number of output lines), and `lines`: the last `lines` lines of the output, or, with `match`, the last `lines` lines that contain `match` (case-insensitive), with `matched` giving how many matched in all. ANSI escape sequences SHALL be removed. Each line SHALL be cut to 500 characters. When the lines come to more than 8000 characters in total, the oldest SHALL be dropped until they fit, and `truncated` SHALL be true. A task with no output yet SHALL return an empty `lines`, not an error.

#### Scenario: Tail of a finished run
- **WHEN** a task has 1200 output lines and `semaphore_task_output` is called without `lines`
- **THEN** the last 40 lines are returned with `totalLines: 1200`

#### Scenario: Looking for failures
- **WHEN** called with `match: "fatal"`
- **THEN** only lines containing `fatal`, `FATAL` or `Fatal` are returned, with how many matched

#### Scenario: Colours stripped
- **WHEN** Semaphore's output has ANSI colour codes
- **THEN** the returned lines have none

#### Scenario: Not started yet
- **WHEN** the task is `waiting` and has no output
- **THEN** the result has `lines: []`, `totalLines: 0` and `finished: false`

### Requirement: Semaphore errors are explained

Every request to Semaphore SHALL time out after 15 seconds and SHALL NOT follow redirects. The API token SHALL be sent only as `Authorization: Bearer <token>` to the configured server, and SHALL NOT appear in logs, tool results or error messages. A failed request SHALL fail the tool with a message naming the cause:
- 401: Semaphore rejected the API token, so update `SEMAPHORE_API_TOKEN` under Settings > Configuration;
- 403: the Semaphore user behind the token isn't allowed to do that, with the project's name when known;
- 404: the project, template or task wasn't found;
- 400: Semaphore refused the request, with Semaphore's own message (at most 300 characters);
- a redirect: Semaphore answered with a redirect, so check `SEMAPHORE_URL`;
- other statuses, network errors and timeouts: Semaphore is unavailable, with the status or the cause.

#### Scenario: Token rejected
- **WHEN** Semaphore answers 401
- **THEN** the tool fails saying to update SEMAPHORE_API_TOKEN under Settings > Configuration, and the message does not contain the token

#### Scenario: Not allowed to run
- **WHEN** confirming a run gets 403 from Semaphore
- **THEN** the tool fails saying the Semaphore user behind the token isn't allowed to start tasks in that project

#### Scenario: Timeout
- **WHEN** Semaphore does not answer within 15 seconds
- **THEN** the tool fails saying Semaphore did not answer within 15 seconds
