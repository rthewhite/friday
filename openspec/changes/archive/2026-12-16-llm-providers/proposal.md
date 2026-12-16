# Proposal

> Second change after `llm-adapters` (archived 2026-11-16), which made chat, agents and `ctx.llm` speak provider-neutral types and built an OpenAI-compatible adapter that nothing uses yet. Scope decisions from the explore session and from 2026-12-07: agents get their own model in this change; admins decide which models members may pick; when a server reports no token usage, Friday estimates it.

## Why

Every text call still goes to Gemini, on models set in environment variables. We want to run background work on smaller models on our own, always-on hardware: the brain's nightly passes and agents first. That saves costs and keeps conversation data in the house. `llm-adapters` made this possible in code. This change makes it something an admin can set up in the portal and assign, without a restart.

## What Changes

- **Providers.** An admin adds OpenAI-compatible providers (Ollama, vLLM, llama.cpp, OpenAI itself and similar) with a name, a base URL, an optional API key, and how many calls may run on it at once. The key is encrypted with the master key, like MCP secret headers, and never shown again. Gemini stays a built-in provider that uses `GEMINI_API_KEY` as today.
- **Models.** An admin adds models on a provider: the provider's model name, a label, and whether everyone may pick it or only admins. A model can be tested from the portal with a short call.
- **Assignments.** An admin chooses the model for each role: the `standard` and `fast` tiers of `ctx.llm`, chat, and agents. They can also give a module its own model per tier, so the brain can run on a local model while other modules stay on Gemini. A role or tier with no assignment keeps today's environment model on Gemini (`FRIDAY_TEXT_MODEL`, `FRIDAY_TEXT_MODEL_FAST`, `FRIDAY_CHAT_MODEL`). Changes apply to the next call, without a restart.
- **Agents pick a model.** An agent definition gets an optional `model`. Without one it uses the agents' assigned model. Members choose from the models marked for everyone; admins from all. The Agents editor gets a model picker.
- **No fallback.** When a model's server can't be reached, the call fails as it does today (`unavailable`), and the chat turn, agent run or job fails. Friday never switches to another model by itself.
- **Concurrency per provider.** Each provider has its own limit. Gemini keeps `FRIDAY_LLM_CONCURRENCY`. Agents together still hold at most one model call at a time.
- **Estimated usage.** When a server reports no token usage, Friday estimates it from the text sent and received, so agent token budgets still work. The log line marks the counts as estimated.
- **Settings > Models.** A new admin page with providers, models and assignments.

Out of scope, each a possible later change:
- A model picker in the chat window.
- Other provider kinds (Anthropic, a second Gemini key) beyond OpenAI-compatible and the built-in Gemini.
- Voice: it stays on Gemini Live.
- `modules/brain/scripts/eval.ts` running against configured models.

## Capabilities

### New Capabilities

- `llm-providers`: stored providers and models (with encrypted keys), assignments of models to roles and per-module tiers, how a call resolves its model, the built-in Gemini provider and the environment fallback, per-provider concurrency, the admin API, model tests, and the Settings > Models page.

### Modified Capabilities

- `module-llm`: tiers resolve through assignments (and a module's own model) instead of only `FRIDAY_TEXT_MODEL`/`FRIDAY_TEXT_MODEL_FAST`; the concurrency bound becomes per provider; usage log lines name the provider when it isn't Gemini and mark estimated counts.
- `llm-adapters`: a call whose provider reports no usage ends with estimated token counts, marked as estimated, instead of zeros.
- `agents`: a definition has an optional `model`; a run uses it, else the agents' assigned model; members may pick only models available to everyone; budgets count estimated tokens; the API lists the models a user may pick; the Agents editor has a model picker.
- `portal-chat`: chat turns run on the chat model as assigned, falling back to `FRIDAY_CHAT_MODEL` and `FRIDAY_TEXT_MODEL`.
- `portal-shell`: the System section gets a `Models` page at `/settings/models`.

## Impact

- Core: a new store for providers, models and assignments (migration 16: `llm_providers`, `llm_models`, `llm_assignments`; `agents.model`), a model resolver in `packages/core/src/llm/`, `LlmService` routing each call to its provider's adapter and slot, `server.ts` wiring, the admin routes under `/api/llm/`, and `GET /api/agents/models`. `api/llm` becomes an admin-only area.
- Agents: `definition.ts` (`model`), `store.ts`, `runtime.ts`, `routes.ts`.
- Portal: a new `pages/settings/ModelsPage.vue`, `router.ts`, `lib/nav.ts`, and `AgentEditor.vue`.
- SDK and modules: no changes. Modules keep asking for a tier.
- Configuration: no new environment variables. The existing ones become the defaults when nothing is assigned. README and `.env.example` describe the Models page.
- Deploy: the migration only adds tables and a nullable column, so it is not risky.
- Other changes in flight: `per-user-calendars` may also add a core migration. The migration number is claimed at merge time (CLAUDE.md).
