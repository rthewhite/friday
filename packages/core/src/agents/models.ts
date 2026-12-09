/**
 * An agent's own model (llm-providers): one check for every path that saves or runs a definition, so "the same
 * validation through any path" holds. An admin may use every stored model; a member only those for everyone.
 */
import type { LlmStore } from "../llm/store.js";

export type AgentModels = Pick<LlmStore, "model" | "allows">;

/** Why `def.model` can't be used by `user`, or undefined when it can (or the agent names no model). */
export function checkAgentModel(models: AgentModels | undefined, def: { model?: string }, user: { name: string; role: "admin" | "member" } | undefined): string | undefined {
  if (!def.model) return undefined;
  if (!models?.model(def.model)) return `model "${def.model}" does not exist`;
  if (!user || !models.allows(def.model, user.role)) return `model "${def.model}" is not available to ${user?.name ?? "the agent's creator"}`;
  return undefined;
}
