# Spec Delta

## MODIFIED Requirements

### Requirement: Core owns the provider, the key and the models

Core SHALL serve `ctx.llm` through its provider-neutral model interface (as specified in `llm-adapters`), separately from the Live session. The model, and with it the provider, for each call SHALL be resolved for the calling module and the requested tier as specified in `llm-providers`. Without assignments, the `standard` tier SHALL use `FRIDAY_TEXT_MODEL` and the `fast` tier `FRIDAY_TEXT_MODEL_FAST`, falling back to `FRIDAY_TEXT_MODEL`, on the built-in Gemini provider, using the Gemini API key resolved from core's configuration on each call (as specified in `secret-management`). The result SHALL name the model that the call used: the provider's model name. Modules SHALL NOT be able to name a model, choose a provider, or supply credentials.

#### Scenario: Tier selection
- **WHEN** no assignments exist, `FRIDAY_TEXT_MODEL_FAST` is unset and a module asks for tier `fast`
- **THEN** the call uses `FRIDAY_TEXT_MODEL`, and the result names that model

#### Scenario: Key changed in the portal
- **WHEN** a new `GEMINI_API_KEY` is saved for scope `core`
- **THEN** the next `ctx.llm` call on the built-in Gemini provider authenticates with the new key, without a restart

#### Scenario: Provider is not the module's choice
- **WHEN** a module passes a provider name or an API key in its request
- **THEN** they are not used: the call goes to the model its module and tier resolve to, with that provider's own key

#### Scenario: A module on its own model
- **WHEN** the brain's `standard` tier is assigned `qwen-14b` on provider `gpu-box`, and the brain asks for tier `standard`
- **THEN** the call goes to `gpu-box`, and the result names `qwen3:14b`

### Requirement: Concurrency is bounded

Each provider SHALL run at most its own number of text-model calls at a time, across all modules, chat turns, agent runs and model tests: the built-in Gemini provider `FRIDAY_LLM_CONCURRENCY` (default 2), and every stored provider its `concurrency`. A chat model call SHALL hold its slot for as long as it streams. Further calls to a provider SHALL wait in arrival order and SHALL NOT wait for other providers' calls. Model calls of agent runs SHALL together hold at most one slot at a time, whichever their providers: an agent call SHALL wait for the other agent calls to finish before it waits for a slot, so with two or more slots on a provider, chat and modules always have a slot there that agents cannot take.

#### Scenario: Burst of calls
- **WHEN** a module starts 5 calls at once on the built-in provider with the default limit
- **THEN** 2 run immediately and the others start as earlier calls finish

#### Scenario: Chat and a module share the bound
- **WHEN** a module has 2 calls running on the built-in provider with the default limit and a chat message arrives for a chat model on that provider
- **THEN** the chat model call starts as soon as one of the module calls finishes

#### Scenario: Agents leave a slot for chat
- **WHEN** two agents on the built-in provider are running with the default limit and a chat message arrives
- **THEN** one agent model call is in flight, the other agent waits, and the chat model call starts at once

#### Scenario: Providers don't wait for each other
- **WHEN** the brain's nightly pass holds the single slot of `gpu-box` and a chat message arrives for a chat model on the built-in provider
- **THEN** the chat model call starts at once

### Requirement: Usage is logged without content

Every call SHALL be logged once when it settles, with the calling module's id, the model (prefixed with its provider's id and a slash when the provider is not the built-in Gemini), the input and output token counts, the latency, the outcome (`ok`, or the error kind), and, when attempts failed, the reason for each failed attempt: the HTTP status or `network`, and the wait before the next attempt. Estimated token counts SHALL be marked as estimated. Prompts, messages and responses SHALL NOT be logged.

#### Scenario: Log line
- **WHEN** module `brain` makes a successful call
- **THEN** one log line names `brain`, the model, the token counts, the duration, and `ok`, and contains none of the prompt text

#### Scenario: Retries are explained
- **WHEN** a call succeeds on its third attempt after a 429 with a 37-second wait and a 503
- **THEN** its log line records 3 attempts with the reasons `429` (with the 37-second wait) and `503`

#### Scenario: A local model without usage
- **WHEN** the brain's call to `qwen3:14b` on `gpu-box` succeeds and the server reports no usage
- **THEN** the log line names `gpu-box/qwen3:14b` and marks its token counts as estimated
