# Spec Delta

## MODIFIED Requirements

### Requirement: A chat turn runs against the chat model

Each chat message SHALL be answered by one turn against a non-Live text model: the chat model as resolved in `llm-providers` when the turn starts (the `chat` assignment, else `FRIDAY_CHAT_MODEL`, else `FRIDAY_TEXT_MODEL` on the built-in Gemini provider, with the Gemini API key resolved from core's configuration for each model call of the turn, as specified in `secret-management`). Every model call of the turn SHALL use that model. The turn SHALL send the chat system prompt, the thread's history, the new message, and the declarations of the tools available in the `chat` channel, read from the registry when the turn starts. The chat system prompt SHALL be the shared base and the chat part, followed by the module context for channel `chat` (as specified in `module-system`) when it is not empty. The module context SHALL be rendered once when the turn starts and used for every model call of that turn. The chat part of the prompt SHALL allow markdown and complete answers instead of short spoken ones.

#### Scenario: Model fallback
- **WHEN** no `chat` assignment exists, `FRIDAY_CHAT_MODEL` is unset and `FRIDAY_TEXT_MODEL` is `gemini-flash-latest`
- **THEN** chat turns use `gemini-flash-latest`

#### Scenario: Assigned chat model
- **WHEN** an admin assigns `chat` to a model on another provider
- **THEN** the next chat turn runs on that model, and a turn already running finishes on the model it started with

#### Scenario: Tools changed between turns
- **WHEN** an MCP server is added in the portal between two messages of the same thread
- **THEN** the second turn declares that server's tools

#### Scenario: Voice-only tools are not offered
- **WHEN** a chat turn starts
- **THEN** its declarations contain `get_current_time` and do not contain `set_timer` or `end_conversation`

#### Scenario: Module context in a chat turn
- **WHEN** module `brain` provides context and a chat message is sent
- **THEN** every model call of that turn uses the base, the chat part, and then the `brain` context

#### Scenario: Context changes between turns
- **WHEN** a provider's output changes between two messages of the same thread
- **THEN** the second turn uses the new output

### Requirement: Chat model calls follow the text-model policy

Each model call in a chat turn SHALL take a slot of its provider's text-model concurrency bound (as specified in `module-llm`) for as long as it streams, SHALL be bounded by `FRIDAY_LLM_TIMEOUT_MS`, and SHALL map failures to the error kinds of `module-llm`. Failures before the call has produced any output SHALL be retried with the `module-llm` retry policy. A failure after output SHALL NOT be retried and SHALL end the turn with an `error` event. Each call SHALL be logged once when it settles in the `module-llm` format with caller `chat`, without prompts, history or answers.

#### Scenario: Rate limit before output
- **WHEN** the first attempt of a chat model call gets a 429 with a 3-second wait
- **THEN** the call is retried after 3 seconds, the stream continues normally, and the log line records the failed attempt

#### Scenario: Failure after output
- **WHEN** the model connection fails after text was streamed
- **THEN** the call is not retried and the stream ends with `error` of kind `unavailable`
