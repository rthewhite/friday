# llm-providers Specification

## Purpose

Lets an admin choose which language models Friday's text generation runs on: OpenAI-compatible providers next to the built-in Gemini, the models on them, and which model each role, module tier and agent uses. Text work such as the brain's nightly passes and agents can then run on the household's own hardware.

## Requirements

### Requirement: Providers are stored with encrypted keys

Core SHALL store model providers in `friday.db`. A provider SHALL have:
- an `id`: kebab-case (`^[a-z][a-z0-9-]*$`), at most 32 characters, unique, never changed after creation, and not `gemini`;
- a `label`: 1 to 60 characters;
- a `kind`: `openai` (an OpenAI-compatible chat-completions server);
- a `baseUrl`: an absolute `http` or `https` URL;
- an optional `apiKey`;
- a `concurrency`: 1 to 16 (default 1), the number of model calls that may run on it at once.

An `apiKey` SHALL be encrypted with `FRIDAY_MASTER_KEY` as configuration secrets are, and SHALL never be returned by any API. A provider SHALL be listed with `hasKey` instead. Saving a provider without a key value SHALL keep its stored key, and an explicit empty key SHALL remove it. A save that moves the base URL to another protocol, host or port SHALL be refused while a key is stored, unless it gives a new key or removes the key, so a stored key is never sent to a host it wasn't entered for. A new key value without a master key SHALL be refused, while providers without a key keep working. A stored key that can't be decrypted (the master key changed) SHALL make the provider's calls fail with `unavailable` and a message saying the key must be entered again, without retries.

Core SHALL also list a built-in provider `gemini` of kind `gemini`, which uses the Gemini API key resolved from core's configuration (as specified in `secret-management`) and the concurrency `FRIDAY_LLM_CONCURRENCY`. The built-in provider SHALL NOT be changed or removed.

#### Scenario: A local server without a key
- **WHEN** an admin adds provider `gpu-box` with base URL `http://192.168.1.90:11434/v1`, no key and concurrency 1
- **THEN** it is stored, listed with `hasKey: false`, and survives a restart

#### Scenario: A key is write-only
- **WHEN** an admin adds a provider with an API key, and later saves it again with only a new label
- **THEN** listings show `hasKey: true` and never the key, and the stored key is unchanged

#### Scenario: A key doesn't follow the URL to another host
- **WHEN** a provider with a stored key is saved with its base URL moved from `https://api.openai.com/v1` to `http://192.168.1.99/v1`, and no key
- **THEN** the save is refused with a message to enter the key again or remove it, and nothing changes; with a new key, or with the key removed, it is saved

#### Scenario: No master key
- **WHEN** `FRIDAY_MASTER_KEY` is not set and an admin saves a provider with an API key
- **THEN** the save is refused with a message that keys need the master key, and nothing is stored

#### Scenario: The built-in provider
- **WHEN** an admin tries to change or remove provider `gemini`
- **THEN** the request is refused, and `gemini` stays listed with its concurrency from `FRIDAY_LLM_CONCURRENCY`

### Requirement: Models are stored on a provider

Core SHALL store models in `friday.db`. A model SHALL have:
- an `id`: kebab-case, at most 40 characters, unique, never changed after creation;
- a `provider`: the id of a stored or the built-in provider;
- a `name`: the provider's own model name, such as `qwen3:14b` or `gemini-3.8-pro`, 1 to 200 characters;
- a `label`: 1 to 60 characters;
- `everyone`: whether members may pick it for their agents (default `false`).

A provider that still has models SHALL NOT be removed. A model that is assigned to a role or a module tier, or that an agent names, SHALL NOT be removed. Such a removal SHALL be refused with a message naming where the model is used, giving a count for agents.

#### Scenario: A model on a local provider
- **WHEN** an admin adds model `qwen-14b` on provider `gpu-box` with name `qwen3:14b`
- **THEN** it is stored and listed with its provider and `everyone: false`

#### Scenario: A model in use
- **WHEN** an admin removes `qwen-14b` while the brain's `standard` tier uses it and two agents name it
- **THEN** the removal is refused with a message naming the brain's standard tier and 2 agents

#### Scenario: A provider with models
- **WHEN** an admin removes `gpu-box` while `qwen-14b` is on it
- **THEN** the removal is refused, naming the model

### Requirement: Assignments choose the model for each role and module tier

An admin SHALL be able to assign a stored model to each role: `standard` and `fast` (the tiers of `ctx.llm`), `chat` and `agent`. They SHALL also be able to give a module its own model for a tier. A role or tier without an assignment SHALL keep the environment's model on the built-in Gemini provider. The model for a call SHALL be resolved as follows:
- `ctx.llm` tier `standard`: the module's own `standard` model, else the `standard` assignment, else `FRIDAY_TEXT_MODEL`;
- `ctx.llm` tier `fast`: the module's own `fast` model, else the `fast` assignment, else `FRIDAY_TEXT_MODEL_FAST` when it is set, else the model `standard` resolves to for that module;
- a chat turn: the `chat` assignment, else `FRIDAY_CHAT_MODEL`, else `FRIDAY_TEXT_MODEL`;
- an agent run: the agent's own model (as specified in `agents`), else the `agent` assignment, else `FRIDAY_TEXT_MODEL`.

A changed assignment SHALL apply to the next model call, chat turn or agent run that starts, without a restart.

#### Scenario: Nothing assigned
- **WHEN** no assignment exists and `FRIDAY_TEXT_MODEL` is `gemini-flash-latest`
- **THEN** `ctx.llm`, chat and agents run on `gemini-flash-latest` through the built-in Gemini provider, as before this change

#### Scenario: The brain on a local model
- **WHEN** the brain's `standard` tier is assigned `qwen-14b` and no other assignment exists
- **THEN** the brain's `standard` calls go to `gpu-box` with model `qwen3:14b`, and another module's `standard` calls stay on `FRIDAY_TEXT_MODEL`

#### Scenario: Fast follows standard
- **WHEN** `standard` is assigned `qwen-14b`, and neither `fast` nor `FRIDAY_TEXT_MODEL_FAST` is set
- **THEN** a module's `fast` call uses `qwen-14b`

#### Scenario: Assignment changed
- **WHEN** an admin changes the `chat` assignment while no turn runs
- **THEN** the next chat turn uses the new model

### Requirement: A call stays on its model

A model call SHALL use the model resolved when it starts. A chat turn and an agent run SHALL resolve their model once when they start and use it for every model call of the turn or run. When a model's server cannot be reached or fails, the call SHALL fail with the error kinds and retries of `module-llm`. Core SHALL NOT send the call to any other model.

#### Scenario: Local server off
- **WHEN** the brain's `standard` tier is assigned a model on `gpu-box` and that server refuses connections
- **THEN** the call fails with `unavailable` after its retries, the brain's job run fails, and no call goes to Gemini

#### Scenario: Assignment changed during a turn
- **WHEN** the `chat` assignment changes while a chat turn is in its second model round
- **THEN** the turn's remaining rounds stay on the model it started with

### Requirement: Models can be tested

An admin SHALL be able to test a stored model, or the built-in default, with one short call that asks for a one-word answer, outside the usage of any module. The test SHALL report either success with the answering model, the duration, and the token usage (marked when estimated), or the error kind and message. A test SHALL take a slot of the model's provider like any other call.

#### Scenario: A working model
- **WHEN** an admin tests `qwen-14b` and the server answers
- **THEN** the result shows success, the duration and the usage

#### Scenario: A wrong base URL
- **WHEN** an admin tests a model whose provider's base URL points at nothing
- **THEN** the result shows `unavailable` with the error message, and nothing else changes

### Requirement: Models API

Core SHALL serve, to admins only:
- `GET /api/llm/providers`: the built-in and stored providers; `POST /api/llm/providers` (201), `PUT /api/llm/providers/:id` (200), and `DELETE /api/llm/providers/:id` (204);
- `GET /api/llm/models`: the stored models with their provider; `POST /api/llm/models` (201), `PUT /api/llm/models/:id` (200), `DELETE /api/llm/models/:id` (204), and `POST /api/llm/models/:id/test`, which answers 200 with the test result whether or not the model worked;
- `GET /api/llm/assignments`: each role and each module tier override with its model, and what an unassigned role resolves to from the environment; `PUT /api/llm/assignments`: replaces the assignments.

An invalid body SHALL answer 400 with the message, a taken id 409, a changed id 400, an unknown id 404, a removal of something in use 409, an assignment naming an unknown model 400, and a key without a master key 503. Members SHALL get 403 on every path under `/api/llm/`.

#### Scenario: A member asks
- **WHEN** a member calls `GET /api/llm/models`
- **THEN** the response is 403

#### Scenario: Assignment to an unknown model
- **WHEN** an admin puts an assignment of `chat` to model `nope`
- **THEN** the response is 400 naming `nope`, and the assignments are unchanged

### Requirement: Models page

The portal SHALL provide a `Models` page at `/settings/models` for admins, with three sections:
- `Providers`: the built-in Gemini provider (read-only) and the stored ones, with label, base URL, whether a key is set, and concurrency. Adding or editing opens a side panel. The key field is write-only, with a way to remove a stored key.
- `Models`: each model's label, provider, provider model name and `Everyone` switch, with `Test` showing the result inline. Adding or editing opens a side panel.
- `Assignments`: the four roles, each with a choice of the stored models or `Default`, where `Default` names the environment model it resolves to; and the module tier overrides, which can be added for any loaded module and removed.

A refused change SHALL show the API's message.

#### Scenario: Put the brain on the local model
- **WHEN** an admin adds a module override for `brain`, tier `standard`, with `qwen-14b`, and saves
- **THEN** the Assignments section lists the override, and the brain's next `standard` call uses `qwen-14b`

#### Scenario: Default named
- **WHEN** no `chat` assignment exists and `FRIDAY_CHAT_MODEL` is unset
- **THEN** the chat role shows `Default` naming `FRIDAY_TEXT_MODEL`'s model on Gemini
