/**
 * One adapter and one concurrency bound per provider (llm-providers). The built-in Gemini provider keeps its adapter
 * and FRIDAY_LLM_CONCURRENCY for the life of the process; a stored provider's entry is rebuilt when it is saved (its
 * `updatedAt` changes). A call already holding a slot of an old entry releases it there, so a changed concurrency
 * applies to new calls only.
 */
import { LlmError } from "@friday/sdk";
import { OpenAICompatibleAdapter } from "./openai.js";
import { Semaphore } from "./semaphore.js";
import { BUILTIN_PROVIDER, type LlmStore, type StoredProvider } from "./store.js";
import type { ChatModel } from "./types.js";

export interface PoolEntry {
  model: ChatModel;
  slots: Semaphore;
}

export interface ProviderPoolOptions {
  store: Pick<LlmStore, "provider" | "apiKey">;
  /** The built-in provider's adapter and limit. */
  gemini: { model: ChatModel; concurrency: number };
  /** Builds a stored provider's adapter; tests replace it. */
  adapterFor?: (provider: StoredProvider, apiKey: () => string | undefined) => ChatModel;
}

export class ProviderPool {
  private readonly builtin: PoolEntry;
  private readonly entries = new Map<string, { stamp: string; entry: PoolEntry }>();

  constructor(private readonly opts: ProviderPoolOptions) {
    this.builtin = { model: opts.gemini.model, slots: new Semaphore(Math.max(1, opts.gemini.concurrency)) };
  }

  /** The adapter and slots for a provider; an unknown provider is `unavailable`. */
  get(id: string): PoolEntry {
    if (id === BUILTIN_PROVIDER) return this.builtin;
    const p = this.opts.store.provider(id);
    if (!p) {
      this.entries.delete(id);
      throw new LlmError("unavailable", `provider "${id}" no longer exists`);
    }
    const stamp = p.updatedAt ?? "";
    const known = this.entries.get(id);
    if (known?.stamp === stamp) return known.entry;
    const apiKey = () => this.opts.store.apiKey(id);
    const model = this.opts.adapterFor?.(p, apiKey) ?? new OpenAICompatibleAdapter({ baseUrl: p.baseUrl!, apiKey });
    const entry = { model, slots: new Semaphore(Math.max(1, p.concurrency)) };
    this.entries.set(id, { stamp, entry });
    return entry;
  }
}
