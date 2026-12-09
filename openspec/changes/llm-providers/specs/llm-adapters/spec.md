# Spec Delta

## MODIFIED Requirements

### Requirement: Streamed calls yield text, thoughts and complete tool calls

A streamed call SHALL yield, in the order the provider sends them, pieces of answer text, pieces of thought summary (only when the request asks for thoughts), and tool calls. A tool call SHALL be yielded only once its name and all of its arguments have arrived. The call SHALL end with a finish reason and the token usage. The finish reason SHALL be one of:
- `stop`: the model finished, with or without tool calls;
- `length`: the output limit cut the answer off;
- `malformed_call`: the model produced a tool call that could not be read;
- `other`: anything else, carrying the provider's own reason.

A response that the provider blocked SHALL reject with `blocked` instead of ending. When the provider reports no usage, for a streamed or a one-shot call, core SHALL estimate it at one token per four characters of the text sent (system instruction, messages and tool declarations) and of the text received (answer and tool calls), rounded up, and SHALL mark the usage as estimated. Wherever usage counts toward a limit or is shown, estimated usage SHALL count like reported usage.

#### Scenario: Arguments arrive in pieces
- **WHEN** the provider streams the arguments of one tool call over five chunks
- **THEN** the call is yielded once, with all of its arguments

#### Scenario: Cut off at the output limit
- **WHEN** the model reaches the output limit without calling a tool
- **THEN** the call ends with `length`, and a chat turn reports that the answer was cut off at the output limit, as before

#### Scenario: No usage reported
- **WHEN** an OpenAI-compatible server ends a stream without usage, after a request of 4000 characters and an answer of 400 characters
- **THEN** the call ends with 1000 input and 100 output tokens, marked as estimated
