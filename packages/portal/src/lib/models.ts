/** Settings > Models (llm-providers): the shapes of `/api/llm` and the drafts the page edits. */

export const ROLES = ["standard", "fast", "chat", "agent"] as const;
export type Role = (typeof ROLES)[number];
export const TIERS = ["standard", "fast"] as const;
export type Tier = (typeof TIERS)[number];

export const ROLE_LABELS: Record<Role, { label: string; hint: string }> = {
  standard: { label: "Modules, standard tier", hint: "ctx.llm calls such as the brain's nightly passes" },
  fast: { label: "Modules, fast tier", hint: "ctx.llm calls that ask for the fast tier" },
  chat: { label: "Chat", hint: "every turn on the Chat page" },
  agent: { label: "Agents", hint: "agents that don't name a model of their own" },
};

export interface Provider {
  id: string;
  label: string;
  kind: "openai" | "gemini";
  baseUrl?: string;
  concurrency: number;
  hasKey: boolean;
  builtin: boolean;
  updatedAt?: string;
}

export interface Model {
  id: string;
  provider: string;
  name: string;
  label: string;
  everyone: boolean;
  updatedAt?: string;
}

export interface TargetView {
  provider: string;
  model: string;
  label: string;
}

export interface AssignmentsView {
  roles: Record<Role, { model?: string; default: TargetView }>;
  modules: Array<{ module: string; tier: Tier; model: string }>;
  moduleIds: string[];
}

export type ModelTest = { ok: true; model: string; durationMs: number; usage: { inputTokens: number; outputTokens: number }; estimated: boolean } | { ok: false; kind: string; message: string };

// ---- providers ------------------------------------------------------------------------------------------

export interface ProviderDraft {
  id: string;
  label: string;
  baseUrl: string;
  concurrency: number;
  /** A newly typed key; empty keeps the stored one. */
  apiKey: string;
  /** Remove the stored key on save. */
  removeKey: boolean;
}

export const blankProvider = (): ProviderDraft => ({ id: "", label: "", baseUrl: "", concurrency: 1, apiKey: "", removeKey: false });
export const providerDraft = (p: Provider): ProviderDraft => ({ id: p.id, label: p.label, baseUrl: p.baseUrl ?? "", concurrency: p.concurrency, apiKey: "", removeKey: false });

/** The body to save: a key only when one was typed (or "" to remove it), so a stored key is never sent back. */
export function providerBody(d: ProviderDraft): Record<string, unknown> {
  const out: Record<string, unknown> = { id: d.id.trim(), label: d.label.trim(), kind: "openai", baseUrl: d.baseUrl.trim(), concurrency: d.concurrency };
  if (d.apiKey.trim()) out.apiKey = d.apiKey.trim();
  else if (d.removeKey) out.apiKey = "";
  return out;
}

export const canSaveProvider = (d: ProviderDraft) => !!d.id.trim() && !!d.label.trim() && /^https?:\/\/\S+$/.test(d.baseUrl.trim()) && d.concurrency >= 1 && d.concurrency <= 16;

// ---- models ---------------------------------------------------------------------------------------------

export type ModelDraft = Omit<Model, "updatedAt">;

export const blankModel = (provider = "gemini"): ModelDraft => ({ id: "", provider, name: "", label: "", everyone: false });
export const modelDraft = (m: Model): ModelDraft => ({ id: m.id, provider: m.provider, name: m.name, label: m.label, everyone: m.everyone });
export const modelBody = (d: ModelDraft) => ({ id: d.id.trim(), provider: d.provider, name: d.name.trim(), label: d.label.trim(), everyone: d.everyone });
export const canSaveModel = (d: ModelDraft) => !!d.id.trim() && !!d.provider && !!d.name.trim() && !!d.label.trim();

/** A test's result in one line: `OK in 1.2 s, 9 in / 1 out` (with `~` when estimated), or the error. */
export function testSummary(t: ModelTest): string {
  if (!t.ok) return `${t.kind}: ${t.message}`;
  const n = t.estimated ? "~" : "";
  return `OK in ${(t.durationMs / 1000).toFixed(1)} s, ${n}${t.usage.inputTokens} in / ${n}${t.usage.outputTokens} out`;
}

// ---- assignments ----------------------------------------------------------------------------------------

export interface AssignmentsDraft {
  /** A model id per role; "" means Default. */
  roles: Record<Role, string>;
  modules: Array<{ module: string; tier: Tier; model: string }>;
}

export function assignmentsDraft(a: AssignmentsView): AssignmentsDraft {
  return {
    roles: Object.fromEntries(ROLES.map((r) => [r, a.roles[r]?.model ?? ""])) as Record<Role, string>,
    modules: a.modules.map((m) => ({ ...m })),
  };
}

/** The body for PUT /api/llm/assignments: Default roles left out, incomplete override rows dropped. */
export function assignmentsBody(d: AssignmentsDraft) {
  const roles: Partial<Record<Role, string>> = {};
  for (const r of ROLES) if (d.roles[r]) roles[r] = d.roles[r];
  return { roles, modules: d.modules.filter((m) => m.module && m.model).map((m) => ({ module: m.module, tier: m.tier, model: m.model })) };
}

/** `Default (gemini-flash-latest)`, naming the provider when it isn't the built-in one. */
export const defaultLabel = (t: TargetView) => `Default (${t.provider === "gemini" ? t.model : `${t.provider}/${t.model}`})`;
