# Design

## Context

See `proposal.md` (Why) for the motivation and the delta specs for the behaviour. What `llm-adapters` left:

```
  ctx.llm (forOwner) --+
  chat/engine.ts ------+--> LlmService (one Semaphore(FRIDAY_LLM_CONCURRENCY), retries, log)
  agents/runtime.ts ---+          |
     (model: string from env)     +--> model: ChatModel = new GeminiAdapter(geminiKey)   (server.ts)
                                       OpenAICompatibleAdapter: built, tested, never constructed
```

- `LlmService` holds one adapter and one semaphore. `generate` maps a tier to `models.standard`/`models.fast`, and `streamCall` takes a model name the caller resolved from `chatSettings`/`llmSettings`.
- Agents hold a further `Semaphore(1)` gate (`AgentRuntime.gate`) around every model call.
- MCP servers are the established pattern for admin-managed rows with encrypted secrets: `tools/mcp-store.ts` with `parseServerInput`, typed errors mapped to 400/409/503, AES-GCM through `secrets/crypto.ts` with AAD `mcp:<server>`/`header:<name>`, routes in `app.ts`, an admin area in `auth/access.ts`, and `McpServersTab.vue`.
- Migrations live in `storage/db.ts` (latest 14). An older image skips versions it doesn't know, so additive migrations are safe to roll back.

## Goals / Non-Goals

**Goals:**
- Providers, models and assignments that an admin manages at runtime, with no restart and no new environment variables.
- Every call routed to its own provider's adapter and slot, with today's behaviour unchanged when nothing is assigned.
- Agents with their own model, gated by `everyone` for members.

**Non-Goals:**
- Provider kinds other than `openai`, and a second Gemini key. The adapter interface allows them later.
- Per-model request options (`max_completion_tokens` for OpenAI's newest models, turning off `stream_options`). The first target is local servers, which take today's fields.
- A chat-window model picker, voice, and the brain's eval script.

## Decisions

### 1. Storage: three tables and two columns in migration 16

```sql
CREATE TABLE llm_providers (id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL,
  base_url TEXT NOT NULL, api_key BLOB, api_key_iv BLOB, api_key_tag BLOB,
  concurrency INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE llm_models (id TEXT PRIMARY KEY, provider TEXT NOT NULL, name TEXT NOT NULL,
  label TEXT NOT NULL, everyone INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE llm_assignments (slot TEXT PRIMARY KEY, model TEXT NOT NULL);  -- role:<role> | module:<id>:<tier>
ALTER TABLE agents ADD COLUMN model TEXT;
ALTER TABLE agent_runs ADD COLUMN tokens_estimated INTEGER NOT NULL DEFAULT 0;
```

- `llm_models.provider` has no foreign key, because `gemini` is built in and not a row. `LlmStore` checks it, and refuses to remove a provider that still has models.
- Assignments are one table with a slot key. Roles and module tiers then share one read, one `PUT` and one "in use" query. *Alternative:* separate tables for roles and modules. That means more code for the same check.
- `tokens_estimated` lets the run page mark its budget use. It's set when any model call of the run had estimated usage.
- The key is encrypted with AAD `llm:<provider>` / `apiKey`. It is decrypted only by `LlmStore.apiKey(id)`, which the adapter calls on every request, so a rotated key applies at once.

### 2. `LlmStore` and a resolver, both in `packages/core/src/llm/`

- **`store.ts`** (`LlmStore`):
  - Input parsing: `parseProvider`, `parseModel` and `parseAssignments`, throwing `LlmInputError` (400), `LlmExists` (409), `LlmInUse` (409, the message names the roles and module tiers, and counts the agents through `SELECT count(*) FROM agents WHERE model = ?`) and `LlmStoreDisabled` (503).
  - Reads are cached in memory and dropped on every write. Core is a single process, so the cache can't go stale.
  - `allows(modelId, role)`: an admin may use every model; a member only models with `everyone`.
- **`resolver.ts`** (`ModelResolver`): `resolve(slot)` returns a `Target` `{ provider, model, modelId?, label }`. The slot is one of `{ kind: "tier", module, tier }`, `{ kind: "chat" }` or `{ kind: "agent", agentModel? }`. It applies the order from the `llm-providers` spec, falling back to `llmSettings`/`chatSettings`, which are still read from the environment. The built-in Gemini provider is represented by `provider: "gemini"`.

### 3. `LlmService` routes by target

- The constructor takes a `ProviderPool` instead of `model: ChatModel`. The pool keeps one adapter and one `Semaphore` per provider id:
  - `gemini`: `GeminiAdapter(geminiKey)` with `FRIDAY_LLM_CONCURRENCY` slots.
  - A stored provider: `OpenAICompatibleAdapter({ baseUrl, apiKey: () => store.apiKey(id) })` with its `concurrency`.
  - The pool rebuilds an entry when the provider's `updatedAt` changes. A call already holding a slot on the old semaphore releases it there, so a change in concurrency only affects new calls.
- `generate(owner, req)` resolves `{ kind: "tier", module: owner, tier }`, which is how `forOwner(id)` gives a module its own assignment.
- `streamCall(owner, req)` takes `req.target` instead of `req.model`. Chat and agents resolve once per turn or run (spec: a call stays on its model).
- The log names a non-Gemini model as `<provider>/<model>`, so Gemini log lines are unchanged.
- The agents' `Semaphore(1)` gate stays in `AgentRuntime` and wraps the call before the provider slot, as today.
- `LlmService` still accepts a single `model` with tier names (`SingleModel`) next to `{ pool, resolve }`. It becomes a pool of one on the built-in provider, so hosts and tests without stored providers keep working unchanged.
- `Semaphore` moves to `llm/semaphore.ts`, re-exported from `service.ts`, because the pool and the service both need it and the service imports the pool's type.

*Alternative:* one `LlmService` per provider. Rejected, because the retry, logging and validation code would be shared awkwardly, and modules would need to know which service to call.

### 4. Estimated usage lives in `LlmService`, not in the adapters

- `ModelEnd.usage` becomes optional. An adapter sets it only when the provider reported usage. The OpenAI adapter stops reporting zeros. Gemini reports usage when `usageMetadata` is present.
- When it's missing, `LlmService` estimates `ceil(chars / 4)`:
  - input: the system instruction, `JSON.stringify` of the messages, and the tool declarations;
  - output: the answer text plus the tool calls' names and arguments.
- It then sets `usage` and `estimated: true` on the `ModelEnd`. Callers (tool loop budgets, logs, the module result) always see usage.
- In the log, estimated counts read `in=~1000 out=~100`. The `LlmResult` for modules keeps the SDK shape without a flag, because the proposal promises no SDK change.

### 5. Chat and agents resolve once

- `ChatEngine` options replace `model: string` with `target: () => Target`, called in `ChatTurn.run`. The tool loop carries `target` in place of `model`.
- `AgentRuntime` options replace `model` with a resolver and the store:
  - At run start, `execute` checks `def.model`. When it's unknown, or the creator may not use it (`store.allows(def.model, creator.role)`), the run fails as an invalid definition: "model X is not available to <creator>".
  - Otherwise it resolves `{ kind: "agent", agentModel: def.model }` and records `tokens_estimated` on finish.
- `parseAgent` only checks the shape: an optional string that matches the model id pattern. Whether the model exists and may be used is checked in `routes.ts` on create and update, and in the runtime at start. Both use the same `checkAgentModel(store, def, user)`, so "the same validation through any path" holds.
- `GET /api/agents/models` lists `store.models()` filtered by `allows(…, req.user.role)`, plus the resolved default. `models` joins the reserved agent names.

### 6. API and access

- `packages/core/src/llm/routes.ts` registers `/api/llm/providers`, `/api/llm/models`, `/api/llm/models/:id/test` and `/api/llm/assignments` the same way the MCP routes are added in `app.ts`. `"llm"` joins `ADMIN_AREAS`.
- `GET /api/llm/assignments` returns:
  - `roles`: `{ standard, fast, chat, agent }`, each `{ model?: id, default: { provider, model } }`;
  - `modules`: `[{ module, tier, model }]`;
  - `moduleIds`: the loaded in-process modules, for the page's picker.
- Model test: `LlmService.test(target, signal)` sends the prompt "Reply with the single word OK." with `maxOutputTokens: 16`, a 30-second limit and no retries, and is aborted when the admin's request closes, so a hung server holds the provider's slot briefly at most. It is logged under owner `models:test`. It answers `{ ok: true, model, durationMs, usage, estimated }` or `{ ok: false, kind, message }`.
- `POST /api/llm/roles/:role/test` tests what a role resolves to now, assigned or the environment's default. That covers the spec's "or the built-in default", since a default has no stored model to name.

### 7. Portal

- `pages/settings/ModelsPage.vue`, with three sections built from `@friday/portal-ui`'s `PageLayout`, `Card`, `DataTable`, `Drawer`, `Button`, `Input` and `Badge`, with native checkboxes and selects styled as on the other settings pages (portal-ui has no switch or select component):
  - Providers: add and edit in a drawer, with a write-only key field and a `Remove key` action.
  - Models: an `Everyone` switch saved immediately, and a `Test` result shown in the row.
  - Assignments: four role selects plus override rows, saved with one `PUT`.
- The route is `/settings/models`, and `lib/nav.ts` places it after Configuration.
- `AgentEditor.vue` gets a `Model` select fed by `GET /api/agents/models`, with `Default (<label>)` first. The run view marks estimated tokens with `~`.

### 8. Key redaction per request

`OpenAICompatibleAdapter` resolves the key once per call, and passes that value to `redact`, instead of reading it again. A key rotated during a call is still scrubbed from that call's errors. This settles the point left open by `llm-adapters`.

### 9. A tool call's `extra_content` goes back with it

Some OpenAI-compatible servers attach data to a tool call that they want back on the next request. Gemini's endpoint, for example, sends a thought signature as `extra_content.google.thought_signature` and refuses the next request without it. `OpenAICompatibleAdapter` keeps each call's `extra_content` as its own provider data (`adapter: "openai"`, by call id), and puts it back on that call when it builds the next request. Servers that send no such field, like Ollama and vLLM, get the same requests as before. This is within the `llm-adapters` rule that provider data belongs to the adapter that made it. Found in the 6.3 check.

## Risks / Trade-offs

- [OpenAI's newest models reject `max_tokens`] → Out of scope; the brain and agents target local servers. A per-model `options` column can come later. The model test will show the 400 at once.
- [A model is unshared while members' agents use it] → Those runs fail at start with a clear error instead of moving silently to another model (no fallback). Removing a model in use is refused outright.
- [Estimates differ from the real token counts] → They only drive budgets and logs, and are marked as estimates. Four characters per token is roughly right for English and Dutch, and conservative for code.
- [An admin-supplied base URL can point anywhere] → Only admins can set it, and the adapter refuses redirects. Friday already trusts admins with MCP server URLs.
- [A per-provider slot instead of one global bound] → The total number of calls can grow with each provider added. Every provider is bounded and defaults to 1, and the agents' gate is unchanged.
- [`per-user-calendars` also needs a core migration] → The number is claimed at merge time. Renumber during the rebase if it merges first.

## Migration Plan

- Migration 16 only adds tables and nullable or defaulted columns, so this deploy is not risky.
- After deploying, nothing changes until an admin assigns a model. Every call keeps resolving to the environment models on Gemini.
- Rollback: redeploy the previous image. It ignores the new tables and columns, and agents with a `model` simply run on `FRIDAY_TEXT_MODEL` again.
