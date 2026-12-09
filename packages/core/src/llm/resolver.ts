/**
 * Which model a call runs on (llm-providers): a module's own model for a tier, the role's assignment, or the
 * environment's model on the built-in Gemini provider. Resolved per call (`ctx.llm`) or once per chat turn or agent
 * run, so a changed assignment applies to the next one without a restart.
 */
import { LlmError } from "@friday/sdk";
import { chatSettings, llmSettings } from "../config.js";
import { BUILTIN_PROVIDER, type LlmStore, type Role, type StoredModel, type Tier } from "./store.js";

/** Where a call goes: a provider id and the provider's model name. */
export interface Target {
  provider: string;
  model: string;
  /** The stored model's id; absent for an environment default. */
  modelId?: string;
  /** For people: the stored model's label, or the environment model's name. */
  label: string;
}

export type Slot = { kind: "tier"; module: string; tier: Tier } | { kind: "chat" } | { kind: "agent"; agentModel?: string };

/** The environment's models, as set: `fast` and `chat` only when their variables are. */
export interface EnvModels {
  /** FRIDAY_TEXT_MODEL (default gemini-flash-latest). */
  text: string;
  /** FRIDAY_TEXT_MODEL_FAST, when set. */
  fast?: string;
  /** FRIDAY_CHAT_MODEL, when set. */
  chat?: string;
}

/** The environment's models, with config.ts's defaults; `fast` and `chat` only when their own variables are set. */
export function envModels(env: Record<string, string | undefined>): EnvModels {
  const settings = llmSettings(env);
  const out: EnvModels = { text: settings.textModel };
  if (env.FRIDAY_TEXT_MODEL_FAST) out.fast = settings.textModelFast;
  if (env.FRIDAY_CHAT_MODEL) out.chat = chatSettings(env).chatModel;
  return out;
}

const builtin = (model: string): Target => ({ provider: BUILTIN_PROVIDER, model, label: model });

/** A stored model as a call target. */
export const targetOf = (m: StoredModel): Target => ({ provider: m.provider, model: m.name, modelId: m.id, label: m.label });

export class ModelResolver {
  constructor(
    private readonly store: Pick<LlmStore, "model" | "assignments">,
    private readonly env: EnvModels,
  ) {}

  resolve(slot: Slot): Target {
    const a = this.store.assignments();
    if (slot.kind === "chat") return this.stored(a.roles.chat) ?? builtin(this.env.chat ?? this.env.text);
    if (slot.kind === "agent") {
      if (slot.agentModel) return this.stored(slot.agentModel)!;
      return this.stored(a.roles.agent) ?? builtin(this.env.text);
    }
    const own = (tier: Tier) => a.modules.find((m) => m.module === slot.module && m.tier === tier)?.model;
    const standard = () => this.stored(own("standard")) ?? this.stored(a.roles.standard) ?? builtin(this.env.text);
    if (slot.tier === "standard") return standard();
    return this.stored(own("fast")) ?? this.stored(a.roles.fast) ?? (this.env.fast ? builtin(this.env.fast) : standard());
  }

  /**
   * What each role runs on while it has no assignment of its own, for the Models page: the environment's model, except
   * that `fast` without FRIDAY_TEXT_MODEL_FAST follows whatever `standard` runs on, assigned or not.
   */
  defaults(): Record<Role, Target> {
    const roles = this.store.assignments().roles;
    return {
      standard: builtin(this.env.text),
      fast: this.env.fast ? builtin(this.env.fast) : (this.stored(roles.standard) ?? builtin(this.env.text)),
      chat: builtin(this.env.chat ?? this.env.text),
      agent: builtin(this.env.text),
    };
  }

  /** A stored model's target; a named model that no longer exists is an error, never a silent fallback. */
  private stored(id: string | undefined): Target | undefined {
    if (!id) return undefined;
    const m = this.store.model(id);
    if (!m) throw new LlmError("unavailable", `model "${id}" no longer exists`);
    return targetOf(m);
  }
}
