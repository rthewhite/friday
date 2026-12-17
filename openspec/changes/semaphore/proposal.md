# Proposal

## Why

The homelab's Ansible (and other) jobs run from SemaphoreUI. Today starting one, checking whether it finished and reading why it failed all mean opening Semaphore's web UI. Friday should be able to do this by voice, in chat and from agents: "run the backup playbook", "did the deploy finish?", "why did it fail?".

## What Changes

- New in-process module `modules/semaphore` (id `semaphore`, label SemaphoreUI) talking to Semaphore's REST API (`/api`) with a bearer API token.
- Two required config keys: `SEMAPHORE_URL` (plain, the base URL of the Semaphore server) and `SEMAPHORE_API_TOKEN` (secret). Both are read per call, so a corrected value needs no reload.
- Seven tools, available to everyone and narrowed by module access when an admin wants. Reading is on every channel. Starting is preview + confirm on voice and chat, never from a voice speaker (a speaker acts for the owner whoever talks), and one direct start for agents, meant for approve mode:
  - `semaphore_list_templates`: the projects and templates the token can see, with each template's survey variables.
  - `semaphore_run_task`: resolves a template (by name or id, across projects when no project is given), checks the run options and returns a **preview** plus a single-use 5-minute confirmation token. It starts nothing.
  - `semaphore_confirm_run`: starts exactly the previewed task. Only the user who asked for the preview can confirm it.
  - `semaphore_start_task` (agents only): checks and starts at once; give it mode `approve` so the parked call is the preview and the approval the confirmation.
  - `semaphore_list_tasks`: recent tasks (optionally of one template) with status, times and who started them.
  - `semaphore_task_status`: one task's status, whether it is finished, times and duration.
  - `semaphore_task_output`: one task's log, with ANSI codes stripped, the last N lines and an optional case-insensitive filter, capped in size.
- Run options: the template's survey variables (validated against the template's survey; secret ones refused), and for Ansible templates `dryRun`, `diff` and `limit`. Every task Friday starts carries a message naming Friday and the user it acted for.
- What Friday may run is decided by Semaphore: the token belongs to a Semaphore user whose project roles set the limit. Friday adds no allowlist.
- Docs: README, `.env.example`, `deploy/k8s.yaml` comment, `scripts/smoke.env` placeholders, `openspec/config.yaml` context.

## Non-goals

- No notification when a task finishes (no polling job, no alert). A later change can add one.
- No stopping, deleting or re-running tasks, no editing templates, inventories or projects.
- No git branch or extra CLI argument overrides, no Terraform-specific options.
- No portal page for the module.

## Capabilities

### New Capabilities
- `semaphore`: The SemaphoreUI module: configuration, listing projects and templates, starting a task through preview and confirm, task status, recent tasks, task output, and how Semaphore's errors are reported.

### Modified Capabilities

None. Module loading, configuration, module access and agent approve mode already cover what the new module needs.

## Impact

- New package `modules/semaphore` (`@friday/module-semaphore`, depends only on `@friday/sdk`), added to `packages/core/package.json` and `packages/core/src/modules.ts`.
- `pnpm-lock.yaml` (new workspace package).
- `scripts/smoke.env`: placeholders `SEMAPHORE_URL=http://semaphore.invalid` and `SEMAPHORE_API_TOKEN=placeholder`, so the boot check loads the module.
- `.env.example`, `deploy/k8s.yaml` (comment), README, `openspec/config.yaml` context.
- No migration, no core API change, no new dependency. The deploy is not risky (nothing in friday.db changes).
- Overlap with in-flight changes: `document-store` also adds a module to `packages/core/src/modules.ts` and `packages/core/package.json` (and possibly `scripts/smoke.env`). These are one-line conflicts, resolved at rebase. `per-user-calendars` doesn't overlap.
