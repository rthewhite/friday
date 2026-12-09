/**
 * `ctx.llm` for in-process modules, and the streamed calls of chat and agents: wraps a provider-neutral
 * `ChatModel` with one FIFO concurrency bound across all callers, a per-attempt timeout, retries for
 * transient errors, the error mapping, schema validation (SDK helpers, shared with the test host), and
 * one content-free log line per call. Provider specifics stay in the adapters, which report failures as
 * `ProviderError`.
 */
import { checkRequest, LlmError, parseOutput, type LlmRequest, type LlmResult, type LlmUsage, type ModuleLlm } from "@friday/sdk";
import type { ProviderPool } from "./pool.js";
import type { Slot, Target } from "./resolver.js";
import { cancelled, Semaphore } from "./semaphore.js";
import { BUILTIN_PROVIDER } from "./store.js";
import { BlockedError, messageOf, ProviderError, type AssistantMessage, type ChatMessage, type ChatModel, type ChatRequest, type ModelEnd, type StreamChunk } from "./types.js";

export { Semaphore } from "./semaphore.js";

/**
 * A streamed call: the caller resolved its target once (a chat turn, an agent run). Without `target` the call goes to
 * `model` on the built-in provider.
 */
export interface StreamCallRequest extends Omit<ChatRequest, "model"> {
  target?: Target;
  model?: string;
  signal?: AbortSignal;
  /** Per-attempt limit; defaults to the service's. */
  timeoutMs?: number;
  maxRetryWaitMs?: number;
}

/** Where calls go: a provider pool and a resolver (llm-providers). */
export interface Routing {
  pool: Pick<ProviderPool, "get">;
  resolve: (slot: Slot) => Target;
}

/** One adapter on the built-in provider with fixed tier models: tests and hosts without stored providers. */
export interface SingleModel {
  model: ChatModel;
  /** Model names per tier. */
  models: { standard: string; fast: string };
  concurrency: number;
}

export type LlmServiceOptions = (Routing | SingleModel) & {
  /** Per-attempt limit when the request sets none. */
  timeoutMs: number;
  log?: Pick<Console, "log" | "warn">;
  /** Delays before the 2nd and 3rd attempt, each with ±20% jitter. Tests shorten them. */
  retryDelaysMs?: number[];
  /** Longest wait before retrying after a rate limit when the request sets none (FRIDAY_LLM_MAX_RETRY_WAIT_MS). */
  maxRetryWaitMs?: number;
  /** Waits between attempts; tests replace it to skip real delays. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

/** The single-model options as a pool of one and a resolver by tier. */
function routingOf(o: Routing | SingleModel): Routing {
  if ("pool" in o) return o;
  const entry = { model: o.model, slots: new Semaphore(Math.max(1, o.concurrency)) };
  const target = (model: string): Target => ({ provider: BUILTIN_PROVIDER, model, label: model });
  return { pool: { get: () => entry }, resolve: (slot) => target(slot.kind === "tier" && slot.tier === "fast" ? o.models.fast : o.models.standard) };
}

/** The characters of a message that count toward an estimate: its text, its calls' names and arguments, a result. */
function charsOf(m: ChatMessage): number {
  if (m.role === "user") return m.text.length;
  if (m.role === "tool") return JSON.stringify(m.result).length;
  return (m.text ?? "").length + (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + JSON.stringify(c.args).length, 0);
}

/**
 * Usage for a provider that reports none (llm-adapters): one token per four characters, rounded up, of what was sent
 * (system instruction, messages, tool declarations) and of what came back (answer and tool calls).
 */
export function estimateUsage(req: Pick<ChatRequest, "system" | "messages" | "tools">, answer: AssistantMessage): Required<LlmUsage> {
  const sent = (req.system?.length ?? 0) + req.messages.reduce((n, m) => n + charsOf(m), 0) + (req.tools?.length ? JSON.stringify(req.tools).length : 0);
  return { inputTokens: Math.ceil(sent / 4), outputTokens: Math.ceil(charsOf(answer) / 4), thoughtTokens: 0 };
}

/** A model test's per-attempt limit: long enough for a cold local model to load, short enough not to hold a slot long. */
export const TEST_TIMEOUT_MS = 30_000;

/** The result of testing a model (llm-providers). */
export type ModelTest =
  | { ok: true; model: string; durationMs: number; usage: Required<LlmUsage>; estimated: boolean }
  | { ok: false; kind: LlmError["kind"]; message: string };

/** A call's end as LlmService's callers get it: always with usage. */
export type CallEnd = ModelEnd & { usage: Required<LlmUsage> };

/** The end as callers get it: always with usage, estimated when the provider reported none. */
function withUsage(end: ModelEnd, req: Pick<ChatRequest, "system" | "messages" | "tools">): CallEnd {
  if (end.usage) return end as CallEnd;
  return { ...end, usage: estimateUsage(req, end.message), estimated: true };
}

/** How a target is named in log lines: the built-in provider's models as they are, others as `<provider>/<model>`. */
const shown = (t: Pick<Target, "provider" | "model">) => (t.provider === BUILTIN_PROVIDER ? t.model : `${t.provider}/${t.model}`);

/** A blocked answer still names the model that answered and its usage, for the log line. */
const answered = (e: LlmError): Pick<ModelEnd, "model" | "usage"> | undefined => (e instanceof BlockedError ? { model: e.model, usage: e.usage } : undefined);


/** Rejects as soon as `signal` aborts, even if `p` ignores it. */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const message = messageOf;

export interface Failure {
  error: LlmError;
  /** Worth another attempt. */
  retry: boolean;
  /** For the log: the HTTP status, or `network`. Absent for our own errors (timeouts, missing key). */
  reason?: string;
  /** The wait a rate limit asks for, in ms. */
  waitMs?: number;
  /** The exhausted quota a rate limit names; `daily` when it is a per-day quota. */
  quota?: string;
  daily?: boolean;
}

/**
 * Maps a failure to a typed error and whether it is worth another attempt. Adapters report provider
 * failures as `ProviderError`; our own errors (`LlmError`) pass through; anything else is taken for an
 * unreachable model.
 */
export function classify(e: unknown): Failure {
  if (e instanceof LlmError) return { error: e, retry: false };
  if (!(e instanceof ProviderError)) return { error: new LlmError("unavailable", `model unreachable: ${message(e)}`, { cause: e }), retry: true, reason: "network" };
  const { reason } = e;
  // Most reasons are HTTP statuses; an adapter's own ones (`stream`, `response`) are named as they are.
  const where = /^\d+$/.test(reason) ? `HTTP ${reason}` : reason;
  switch (e.kind) {
    case "rate_limited":
      return {
        error: new LlmError("unavailable", `model rate-limited (${where})`, { cause: e }),
        retry: true,
        reason,
        ...(e.waitMs !== undefined ? { waitMs: e.waitMs } : {}),
        ...(e.quota !== undefined ? { quota: e.quota } : {}),
        ...(e.daily ? { daily: true } : {}),
      };
    case "transient":
      return { error: new LlmError("unavailable", reason === "network" ? `model unreachable: ${e.message}` : `model unavailable (${where})`, { cause: e }), retry: true, reason };
    case "invalid_request":
      return { error: new LlmError("invalid_request", `model rejected the request (${where}): ${e.message}`, { cause: e }), retry: false, reason };
    default:
      return { error: new LlmError("unavailable", `model call failed (${where}): ${e.message}`, { cause: e }), retry: false, reason };
  }
}

/** One failed attempt as the log line shows it: `429 wait 37s`, `503`, `network wait 1.1s`. */
interface FailedAttempt {
  reason: string;
  waitMs?: number;
}

const seconds = (ms: number) => (ms >= 10_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 1000).toFixed(1)}s`);

export class LlmService {
  private readonly routing: Routing;
  private readonly log: Pick<Console, "log" | "warn">;
  private readonly delays: number[];
  private readonly maxRetryWaitMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(private readonly opts: LlmServiceOptions) {
    this.routing = routingOf(opts);
    this.log = opts.log ?? console;
    this.delays = opts.retryDelaysMs ?? [1000, 4000];
    this.maxRetryWaitMs = opts.maxRetryWaitMs ?? 60_000;
    this.sleep = opts.sleep ?? sleep;
  }

  /** The `ctx.llm` facade for one module; its calls are logged under `owner`. */
  forOwner(owner: string): ModuleLlm {
    return { generate: <T>(req: LlmRequest) => this.generate<T>(owner, req) };
  }

  /** Where a module's call for a tier goes now: its own model, the tier's assignment, or the environment's. */
  resolve(slot: Slot): Target {
    return this.routing.resolve(slot);
  }

  async generate<T = unknown>(owner: string, req: LlmRequest): Promise<LlmResult<T>> {
    return (await this.oneShot<T>(owner, req, () => this.routing.resolve({ kind: "tier", module: owner, tier: req.model === "fast" ? "fast" : "standard" }))).result;
  }

  /**
   * Tests a model with one short call outside any module (llm-providers): a slot of its provider like any call,
   * logged under `models:test`. Never rejects: a failure is the result.
   */
  async test(target: Target, signal?: AbortSignal): Promise<ModelTest> {
    const started = Date.now();
    try {
      // Short and without retries, so a hung server holds the provider's slot for at most TEST_TIMEOUT_MS; the caller's
      // signal (the admin left the page) ends it sooner.
      const req: LlmRequest = { prompt: "Reply with the single word OK.", maxOutputTokens: 16, timeoutMs: TEST_TIMEOUT_MS, ...(signal ? { signal } : {}) };
      const { end } = await this.oneShot("models:test", req, () => target, { retry: false });
      return { ok: true, model: end.model, durationMs: Date.now() - started, usage: end.usage, estimated: end.estimated === true };
    } catch (e) {
      const error = e instanceof LlmError ? e : new LlmError("unavailable", message(e));
      return { ok: false, kind: error.kind, message: error.message };
    }
  }

  /** One `ctx.llm`-style call on the target `resolve` gives: slot, retries, validation and the log line. */
  private async oneShot<T>(owner: string, req: LlmRequest, resolve: () => Target, opts: { retry?: boolean } = {}): Promise<{ result: LlmResult<T>; end: CallEnd }> {
    const started = Date.now();
    let target: Target = { provider: BUILTIN_PROVIDER, model: "(unresolved)", label: "(unresolved)" };
    let attempts = 0;
    const failed: FailedAttempt[] = [];
    let res: CallEnd | undefined;
    try {
      checkRequest(req);
      target = resolve();
      const { model, slots } = this.routing.pool.get(target.provider);
      const release = await slots.acquire(req.signal);
      try {
        for (;;) {
          attempts++;
          try {
            res = await this.attempt(model, target.model, req);
            break;
          } catch (e) {
            // Without retries every failure is the last attempt's: recorded, then thrown.
            await this.retryOrThrow(e, opts.retry === false ? Number.POSITIVE_INFINITY : attempts, failed, req);
          }
        }
      } finally {
        release();
      }
      const text = res.message.text ?? "";
      const usage: LlmUsage = res.usage;
      const out: LlmResult<T> = { text, model: target.model, usage };
      // The SDK helper speaks the pre-adapter finish reasons; only a cut-off answer matters to it.
      if (req.schema) out.json = parseOutput<T>(req.schema, text, res.finish === "length" ? "MAX_TOKENS" : undefined);
      this.record(owner, target, res, started, attempts, failed, "ok");
      return { result: out, end: res };
    } catch (e) {
      const error = e instanceof LlmError ? e : new LlmError("unavailable", message(e), { cause: e });
      this.record(owner, target, res ?? answered(error), started, attempts, failed, error);
      throw error;
    }
  }

  /**
   * One streamed model call for `owner` (the chat engine uses `chat`), under the same concurrency slot,
   * per-attempt timeout, error kinds and log line as `generate`. The slot is held until the stream ends.
   * Failures before the first chunk are retried like `generate`; once a chunk reached `onChunk` a
   * failure rejects at once, so a retry can never repeat output.
   */
  async streamCall(owner: string, req: StreamCallRequest, onChunk: (chunk: StreamChunk) => void): Promise<CallEnd> {
    const started = Date.now();
    const target = req.target ?? { provider: BUILTIN_PROVIDER, model: req.model ?? "?", label: req.model ?? "?" };
    let attempts = 0;
    const failed: FailedAttempt[] = [];
    let end: CallEnd | undefined;
    try {
      const { model, slots } = this.routing.pool.get(target.provider);
      const release = await slots.acquire(req.signal);
      try {
        for (;;) {
          attempts++;
          let emitted = false;
          try {
            end = await this.streamAttempt(model, target.model, req, (c) => {
              emitted = true;
              onChunk(c);
            });
            break;
          } catch (e) {
            if (emitted) {
              const f = classify(e);
              if (f.reason) failed.push({ reason: f.reason });
              throw f.error;
            }
            await this.retryOrThrow(e, attempts, failed, req);
          }
        }
      } finally {
        release();
      }
      this.record(owner, target, end, started, attempts, failed, "ok");
      return end;
    } catch (e) {
      const error = e instanceof LlmError ? e : new LlmError("unavailable", message(e), { cause: e });
      this.record(owner, target, end ?? answered(error), started, attempts, failed, error);
      throw error;
    }
  }

  /** Sleeps before the next attempt when the failure is worth one, and throws the typed error otherwise. */
  private async retryOrThrow(e: unknown, attempts: number, failed: FailedAttempt[], req: { signal?: AbortSignal; maxRetryWaitMs?: number }): Promise<void> {
    const f = classify(e);
    if (f.reason) failed.push({ reason: f.reason });
    if (!f.retry) throw f.error;
    if (f.daily) throw new LlmError("unavailable", `rate limited: daily quota ${f.quota} exhausted`, { cause: e });
    const bound = req.maxRetryWaitMs ?? this.maxRetryWaitMs;
    if (f.waitMs !== undefined && f.waitMs > bound) {
      throw new LlmError("unavailable", `rate limited: provider asks to wait ${seconds(f.waitMs)} (limit ${seconds(bound)})`, { cause: e });
    }
    if (attempts > this.delays.length) throw f.error;
    // A stated wait is never shortened: retrying early would only burn the attempt.
    const wait = f.waitMs !== undefined ? f.waitMs * (1 + Math.random() * 0.1) : this.delays[attempts - 1] * (0.8 + Math.random() * 0.4);
    if (f.reason) failed[failed.length - 1].waitMs = wait;
    // The concurrency slot is kept while waiting, so queued calls don't hit the same limit at once.
    await this.sleep(wait, req.signal);
  }

  /** One streamed provider call bounded by the caller's signal and the per-attempt timeout. */
  private async streamAttempt(adapter: ChatModel, model: string, req: StreamCallRequest, onChunk: (chunk: StreamChunk) => void): Promise<CallEnd> {
    const ms = req.timeoutMs ?? this.opts.timeoutMs;
    const timeout = AbortSignal.timeout(ms);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    const { signal: _signal, timeoutMs: _timeoutMs, maxRetryWaitMs: _maxRetryWaitMs, target: _target, model: _model, ...rest } = req;
    const it = adapter.stream({ ...rest, model }, { signal });
    try {
      for (;;) {
        const r = await raceAbort(it.next(), signal);
        if (r.done) return withUsage(r.value, rest);
        onChunk(r.value);
      }
    } catch (e) {
      void it.return?.(undefined as never)?.catch(() => {});
      if (req.signal?.aborted) throw cancelled();
      if (timeout.aborted) throw new LlmError("unavailable", `timed out after ${ms} ms`);
      throw e;
    }
  }

  /** One provider call bounded by the caller's signal and the per-attempt timeout. */
  private async attempt(adapter: ChatModel, model: string, req: LlmRequest): Promise<CallEnd> {
    const ms = req.timeoutMs ?? this.opts.timeoutMs;
    const timeout = AbortSignal.timeout(ms);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    const { system, prompt, messages, schema, temperature, maxOutputTokens } = req;
    const chat: ChatRequest = {
      model,
      messages: messages ? messages.map((m): ChatMessage => (m.role === "model" ? { role: "assistant", text: m.text } : { role: "user", text: m.text })) : [{ role: "user", text: prompt ?? "" }],
    };
    if (system !== undefined) chat.system = system;
    if (schema !== undefined) chat.schema = schema;
    if (temperature !== undefined) chat.temperature = temperature;
    if (maxOutputTokens !== undefined) chat.maxOutputTokens = maxOutputTokens;
    try {
      return withUsage(await raceAbort(adapter.generate(chat, { signal }), signal), chat);
    } catch (e) {
      if (req.signal?.aborted) throw cancelled();
      if (timeout.aborted) throw new LlmError("unavailable", `timed out after ${ms} ms`);
      throw e;
    }
  }

  /** One line per settled call. Never includes prompts, messages or output. */
  private record(owner: string, target: Pick<Target, "provider" | "model">, res: Pick<ModelEnd, "model" | "usage" | "estimated"> | undefined, started: number, attempts: number, failed: FailedAttempt[], outcome: "ok" | LlmError): void {
    const u = res?.usage;
    const model = shown(target);
    const version = res && res.model !== target.model ? ` (${res.model})` : "";
    // Estimated counts (a provider that reports no usage) read `in=~1000 out=~100`.
    const n = res?.estimated ? "~" : "";
    const tokens = u ? ` in=${n}${u.inputTokens} out=${n}${u.outputTokens}${u.thoughtTokens ? ` think=${u.thoughtTokens}` : ""}` : "";
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const why = failed.map((f) => (f.waitMs === undefined ? f.reason : `${f.reason} wait ${seconds(f.waitMs)}`)).join(", ");
    const tries = `(${attempts} attempt${attempts === 1 ? "" : "s"}${why ? `: ${why}` : ""})`;
    if (outcome === "ok") return this.log.log(`llm: [${owner}] ${model}${version} ok${tokens} ${secs}s ${tries}`);
    // Error messages are ours or the provider's status text; invalid_output's `raw` is never logged.
    const detail = outcome.kind === "cancelled" ? "" : `: ${outcome.message.slice(0, 200)}`;
    this.log.warn(`llm: [${owner}] ${model}${version} ${outcome.kind}${detail}${tokens} ${secs}s ${tries}`);
  }
}
