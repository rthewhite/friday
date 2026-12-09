# Spec Delta

## MODIFIED Requirements

### Requirement: Agents are stored definitions

Core SHALL store agent definitions in `friday.db`. A definition SHALL have:
- a `name`: kebab-case (`^[a-z][a-z0-9-]*$`), at most 40 characters, unique, never changed after creation, and not one of `tools`, `runs`, `actions`, `models` or `new` (paths of the API and the portal),
- a `description`: one line of 1 to 200 characters,
- `instructions`: markdown of 1 to 20000 characters,
- an optional `schedule`: a five-field cron expression, evaluated in `FRIDAY_TIMEZONE` as background jobs are,
- `enabled` (default `true`) and `startable` (default `false`),
- `tools`: 0 to 50 entries, each `{ pattern, mode }` with `mode` `auto` or `approve`,
- `budgets`: `maxToolCalls` (1 to 200, default 30), `maxTokens` (input and output tokens of all model calls together, 10000 to 2000000, default 200000) and `maxMinutes` (1 to 60, default 10),
- an optional `model`: the id of a stored model (as specified in `llm-providers`) that the agent's creator may use. An admin may use every stored model, and a member only the models marked for everyone.

Every definition SHALL be checked by the same validation when it is created or updated through any path, and again when a run starts. A definition that fails validation SHALL NOT be stored, and a run whose definition fails validation SHALL fail before any model call.

#### Scenario: Create an agent
- **WHEN** the user saves `weekly-review` with a description, instructions, schedule `0 18 * * 0` and two tool entries
- **THEN** it is stored with `enabled: true`, `startable: false`, the default budgets and no model, and survives a restart

#### Scenario: Invalid definition
- **WHEN** a definition has the name `Weekly Review`, an empty description, or the schedule `every sunday`
- **THEN** it is refused with a message naming the problem and nothing is stored

#### Scenario: Reserved name
- **WHEN** a definition is named `tools` or `models`
- **THEN** it is refused, since `/api/agents/tools` and `/api/agents/models` are paths of the API

#### Scenario: Budget out of range
- **WHEN** a definition sets `maxMinutes: 120`
- **THEN** it is refused with a message stating the allowed range

#### Scenario: A member picks an admin-only model
- **WHEN** a member saves an agent with a model that is not marked for everyone
- **THEN** it is refused with a message that the model is not available to them, and nothing is stored

#### Scenario: A model is no longer shared
- **WHEN** an admin turns off `everyone` on the model a member's agent names, and that agent's schedule comes up
- **THEN** the run fails before any model call, with an error that the model is not available to the agent's creator

### Requirement: An agent run is a model loop over the agent's tools

A run SHALL:
- build its system prompt from a fixed agent preamble and the agent's instructions. The preamble SHALL state the agent's name, the current local weekday, date and time with the household zone, that the agent runs unattended and nobody reads its text until the run is over, that some tools may answer that the call was queued for the user's approval and the agent must continue without that call's result, and that its final answer is the run's summary for the user;
- send as its first user message the request text when the run has one, and otherwise a fixed message asking the agent to start;
- take the agent's tools when it starts and use that set for its whole lifetime;
- resolve its model when it starts (the agent's `model`, else the `agent` assignment, else `FRIDAY_TEXT_MODEL`, as specified in `llm-providers`) and use it for every model call of the run;
- call that model in rounds, running the tool calls of each round and sending their results back, until the model answers without tool calls;
- make every tool call with channel `agent` and the run's conversation id, and answer a call that has not settled after `FRIDAY_AGENT_TOOL_TIMEOUT_MS` (default 60000) with a timeout error;
- answer a call to a tool outside the agent's tools with an error, without calling any handler.

The run SHALL be recorded as a conversation on the `agent` channel: its first user message, the model's text, and every tool call with its arguments and result. The run's summary SHALL be the model's final answer, cut to 2000 characters. Model calls SHALL be logged with the owner `agent:<name>`.

#### Scenario: A scheduled check
- **WHEN** `weekly-review` runs on its schedule, calls `calendar_list_events`, then answers "Busy week: 14 meetings, Thursday is free"
- **THEN** the run is `ok` with that summary, and its conversation holds the start message, the tool call with its result, and the answer

#### Scenario: The model reaches outside its tools
- **WHEN** the model of a run with only calendar tools calls `brain_remember`
- **THEN** the call returns an error saying the tool is not available, the brain is unchanged, and the run continues

#### Scenario: Request text
- **WHEN** a run is started with the request "only look at the friday repo"
- **THEN** the run's first user message is that text

#### Scenario: An agent on a local model
- **WHEN** `security-sweep` names model `qwen-14b` and runs
- **THEN** every model call of the run goes to `gpu-box` with `qwen3:14b`, while agents without a model use the `agent` assignment

#### Scenario: The local server is off
- **WHEN** an agent's model is on a provider whose server can't be reached
- **THEN** the run fails with the `unavailable` error, and no call goes to another model

### Requirement: Budgets bound every run

A run SHALL stop when the next model call or tool call would exceed one of its budgets: more tool calls than `maxToolCalls` in total, more than `maxTokens` input and output tokens for its model calls together (reported usage, or estimated usage when the provider reports none, as specified in `llm-adapters`), or a running time longer than `maxMinutes`. The calls of the round that crossed the limit SHALL NOT be run and SHALL be recorded with an error saying so. The run's outcome SHALL be `budget_exceeded`, with a summary naming the budget. Calls parked for approval SHALL count as tool calls. When `maxMinutes` passes during a model call or tool call, that call SHALL be abandoned.

#### Scenario: Too many tool calls
- **WHEN** an agent with `maxToolCalls: 5` has made 4 calls and the model asks for 3 more in one round
- **THEN** none of the 3 is run, each is recorded with an error, and the run ends `budget_exceeded` naming the tool call budget

#### Scenario: Wall time
- **WHEN** a run with `maxMinutes: 10` is still waiting for a model call after 10 minutes
- **THEN** the call is aborted and the run ends `budget_exceeded` naming the time budget

#### Scenario: Tokens on a server without usage
- **WHEN** an agent with `maxTokens: 10000` runs on a model whose server reports no usage, and its estimated usage passes 10000
- **THEN** the run ends `budget_exceeded` naming the token budget

### Requirement: Agents API

Core SHALL serve:
- `GET /api/agents`: the requesting user's agents, each definition with its unmatched patterns, whether it is running, its next scheduled run, its last run, and its number of pending actions;
- `POST /api/agents`: create, responding 201 with the agent; `PUT /api/agents/:name`: replace the definition, responding 200; `DELETE /api/agents/:name`: cancel a running run and remove the agent with its runs and actions, responding 204;
- `GET /api/agents/tools`: the tools offered in the `agent` channel with name, owner and description, for the editor;
- `GET /api/agents/models`: the models the requesting user may pick for an agent, each with id, label and provider label, and the model an agent without one resolves to;
- `POST /api/agents/:name/run` with optional `request`: start a run, responding 202 with the run id, or 409 when it is already running;
- `GET /api/agents/:name/runs`: its runs, newest first; `GET /api/agents/runs/:id`: one run with its actions; `POST /api/agents/runs/:id/cancel`;
- `POST /api/agents/actions/:id/approve` and `POST /api/agents/actions/:id/reject`, responding 409 when the action is no longer pending.

A definition that fails validation SHALL respond 400 with the message, a duplicate name 409, a changed name 400, and an unknown name or id, or another user's agent, run or action, 404.

#### Scenario: Duplicate name
- **WHEN** a client posts an agent named `weekly-review` and it already exists
- **THEN** the response is 409

#### Scenario: Delete a running agent
- **WHEN** `DELETE /api/agents/weekly-review` is called while it runs
- **THEN** the run is cancelled, the agent, its runs and its actions are removed, its job is unscheduled, and the response is 204

#### Scenario: Models a member may pick
- **WHEN** a member calls `GET /api/agents/models` and one of three stored models is marked for everyone
- **THEN** the response lists only that model, and the default an agent without a model gets

### Requirement: Agents page

The portal SHALL provide an `Agents` page at `/agents` listing each of the logged-in user's agents with a status dot (last outcome, or running), name, description, enabled, schedule in readable form, next run, last run, and a count of pending actions. It SHALL offer `New agent`. Opening an agent SHALL show an editor for every field of the definition, with the tool entries as rows of pattern and `auto`/`approve`, the tools each pattern matches (from `GET /api/agents/tools`) and unmatched patterns marked, and the model as a choice of the models from `GET /api/agents/models` plus `Default`, naming the model `Default` resolves to. It SHALL offer `Run now` with an optional request, and `Delete` with confirmation. The agent's run history SHALL list trigger, start, duration, outcome and summary. Opening a run SHALL show its request, budget use (with estimated tokens marked), summary or error, a link to its conversation on the Conversations page, `Cancel` while it runs, and its actions with tool, arguments, state and result, with `Approve` and `Reject` on pending ones.

#### Scenario: Approve from the run page
- **WHEN** the user opens a run with a pending `github__create_pull_request` action and chooses `Approve`
- **THEN** the action shows `executed` with the tool's result, and the agent's pending count drops by one

#### Scenario: Unmatched pattern shown
- **WHEN** an agent's entry `github__*` matches no tool
- **THEN** the editor marks that entry as matching nothing

#### Scenario: Pick a model
- **WHEN** the user picks `Qwen 14B (GPU box)` in the editor and saves
- **THEN** the agent is stored with that model, and its next run uses it
