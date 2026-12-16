# portal-chat Specification

## Purpose
Lets the user type to Friday in the portal as chat threads that can be resumed later. Each message is one streamed turn against a text model, with the same tools as voice and a record in the conversation store.

## Requirements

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

### Requirement: The whole thread is replayed as history

A turn on an existing thread SHALL send every stored entry of that conversation in order. User entries SHALL be sent as user turns and assistant entries as model turns, interrupted ones included with the text that was stored. Each tool entry SHALL be sent as the model's function call with its arguments, followed by that function's response before the next call. A result marked truncated SHALL be sent as `{ "truncated": true, "partial": <stored text> }`, and a tool entry without a result as `{ "error": "no result" }`. Thought summaries SHALL NOT be part of the history.

#### Scenario: Resume after days
- **WHEN** a thread asked "is the living room light on?", recorded a tool entry with the answer `on`, and the user sends "turn it off" two days later
- **THEN** the model receives the earlier question, the function call and its response, the earlier answer, and then "turn it off"

#### Scenario: Truncated result
- **WHEN** a stored tool result was cut to 4000 characters
- **THEN** the function response in the history is `{ "truncated": true, "partial": <the 4000 stored characters> }`

### Requirement: Tool calls run in a loop until the model answers

When the model responds with function calls, the turn SHALL call each tool through the registry, restricted to the `chat` channel, send the results back, and ask the model again, until the model responds without function calls. Each tool call SHALL be bounded by `FRIDAY_CHAT_TOOL_TIMEOUT_MS` (default 30000). A call that exceeds it SHALL be answered with `{ "error": "timed out after <ms> ms" }`, and its late result SHALL be discarded. Scheduling hints and `endConversation` requests in results SHALL be ignored. A turn SHALL make at most 10 rounds of tool calls; the model's next function calls SHALL then not run, SHALL each be settled and recorded with an error result saying so, and SHALL end the turn with an error of kind `too_many_tool_calls`. A model call that ends without function calls for any reason other than a normal stop (such as the output limit or a malformed function call) SHALL end the turn with an error of kind `invalid_output`, and any text streamed in it SHALL be stored as interrupted.

#### Scenario: Two tools, then an answer
- **WHEN** the user asks "turn off the light and find Dune" and the model calls `ha_turn_off`, then `jellyfin_search`, then answers in text
- **THEN** both tools run in that order, each result is sent back to the model, and the turn ends with the text answer

#### Scenario: Hanging tool
- **WHEN** a tool does not settle within `FRIDAY_CHAT_TOOL_TIMEOUT_MS`
- **THEN** the model receives the timeout error as that call's result and the turn continues

#### Scenario: Voice-only tool requested
- **WHEN** the model calls `end_conversation` in a chat turn
- **THEN** the call is answered with `{ "error": "unknown tool end_conversation" }` and nothing is closed

### Requirement: Chat turns are recorded as chat conversations

Every turn SHALL be recorded in the conversation store with channel `chat` and no device: the message as a user entry with input `text`, stored before the model is first called, then assistant entries and tool entries in order. A message without a conversation id SHALL start a new conversation. A message with the id of a chat conversation SHALL append to it, making it active again. After a turn, the conversation SHALL NOT be ended explicitly: it SHALL stay active and go quiet by the inactivity rule. When the answer fails after text was streamed, the streamed text SHALL be stored as an assistant entry marked interrupted.

#### Scenario: New thread
- **WHEN** the user sends a first message without a conversation id
- **THEN** a conversation with channel `chat` is created, holding the user entry and the answer

#### Scenario: Thread stays open between messages
- **WHEN** a turn completes and no message follows for 10 minutes
- **THEN** the conversation is still `active`, and it becomes `quiet` once `FRIDAY_CONVERSATION_QUIET_MINUTES` have passed without activity

#### Scenario: Failure mid-answer
- **WHEN** the model connection fails after "Dune is" was streamed
- **THEN** the conversation holds the user entry and an interrupted assistant entry "Dune is"

### Requirement: Chat API streams the turn

`POST /api/chat` SHALL accept a JSON body `{ "text": <string>, "conversationId"?: <string> }`. A body over 100 kB SHALL respond 413. An empty or missing `text` SHALL respond 400. A `conversationId` that is unknown, not a `chat` conversation, or another user's conversation SHALL respond 404. A message for a conversation whose turn is still running SHALL respond 409. Otherwise the response SHALL be a `text/event-stream` in which each event has an event name and a JSON `data` line:
- `start`: `{ conversationId }`, always the first event;
- `thinking`: `{ text }`, a fragment of the model's thought summary;
- `text`: `{ text }`, a fragment of the answer, in order;
- `tool_call`: `{ id, name, args }`, as soon as the model requests a call, where `id` numbers the turn's calls from 1;
- `tool_result`: `{ id, name, result }`, when the call settles or times out, carrying the `id` of its call (parallel calls settle in any order);
- `done`: `{ conversationId }`, the last event of a successful turn;
- `error`: `{ kind, message }`, the last event of a failed turn, with the kinds of `module-llm` plus `too_many_tool_calls`.
The server SHALL send a comment line at least every 15 seconds while the turn is running, so that proxies keep the stream open.

#### Scenario: Streamed answer
- **WHEN** the portal posts `{ "text": "what time is it?" }`
- **THEN** the stream carries `start`, `tool_call` for `get_current_time`, its `tool_result`, one or more `text` events, and `done`, in that order

#### Scenario: Busy thread
- **WHEN** a second message is posted for a conversation while its first turn is still streaming
- **THEN** the response is 409 and the first turn is unaffected

#### Scenario: Voice conversation id
- **WHEN** a message is posted with the id of a `voice` conversation
- **THEN** the response is 404 and nothing is recorded

#### Scenario: Model unavailable
- **WHEN** the Gemini API key is not configured
- **THEN** the stream carries `start` and then `error` with kind `unavailable`, and the user entry is stored

#### Scenario: Another user's thread
- **WHEN** member `Sanne` posts a message with the id of the owner's chat thread
- **THEN** the response is 404 and nothing is recorded

### Requirement: A turn outlives its client

When the client disconnects during a turn, the turn SHALL continue to completion, including its tool calls, and SHALL be recorded as if the client were connected. Events after the disconnect SHALL be dropped.

#### Scenario: Page reloaded mid-turn
- **WHEN** the user reloads the Chat page while a tool call is running
- **THEN** the tool call completes, the answer is recorded, and opening the thread afterwards shows it

### Requirement: Chat model calls follow the text-model policy

Each model call in a chat turn SHALL take a slot of its provider's text-model concurrency bound (as specified in `module-llm`) for as long as it streams, SHALL be bounded by `FRIDAY_LLM_TIMEOUT_MS`, and SHALL map failures to the error kinds of `module-llm`. Failures before the call has produced any output SHALL be retried with the `module-llm` retry policy. A failure after output SHALL NOT be retried and SHALL end the turn with an `error` event. Each call SHALL be logged once when it settles in the `module-llm` format with caller `chat`, without prompts, history or answers.

#### Scenario: Rate limit before output
- **WHEN** the first attempt of a chat model call gets a 429 with a 3-second wait
- **THEN** the call is retried after 3 seconds, the stream continues normally, and the log line records the failed attempt

#### Scenario: Failure after output
- **WHEN** the model connection fails after text was streamed
- **THEN** the call is not retried and the stream ends with `error` of kind `unavailable`

### Requirement: Chat page

The portal SHALL provide a `Chat` page at `/chat` (a new thread) and `/chat/:id` (an existing chat thread). It SHALL list the logged-in user's chat conversations, most recent activity first, with their preview and last activity, with a `New chat` action and loading of more threads on request. The selected thread's stored entries SHALL be shown in order: user messages, assistant answers rendered as markdown (interrupted ones marked), and tool entries collapsed to their name and expandable to arguments and result. While a turn streams, the page SHALL show thought summaries dimmed and collapsible, answer text as it arrives, and tool calls as they start and settle. The message input SHALL send on Enter, insert a newline on Shift+Enter, and be disabled while a turn runs. After the first message of a new thread, the URL SHALL become `/chat/<id>`. A failed turn SHALL show its error below any partial answer. An unknown, non-chat or other user's id SHALL show a "not found" notice with a link to a new chat.

Below 768 px wide, down to 360 px:
- **Thread list:** the thread list SHALL be a panel that a `Threads` button slides in over the thread, which closes when a thread or `New chat` is chosen, the backdrop is tapped or Escape is pressed.
- **Layout:** the page SHALL fill the screen below the portal's top bar: the thread's header at the top, the messages scrolling between them, and the message input at the bottom. When the on-screen keyboard opens, the message input SHALL stay directly above the keyboard, and the top bar and the thread's header SHALL stay in view. Scrolling the messages SHALL NOT scroll or refresh the page.
- **Message input:** it SHALL use at least 16 px text, so that focusing it does not zoom the page. It SHALL start one line high and grow with its text up to a limit, after which it scrolls. Its placeholder SHALL be short and not mention Shift+Enter, and the keyboard's return key SHALL be labelled as sending.
- **Send button:** it SHALL be a round icon button as tall as the one-line message input, beside it, with `Send` as its accessible name.

From 768 px wide, the thread list, the message input and the `Send` button SHALL be shown as before this change.

#### Scenario: Continue an old thread
- **WHEN** the user opens a chat thread from last week and sends a message
- **THEN** the earlier messages are shown, the new answer streams below them, and the thread moves to the top of the list

#### Scenario: New thread gets a URL
- **WHEN** the user sends a first message on `/chat`
- **THEN** the URL becomes `/chat/<id>` for the new conversation and the thread appears in the list

#### Scenario: Focus the message input on a phone
- **WHEN** the user taps the message input on an iPhone
- **THEN** the page does not zoom, the keyboard opens with the message input directly above it, and the portal's top bar and the thread's title are still visible

#### Scenario: Send button on a phone
- **WHEN** the Chat page is shown 390 px wide
- **THEN** the send button is a round icon button as tall as the message input beside it, and a screen reader announces it as `Send`

#### Scenario: Longer message on a phone
- **WHEN** the user types a message of four lines on a phone
- **THEN** the message input grows to show the four lines without a resize handle

#### Scenario: Pick a thread on a phone
- **WHEN** the user taps `Threads` on a phone and chooses a thread
- **THEN** the thread list slides over the thread, closes when the thread is chosen, and the chosen thread is shown

#### Scenario: Desktop composer unchanged
- **WHEN** the Chat page is shown 1280 px wide
- **THEN** the thread list is a column beside the thread, and the message input is two lines high with the placeholder that mentions Shift+Enter, next to a `Send` button with its label

### Requirement: Model output is rendered without raw HTML

Markdown in assistant answers SHALL be rendered with raw HTML disabled, so HTML in model output is shown as text and never executed. Links SHALL open in a new tab without access to the opener.

#### Scenario: HTML in an answer
- **WHEN** an answer contains `<img src=x onerror=alert(1)>`
- **THEN** the text is shown literally and no script runs
