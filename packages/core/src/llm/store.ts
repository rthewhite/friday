/**
 * Text-model providers, models and assignments in friday.db (llm-providers). Admins manage them at runtime; the
 * resolver and the provider pool read them on every call through an in-memory cache that every write drops (core is
 * one process). Gemini is the built-in provider: it has no row, uses core's GEMINI_API_KEY and FRIDAY_LLM_CONCURRENCY,
 * and can't be changed. A provider's API key is AES-256-GCM sealed with the master key (AAD `llm:<id>` / `apiKey`) and
 * leaves the store only through `apiKey(id)`, which the adapter calls per request.
 */
import type { DatabaseSync } from "node:sqlite";
import { LlmError } from "@friday/sdk";
import { decrypt, encrypt } from "../secrets/crypto.js";

export const BUILTIN_PROVIDER = "gemini";
export const ROLES = ["standard", "fast", "chat", "agent"] as const;
export type Role = (typeof ROLES)[number];
export const TIERS = ["standard", "fast"] as const;
export type Tier = (typeof TIERS)[number];

/** A provider as listed. The key itself is never listed. */
export interface StoredProvider {
  id: string;
  label: string;
  kind: "openai" | "gemini";
  /** Absent for the built-in provider. */
  baseUrl?: string;
  concurrency: number;
  hasKey: boolean;
  builtin: boolean;
  /** Changes on every save; the provider pool rebuilds its adapter when it does. Absent for the built-in provider. */
  updatedAt?: string;
  createdAt?: string;
}

export interface StoredModel {
  id: string;
  provider: string;
  name: string;
  label: string;
  everyone: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModuleAssignment {
  module: string;
  tier: Tier;
  model: string;
}

export interface Assignments {
  roles: Partial<Record<Role, string>>;
  modules: ModuleAssignment[];
}

/** Invalid input; maps to 400. */
export class LlmInputError extends Error {}
/** Unknown id; maps to 404. */
export class LlmNotFound extends Error {}
/** Create with an id that is taken; maps to 409. */
export class LlmExists extends Error {}
/** Removal of something still used; maps to 409. */
export class LlmInUse extends Error {}
/** A key value without a master key; maps to 503. */
export class LlmStoreDisabled extends Error {
  constructor() {
    super("API keys need FRIDAY_MASTER_KEY (32 bytes, base64); providers without a key still work");
  }
}

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,31}$/;
/** A model id; agents' definitions check the same rule. */
export const MODEL_ID = /^[a-z][a-z0-9-]{0,39}$/;
const MODULE_ID = /^[a-z][a-z0-9_-]{0,63}$/;

interface ProviderRow {
  id: string;
  label: string;
  kind: string;
  base_url: string;
  api_key: Uint8Array | null;
  api_key_iv: Uint8Array | null;
  api_key_tag: Uint8Array | null;
  concurrency: number;
  created_at: string;
  updated_at: string;
}

interface ModelRow {
  id: string;
  provider: string;
  name: string;
  label: string;
  everyone: number;
  created_at: string;
  updated_at: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function body(v: unknown): Record<string, unknown> {
  if (!isObject(v)) throw new LlmInputError("body must be a JSON object");
  return v;
}

function label(v: unknown, max = 60): string {
  if (typeof v !== "string" || !v.trim() || v.trim().length > max) throw new LlmInputError(`label must be 1 to ${max} characters`);
  return v.trim();
}

/** The id from a create body, or the path's id on an update (the body may repeat it but not change it). */
function idOf(b: Record<string, unknown>, pattern: RegExp, what: string, max: number, id?: string): string {
  if (id !== undefined) {
    if (b.id !== undefined && b.id !== id) throw new LlmInputError(`${what} id cannot be changed; remove it and add a new one`);
    return id;
  }
  if (typeof b.id !== "string" || !pattern.test(b.id)) throw new LlmInputError(`${what} id must be kebab-case (lowercase letters, digits and -, starting with a letter), at most ${max} characters`);
  return b.id;
}

export interface ProviderInput {
  id: string;
  label: string;
  kind: "openai";
  baseUrl: string;
  concurrency: number;
  /** undefined: keep the stored key; null: remove it; a string: set it. */
  apiKey?: string | null;
}

/** Validates a provider create (`id` undefined) or an update of provider `id`. */
export function parseProvider(input: unknown, id?: string): ProviderInput {
  const b = body(input);
  const pid = idOf(b, PROVIDER_ID, "provider", 32, id);
  if (pid === BUILTIN_PROVIDER) throw new LlmInputError(`"${BUILTIN_PROVIDER}" is the built-in provider`);
  if (b.kind !== undefined && b.kind !== "openai") throw new LlmInputError('kind must be "openai" (an OpenAI-compatible server)');
  if (typeof b.baseUrl !== "string" || !b.baseUrl.trim()) throw new LlmInputError("a baseUrl is required");
  let url: URL;
  try {
    url = new URL(b.baseUrl.trim());
  } catch {
    throw new LlmInputError("baseUrl is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new LlmInputError("baseUrl must be http or https");
  let concurrency = 1;
  if (b.concurrency !== undefined) {
    if (!Number.isInteger(b.concurrency) || (b.concurrency as number) < 1 || (b.concurrency as number) > 16) throw new LlmInputError("concurrency must be a whole number from 1 to 16");
    concurrency = b.concurrency as number;
  }
  const out: ProviderInput = { id: pid, label: label(b.label), kind: "openai", baseUrl: b.baseUrl.trim(), concurrency };
  if (b.apiKey === null || b.apiKey === "") out.apiKey = null;
  else if (b.apiKey !== undefined) {
    if (typeof b.apiKey !== "string") throw new LlmInputError("apiKey must be a string");
    out.apiKey = b.apiKey.trim() || null;
  }
  return out;
}

export interface ModelInput {
  id: string;
  provider: string;
  name: string;
  label: string;
  everyone: boolean;
}

/** Validates a model create (`id` undefined) or an update of model `id`; the provider is checked by the store. */
export function parseModel(input: unknown, id?: string): ModelInput {
  const b = body(input);
  const mid = idOf(b, MODEL_ID, "model", 40, id);
  if (typeof b.provider !== "string" || !b.provider) throw new LlmInputError("a provider is required");
  if (typeof b.name !== "string" || !b.name.trim() || b.name.trim().length > 200) throw new LlmInputError("name must be the provider's model name, 1 to 200 characters");
  if (b.everyone !== undefined && typeof b.everyone !== "boolean") throw new LlmInputError("everyone must be true or false");
  return { id: mid, provider: b.provider, name: b.name.trim(), label: label(b.label), everyone: b.everyone === true };
}

/** Validates assignments (`{ roles: { <role>: model | null }, modules: [{ module, tier, model }] }`); models are checked by the store. */
export function parseAssignments(input: unknown): Assignments {
  const b = body(input);
  const roles: Partial<Record<Role, string>> = {};
  if (b.roles !== undefined && b.roles !== null) {
    if (!isObject(b.roles)) throw new LlmInputError("roles must be an object of role to model");
    for (const [role, model] of Object.entries(b.roles)) {
      if (!ROLES.includes(role as Role)) throw new LlmInputError(`unknown role "${role}"; roles are ${ROLES.join(", ")}`);
      if (model === null || model === undefined || model === "") continue;
      if (typeof model !== "string") throw new LlmInputError(`the model for role ${role} must be a model id`);
      roles[role as Role] = model;
    }
  }
  const modules: ModuleAssignment[] = [];
  if (b.modules !== undefined && b.modules !== null) {
    if (!Array.isArray(b.modules)) throw new LlmInputError("modules must be a list of { module, tier, model }");
    const seen = new Set<string>();
    for (const e of b.modules) {
      if (!isObject(e) || typeof e.module !== "string" || !MODULE_ID.test(e.module)) throw new LlmInputError("each module override needs a module id");
      if (!TIERS.includes(e.tier as Tier)) throw new LlmInputError(`the tier of module ${e.module} must be ${TIERS.join(" or ")}`);
      if (typeof e.model !== "string" || !e.model) throw new LlmInputError(`the override for ${e.module} (${e.tier}) needs a model`);
      const key = `${e.module}:${e.tier}`;
      if (seen.has(key)) throw new LlmInputError(`module ${e.module} has two ${e.tier} overrides`);
      seen.add(key);
      modules.push({ module: e.module, tier: e.tier as Tier, model: e.model });
    }
  }
  return { roles, modules };
}

export interface LlmStoreOptions {
  /** The built-in Gemini provider's limit (FRIDAY_LLM_CONCURRENCY). */
  geminiConcurrency: number;
  /** Whether GEMINI_API_KEY resolves now, for the built-in provider's `hasKey`; true when not given. */
  geminiHasKey?: () => boolean;
  now?: () => Date;
}

export class LlmStore {
  private cache?: { providers: StoredProvider[]; models: StoredModel[]; assignments: Assignments };
  private readonly now: () => Date;

  constructor(
    private readonly db: DatabaseSync,
    private readonly masterKey: Buffer | undefined,
    private readonly opts: LlmStoreOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  // --- Providers -----------------------------------------------------------------------------------------

  /** The built-in provider first, then the stored ones by id. */
  providers(): StoredProvider[] {
    return this.read().providers;
  }

  provider(id: string): StoredProvider | undefined {
    return this.providers().find((p) => p.id === id);
  }

  createProvider(input: unknown): StoredProvider {
    const p = parseProvider(input);
    if (this.provider(p.id)) throw new LlmExists(`provider "${p.id}" already exists`);
    const key = p.apiKey ? this.seal(p.id, p.apiKey) : null;
    const at = this.now().toISOString();
    this.db
      .prepare("INSERT INTO llm_providers (id, label, kind, base_url, api_key, api_key_iv, api_key_tag, concurrency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(p.id, p.label, p.kind, p.baseUrl, key?.ciphertext ?? null, key?.iv ?? null, key?.tag ?? null, p.concurrency, at, at);
    return this.written(() => this.provider(p.id)!);
  }

  updateProvider(id: string, input: unknown): StoredProvider {
    if (id === BUILTIN_PROVIDER) throw new LlmInputError("the built-in Gemini provider can't be changed; its key is GEMINI_API_KEY and its limit FRIDAY_LLM_CONCURRENCY");
    if (!this.provider(id)) throw new LlmNotFound(`unknown provider "${id}"`);
    const p = parseProvider(input, id);
    // A stored key never follows the base URL to another host unseen: moving it needs the key typed again, or removed.
    const before = this.provider(id)!;
    if (before.hasKey && p.apiKey === undefined && hostOf(before.baseUrl!) !== hostOf(p.baseUrl)) {
      throw new LlmInputError("the base URL moves to another host, so the stored API key is not sent there: enter the key again, or remove it");
    }
    // A typed key is sealed before anything changes, so a missing master key leaves the provider as it was.
    const key = typeof p.apiKey === "string" ? this.seal(id, p.apiKey) : undefined;
    const at = this.now().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE llm_providers SET label = ?, kind = ?, base_url = ?, concurrency = ?, updated_at = ? WHERE id = ?").run(p.label, p.kind, p.baseUrl, p.concurrency, at, id);
      if (key) this.db.prepare("UPDATE llm_providers SET api_key = ?, api_key_iv = ?, api_key_tag = ? WHERE id = ?").run(key.ciphertext, key.iv, key.tag, id);
      else if (p.apiKey === null) this.db.prepare("UPDATE llm_providers SET api_key = NULL, api_key_iv = NULL, api_key_tag = NULL WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.written(() => this.provider(id)!);
  }

  removeProvider(id: string): void {
    if (id === BUILTIN_PROVIDER) throw new LlmInputError("the built-in Gemini provider can't be removed");
    if (!this.provider(id)) throw new LlmNotFound(`unknown provider "${id}"`);
    const models = this.models().filter((m) => m.provider === id).map((m) => m.id);
    if (models.length) throw new LlmInUse(`provider "${id}" still has models: ${models.join(", ")}; remove them first`);
    this.db.prepare("DELETE FROM llm_providers WHERE id = ?").run(id);
    this.written(() => undefined);
  }

  /** The provider's API key in plaintext, for the adapter's next request; undefined without one. */
  apiKey(id: string): string | undefined {
    const row = this.db.prepare("SELECT api_key, api_key_iv, api_key_tag FROM llm_providers WHERE id = ?").get(id) as Pick<ProviderRow, "api_key" | "api_key_iv" | "api_key_tag"> | undefined;
    if (!row?.api_key || !row.api_key_iv || !row.api_key_tag || !this.masterKey) return undefined;
    try {
      return decrypt(this.masterKey, `llm:${id}`, "apiKey", { ciphertext: Buffer.from(row.api_key), iv: Buffer.from(row.api_key_iv), tag: Buffer.from(row.api_key_tag) });
    } catch {
      // Another master key sealed it: say so, instead of a server that looks unreachable (and is retried).
      throw new LlmError("unavailable", `the stored API key of provider "${id}" can't be decrypted (was FRIDAY_MASTER_KEY changed?); enter it again on System > Models`);
    }
  }

  // --- Models --------------------------------------------------------------------------------------------

  models(): StoredModel[] {
    return this.read().models;
  }

  model(id: string): StoredModel | undefined {
    return this.models().find((m) => m.id === id);
  }

  createModel(input: unknown): StoredModel {
    const m = parseModel(input);
    if (this.model(m.id)) throw new LlmExists(`model "${m.id}" already exists`);
    this.requireProvider(m.provider);
    const at = this.now().toISOString();
    this.db.prepare("INSERT INTO llm_models (id, provider, name, label, everyone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(m.id, m.provider, m.name, m.label, m.everyone ? 1 : 0, at, at);
    return this.written(() => this.model(m.id)!);
  }

  updateModel(id: string, input: unknown): StoredModel {
    if (!this.model(id)) throw new LlmNotFound(`unknown model "${id}"`);
    const m = parseModel(input, id);
    this.requireProvider(m.provider);
    this.db.prepare("UPDATE llm_models SET provider = ?, name = ?, label = ?, everyone = ?, updated_at = ? WHERE id = ?").run(m.provider, m.name, m.label, m.everyone ? 1 : 0, this.now().toISOString(), id);
    return this.written(() => this.model(id)!);
  }

  removeModel(id: string): void {
    if (!this.model(id)) throw new LlmNotFound(`unknown model "${id}"`);
    const uses = this.usesOf(id);
    if (uses.length) throw new LlmInUse(`model "${id}" is in use by ${list(uses)}; assign another model first`);
    this.db.prepare("DELETE FROM llm_models WHERE id = ?").run(id);
    this.written(() => undefined);
  }

  /** Whether a user of `role` may pick the model for an agent: admins every stored model, members those for everyone. */
  allows(modelId: string, role: "admin" | "member"): boolean {
    const m = this.model(modelId);
    return !!m && (role === "admin" || m.everyone);
  }

  // --- Assignments ---------------------------------------------------------------------------------------

  assignments(): Assignments {
    const a = this.read().assignments;
    return { roles: { ...a.roles }, modules: a.modules.map((m) => ({ ...m })) };
  }

  /** Replaces every assignment; unknown models are refused, naming them, and nothing changes. */
  setAssignments(input: unknown): Assignments {
    const a = parseAssignments(input);
    const unknown = [...new Set([...Object.values(a.roles), ...a.modules.map((m) => m.model)].filter((id) => !this.model(id!)))];
    if (unknown.length) throw new LlmInputError(`unknown model${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`);
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM llm_assignments");
      const insert = this.db.prepare("INSERT INTO llm_assignments (slot, model) VALUES (?, ?)");
      for (const [role, model] of Object.entries(a.roles)) insert.run(`role:${role}`, model!);
      for (const m of a.modules) insert.run(`module:${m.module}:${m.tier}`, m.model);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.written(() => this.assignments());
  }

  // --- Internals -----------------------------------------------------------------------------------------

  private requireProvider(id: string): void {
    if (!this.provider(id)) throw new LlmInputError(`unknown provider "${id}"`);
  }

  /** Where a model is used, in words: roles, module tiers, and a count of agents. */
  private usesOf(id: string): string[] {
    const a = this.assignments();
    const uses = [
      ...ROLES.filter((r) => a.roles[r] === id).map((r) => `the ${r} role`),
      ...a.modules.filter((m) => m.model === id).map((m) => `${m.module}'s ${m.tier} tier`),
    ];
    const agents = (this.db.prepare("SELECT count(*) AS n FROM agents WHERE model = ?").get(id) as { n: number }).n;
    if (agents) uses.push(`${agents} agent${agents === 1 ? "" : "s"}`);
    return uses;
  }

  private seal(id: string, key: string) {
    if (!this.masterKey) throw new LlmStoreDisabled();
    return encrypt(this.masterKey, `llm:${id}`, "apiKey", key);
  }

  /** Drops the cache after a write and answers from fresh reads. */
  private written<T>(after: () => T): T {
    this.cache = undefined;
    return after();
  }

  private read() {
    if (this.cache) return this.cache;
    const builtin: StoredProvider = { id: BUILTIN_PROVIDER, label: "Gemini", kind: "gemini", concurrency: this.opts.geminiConcurrency, hasKey: this.opts.geminiHasKey?.() ?? true, builtin: true };
    const rows = this.db.prepare("SELECT * FROM llm_providers ORDER BY id").all() as unknown as ProviderRow[];
    const providers: StoredProvider[] = [
      builtin,
      ...rows.map((r) => ({
        id: r.id,
        label: r.label,
        kind: "openai" as const,
        baseUrl: r.base_url,
        concurrency: r.concurrency,
        hasKey: r.api_key !== null,
        builtin: false,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    ];
    const models = (this.db.prepare("SELECT * FROM llm_models ORDER BY id").all() as unknown as ModelRow[]).map((r) => ({
      id: r.id,
      provider: r.provider,
      name: r.name,
      label: r.label,
      everyone: r.everyone === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
    const assignments: Assignments = { roles: {}, modules: [] };
    for (const { slot, model } of this.db.prepare("SELECT slot, model FROM llm_assignments ORDER BY slot").all() as Array<{ slot: string; model: string }>) {
      const [kind, a, b] = slot.split(":");
      if (kind === "role" && ROLES.includes(a as Role)) assignments.roles[a as Role] = model;
      else if (kind === "module" && TIERS.includes(b as Tier)) assignments.modules.push({ module: a, tier: b as Tier, model });
    }
    this.cache = { providers, models, assignments };
    return this.cache;
  }
}

/** A base URL's protocol, host and port, which a stored key is tied to. */
const hostOf = (url: string) => {
  const u = new URL(url);
  return `${u.protocol}//${u.host}`;
};

/** "a", "a and b", "a, b and c". */
function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
