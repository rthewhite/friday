/** HTTP request handler: health, tool and module APIs, module routes, and the portal (SPA). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { ConversationChannel, ToolRegistry } from "@friday/sdk";
import type { ModuleEntry, ModuleHost } from "./module-host.js";
import { mcpOwner, type McpSource } from "./tools/mcp.js";
import { McpInputError, McpServerExists, McpStoreDisabled, parseServerInput, type McpServerStore, type StoredServer } from "./tools/mcp-store.js";
import { remoteOwner, type RemoteEntry, type RemoteHost } from "./remote/host.js";
import { ACCESS_MODES, ALWAYS_OPEN, type AccessMode, type ModuleAccessStore } from "./storage/module-access.js";
import { adaptRequest, adaptResponse, readBody, Router, sendJson } from "./router.js";
import { mountAgentRoutes, type AgentsApi } from "./agents/routes.js";
import { mountLlmRoutes, type LlmApi } from "./llm/routes.js";
import { ConfigStoreDisabled, GLOBAL_SCOPE, type ConfigStore } from "./secrets/config-store.js";
import { statusOf } from "./secrets/resolver.js";
import type { SqliteKeyStore } from "./remote/key-store.js";
import { DeviceConflict, DeviceInputError, DeviceNotFound, type Device, type DeviceStore } from "./devices/store.js";
import type { DeviceLinks } from "./devices/links.js";
import type { DeviceSessions } from "./devices/sessions.js";
import type { Scheduler } from "./jobs/scheduler.js";
import { AlertConflict, AlertNotFound, type AlertService } from "./alerts/service.js";
import type { Alert } from "./alerts/store.js";
import { cursorOf, DEFAULT_LIST_LIMIT, InvalidQuery, type ConversationStore, type UserConversationView } from "./conversations/store.js";
import type { Env } from "@friday/sdk";
import { CORE_ID, coreManifest } from "./core-config.js";
import { AGENT_JOB_PREFIX } from "./agents/triggers.js";
import type { ChatEngine } from "./chat/engine.js";
import { chatRoute } from "./chat/route.js";
import { addOAuthRoutes, type OAuthDeps } from "./oauth/routes.js";
import { requestCallUser, requestUser, type Auth } from "./auth/auth.js";
import type { UserStore } from "./auth/users.js";
import type { SessionStore } from "./auth/sessions.js";
import type { OidcClient } from "./auth/oidc.js";
import { addAuthRoutes } from "./auth/routes.js";
import { addUserRoutes } from "./auth/user-routes.js";
import { adminOnly, isApiPath, isCrossOrigin } from "./auth/access.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

/** Paths that must never fall back to index.html. */
const RESERVED = ["/api", "/auth", "/ws", "/health"];

export interface AppDeps {
  registry: ToolRegistry;
  host: ModuleHost;
  mcp: McpSource;
  /** MCP server definitions; without it the MCP server API answers 503. */
  mcpStore?: McpServerStore;
  remote?: RemoteHost;
  /** Who may use which module; without it every module is everyone's and the access API answers 503. */
  access?: ModuleAccessStore;
  webDir: string;
  /** Platform services; optional so tests can build a minimal app. */
  configStore?: ConfigStore;
  keys?: SqliteKeyStore;
  /** Voice devices; without it `/api/devices` answers 503. */
  devices?: DeviceStore;
  /** Open device connections, for `connected` and for closing them on revoke, delete and key replacement. */
  deviceSessions?: DeviceSessions;
  /** Device control connections, for `online` and for closing them on revoke, delete and key replacement. */
  deviceLinks?: DeviceLinks;
  /** Timers and other alerts; without it `/api/alerts` answers 503. Deleting a device cancels its alerts. */
  alerts?: AlertService;
  env?: Env;
  jobs?: Scheduler;
  conversations?: ConversationStore;
  /** Portal chat; without it `POST /api/chat` answers 503. */
  chat?: ChatEngine;
  /** Interval of the chat stream's keep-alive comments (tests shorten it). */
  chatHeartbeatMs?: number;
  /** Agents; without it `/api/agents` answers 503. */
  agents?: AgentsApi;
  /** Text-model providers, models and assignments; without it `/api/llm` answers 503. */
  llm?: LlmApi;
  /** Called after a configuration value is stored or deleted through the API. */
  onConfigChange?: (scope: string, key: string) => void;
  /** OAuth connections; without it `/api/oauth/connections` and the login answer 503. */
  oauth?: OAuthDeps;
  /** Who may use the API. Without it every request counts as the local dev admin (tests of other features). */
  auth?: AppAuth;
}

export interface AppAuth {
  auth: Auth;
  users: UserStore;
  sessions: SessionStore;
  /** The provider client; absent in dev mode, which serves no `/auth/*` routes. */
  oidc?: OidcClient;
  publicUrl: () => string | undefined;
  log?: Pick<Console, "log" | "warn">;
  /** Called after a user is disabled and their sessions ended, to close what they still have open. */
  onDisabled?: (userId: string) => void;
}

export type ApiModuleEntry = ModuleEntry | RemoteEntry;

/** A module's access setting as admins see it in `/api/modules`. `knownTools` is absent while it is the default. */
export interface AccessView {
  mode: AccessMode;
  users: { id: string; name: string }[];
  restricted: string[];
  knownTools?: string[];
}

/** A `/api/modules` entry for one user: whether they may use it, and (admins only) its access setting. */
export type ListedModule = ApiModuleEntry & { available: boolean; access?: AccessView };

/**
 * Every module in core's list with the owner tag its tools are registered under: core's own entry when core owns
 * tools (so the timer tools show up somewhere), then in-process modules (owner = id), MCP servers (`mcp:<server>`,
 * also their id) and connected remotes (id `<id>`, owner `remote:<id>`).
 */
export function ownedModules({ host, mcp, remote, registry }: Pick<AppDeps, "host" | "mcp" | "remote" | "registry">): { owner: string; entry: ApiModuleEntry }[] {
  const coreTools = registry.names(CORE_ID);
  const { label, description } = coreManifest;
  return [
    ...(coreTools.length ? [{ owner: CORE_ID, entry: { id: CORE_ID, label, description, status: "loaded" as const, tools: coreTools, ui: false } }] : []),
    ...host.loaded().map((entry) => ({ owner: entry.id, entry })),
    ...mcp.servers().map(({ name, status, error, tools }) => ({
      owner: mcpOwner(name),
      entry: { id: mcpOwner(name), label: name, description: "MCP server", status, ...(error ? { error } : {}), tools, ui: false } satisfies ModuleEntry,
    })),
    ...(remote?.connected() ?? []).map((entry) => ({ owner: remoteOwner(entry.id), entry })),
  ];
}

/** The listed module with this `/api/modules` id and its owner tag, unless there is none or it can't be restricted. */
function accessibleModule(deps: Pick<AppDeps, "host" | "mcp" | "remote" | "registry">, id: string): { owner: string; entry: ApiModuleEntry } | undefined {
  const listed = ownedModules(deps).find((m) => m.entry.id === id);
  return listed && !ALWAYS_OPEN.has(listed.owner) ? listed : undefined;
}

/**
 * The shape /api/modules returns, for `viewer` (no viewer: everything, as for the local dev admin). Members don't get
 * the modules they may not use, nor the tools they may not use; admins get everything, with each module's access.
 */
export function moduleListing(deps: Pick<AppDeps, "host" | "mcp" | "remote" | "registry" | "access" | "auth">, viewer?: { id: string; name: string; role: string }): ListedModule[] {
  const user = viewer && { id: viewer.id, name: viewer.name };
  const admin = !viewer || viewer.role === "admin";
  const out: ListedModule[] = [];
  for (const { owner, entry } of ownedModules(deps)) {
    const available = deps.access?.allowsModule(owner, user) ?? true;
    if (!admin && !available) continue;
    const tools = admin || !deps.access ? entry.tools : entry.tools.filter((t) => deps.access!.allowsTool(owner, t, user));
    const listed: ListedModule = { ...entry, tools, available };
    if (admin && deps.access && !ALWAYS_OPEN.has(owner)) listed.access = accessView(deps, owner);
    out.push(listed);
  }
  return out;
}

/** A module's new entry as the requesting admin's listing shows it (with `available` and `access`), for the row they changed. */
function listedEntry(deps: Parameters<typeof moduleListing>[0], req: IncomingMessage, entry: ApiModuleEntry): ListedModule {
  return moduleListing(deps, requestUser(req)).find((e) => e.id === entry.id) ?? { ...entry, available: true };
}

function accessView({ access, auth }: Pick<AppDeps, "access" | "auth">, owner: string): AccessView {
  const a = access?.get(owner);
  if (!a) return { mode: "everyone", users: [], restricted: [] };
  const users = a.users.map((id) => ({ id, name: auth?.users.get(id)?.name ?? id }));
  return { mode: a.mode, users, restricted: a.restricted, knownTools: a.known };
}

/** The body of `PUT /api/modules/:id/access`, checked; a string is the 400 message. */
function parseAccessInput(body: unknown, userExists: (id: string) => boolean): { mode: AccessMode; users: string[]; restricted: string[] } | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "body must be a JSON object";
  const { mode, users, restricted } = body as Record<string, unknown>;
  if (!ACCESS_MODES.includes(mode as AccessMode)) return `mode must be one of ${ACCESS_MODES.join(", ")}`;
  if (!Array.isArray(users) || users.some((u) => typeof u !== "string")) return "users must be a list of user ids";
  const unknown = users.find((u) => !userExists(u as string));
  if (unknown !== undefined) return `unknown user "${unknown}"`;
  if (!Array.isArray(restricted) || restricted.some((p) => typeof p !== "string" || !p.trim())) return "restricted must be a list of non-empty patterns";
  return { mode: mode as AccessMode, users: [...new Set(users as string[])], restricted: [...new Set((restricted as string[]).map((p) => p.trim()))] };
}

export interface ConfigEntry {
  key: string;
  /** Declared secret by any module, or stored as secret. Secret entries never carry `value`. */
  secret: boolean;
  /** True when any requesting module that is not disabled requires the key. */
  required: boolean;
  description?: string;
  /**
   * Modules (and core) that declare this key, `disabled` for modules an admin turned off. Empty for undeclared global
   * values. A key only disabled modules declare is listed only while a value is stored for it.
   */
  modules: { id: string; required: boolean; disabled?: true }[];
  status: "set" | "pending" | "env";
  scope?: string;
  updatedAt?: string;
  /** Current plain value (stored or environment). Absent for secrets and pending keys. */
  value?: string;
  /** Every scope the key is stored in (global, core, then by name), so overrides are visible. Absent when none. */
  stored?: StoredScope[];
}

export interface StoredScope {
  scope: string;
  updatedAt: string;
  /** Plain values only. */
  value?: string;
}

const scopeOrder = (s: string) => (s === GLOBAL_SCOPE ? 0 : s === CORE_ID ? 1 : 2);

/** Everything that declares configuration: core itself, then every known module, disabled ones included. */
const requesters = (host: ModuleHost) => [{ manifest: coreManifest, status: "loaded" as const }, ...host.manifests()];

/** True when core or any module, even a disabled one, declares this key as a secret. */
export function isDeclaredSecret(host: ModuleHost, key: string): boolean {
  return requesters(host).some(({ manifest }) => manifest.config?.some((c) => c.key === key && c.secret === true));
}

/**
 * One entry per key: declared keys aggregated across core and every module, disabled ones marked (a key only they
 * declare is left out unless a value is stored for it, so it can still be seen and cleared); then stored global
 * values nothing declares.
 */
export function configListing({ host, configStore, env = process.env }: Pick<AppDeps, "host" | "configStore" | "env">): ConfigEntry[] {
  const byKey = new Map<string, ConfigEntry>();
  for (const { manifest, status } of requesters(host)) {
    const disabled = status === "disabled";
    for (const c of manifest.config ?? []) {
      const e = byKey.get(c.key) ?? { key: c.key, secret: false, required: false, modules: [], status: "pending" as const };
      e.modules.push({ id: manifest.id, required: c.required === true, ...(disabled ? { disabled: true as const } : {}) });
      if (!disabled) e.required ||= c.required === true;
      e.secret ||= c.secret === true;
      e.description ??= c.description;
      byKey.set(c.key, e);
    }
  }
  const rows = configStore?.keys() ?? [];
  const storedKeys = new Set(rows.map((r) => r.key));
  for (const [key, e] of byKey) {
    if (e.modules.every((m) => m.disabled) && !storedKeys.has(key)) byKey.delete(key);
  }
  for (const e of byKey.values()) {
    // First requester whose scope (or global) has a stored value wins, active ones before disabled ones; otherwise
    // env; otherwise pending.
    for (const m of [...e.modules.filter((x) => !x.disabled), ...e.modules.filter((x) => x.disabled)]) {
      const st = statusOf(configStore, env, m.id, e.key);
      if (st.status === "set") { Object.assign(e, st); break; }
      if (st.status === "env") e.status = "env";
    }
    if (e.scope) {
      e.secret ||= configStore?.info(e.scope, e.key)?.secret === true;
      e.updatedAt = configStore?.updatedAt(e.scope, e.key);
    }
    if (!e.secret && e.status !== "pending") {
      const value = e.scope ? configStore?.get(e.scope, e.key) : env[e.key];
      if (value !== undefined) e.value = value;
    }
  }
  for (const { scope, key, secret, updatedAt } of rows) {
    if (scope !== GLOBAL_SCOPE || byKey.has(key)) continue;
    const e: ConfigEntry = { key, secret, required: false, modules: [], status: "set", scope: GLOBAL_SCOPE, updatedAt };
    if (!secret) { const v = configStore?.get(GLOBAL_SCOPE, key); if (v !== undefined) e.value = v; }
    byKey.set(key, e);
  }
  // Every stored copy, including scopes no loaded module declares (leftovers worth clearing).
  for (const row of rows) {
    const e = byKey.get(row.key);
    if (!e) continue;
    const s: StoredScope = { scope: row.scope, updatedAt: row.updatedAt };
    if (!row.secret && !e.secret) {
      const v = configStore?.get(row.scope, row.key);
      if (v !== undefined) s.value = v;
    }
    (e.stored ??= []).push(s);
  }
  for (const e of byKey.values()) e.stored?.sort((a, b) => scopeOrder(a.scope) - scopeOrder(b.scope) || a.scope.localeCompare(b.scope));
  return [...byKey.values()];
}

/** The write is already committed, so a failing listener is logged rather than turning the save into a 500. */
function notifyConfigChange({ onConfigChange }: Pick<AppDeps, "onConfigChange">, scope: string, key: string): void {
  try {
    onConfigChange?.(scope, key);
  } catch (e) {
    console.error(`config: reacting to ${scope}/${key} failed`, e);
  }
}

/** A stored definition (secret entries without values) merged with its connection state. */
function mcpServerEntry({ mcp }: Pick<AppDeps, "mcp">, s: StoredServer) {
  const state = mcp.stateOf(s.name) ?? (s.enabled ? { status: "failed" as const, error: "not connected", tools: [] } : { status: "disabled" as const, tools: [] });
  return { ...s, status: state.status, ...(state.error ? { error: state.error } : {}), tools: state.tools };
}

/** Parse the JSON body and map MCP store errors to 400 / 409 / 503. */
async function mcpWrite(deps: AppDeps, req: IncomingMessage, res: ServerResponse, fn: (store: McpServerStore, body: unknown) => Promise<void>): Promise<void> {
  if (!deps.mcpStore) return sendJson(res, { error: "no MCP server store" }, 503);
  let body: unknown;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch {
    return sendJson(res, { error: "invalid JSON" }, 400);
  }
  try {
    await fn(deps.mcpStore, body);
  } catch (e) {
    if (e instanceof McpInputError) return sendJson(res, { error: e.message }, 400);
    if (e instanceof McpServerExists) return sendJson(res, { error: e.message }, 409);
    if (e instanceof McpStoreDisabled) return sendJson(res, { error: e.message }, 503);
    throw e;
  }
}

const withConnected = (deps: AppDeps, d: Device) => ({
  ...d,
  online: deps.deviceLinks?.online(d.id) ?? false,
  connected: deps.deviceSessions?.connected(d.id) ?? false,
});

/** An alert as the portal sees it: the target carries the device's current label, none once the device is gone. */
const alertJson = (a: Alert, labels: Map<string, string>) => ({
  id: a.id,
  kind: a.kind,
  label: a.label,
  dueAt: a.dueAt,
  target: { ...a.target, ...(labels.has(a.target.id) ? { label: labels.get(a.target.id) } : {}) },
  state: a.state,
  createdAt: a.createdAt,
  finishedAt: a.finishedAt,
  rings: a.rings,
});

/** End every connection of a device: its audio sessions and its control connection. */
function disconnectDevice(deps: AppDeps, id: string): void {
  deps.deviceSessions?.disconnect(id);
  deps.deviceLinks?.disconnect(id);
}

/** Run a voice device route: 503 without a store, the body parsed when `withBody`, store errors as 400/404/409. */
async function deviceRoute(
  deps: AppDeps,
  req: IncomingMessage,
  res: ServerResponse,
  withBody: boolean,
  fn: (store: DeviceStore, body: Record<string, unknown>) => void,
): Promise<void> {
  if (!deps.devices) return sendJson(res, { error: "no device store" }, 503);
  let body: Record<string, unknown> = {};
  if (withBody) {
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      return sendJson(res, { error: "invalid JSON" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return sendJson(res, { error: "body must be a JSON object" }, 400);
  }
  try {
    fn(deps.devices, body);
  } catch (e) {
    if (e instanceof DeviceInputError) return sendJson(res, { error: e.message }, 400);
    if (e instanceof DeviceNotFound) return sendJson(res, { error: e.message }, 404);
    if (e instanceof DeviceConflict) return sendJson(res, { error: e.message }, 409);
    throw e;
  }
}

export function createApp(deps: AppDeps) {
  const webRoot = resolve(deps.webDir);
  const router = new Router()
    .add("GET", "/health", (_req, res) => sendJson(res, { ok: true, tools: deps.registry.names().length }))
    .add("GET", "/api/tools", (req, res) => sendJson(res, deps.registry.declarations(undefined, requestCallUser(req))))
    .add("GET", "/api/modules", (req, res) => sendJson(res, moduleListing(deps, requestUser(req))))
    // Who may use a module (admins only, see auth/access.ts). These shadow a module route named `access`, as `enabled`
    // and `reload` do theirs.
    .add("PUT", "/api/modules/:id/access", async (req, res, { id }) => {
      if (!deps.access) return sendJson(res, { error: "no module access store" }, 503);
      const listed = accessibleModule(deps, id);
      if (!listed) return sendJson(res, { error: `no module "${id}" with an access setting` }, 404);
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return sendJson(res, { error: "invalid JSON" }, 400);
      }
      const input = parseAccessInput(body, (u) => deps.auth?.users.get(u) !== undefined);
      if (typeof input === "string") return sendJson(res, { error: input }, 400);
      // A disabled or failed module lists no tools; keep the tools known from before rather than forgetting them.
      const known = listed.entry.tools.length ? listed.entry.tools : (deps.access.get(listed.owner)?.known ?? []);
      deps.access.set(listed.owner, { ...input, known });
      sendJson(res, listedEntry(deps, req, listed.entry));
    })
    .add("DELETE", "/api/modules/:id/access", (req, res, { id }) => {
      if (!deps.access) return sendJson(res, { error: "no module access store" }, 503);
      const listed = accessibleModule(deps, id);
      if (!listed) return sendJson(res, { error: `no module "${id}" with an access setting` }, 404);
      deps.access.clear(listed.owner);
      sendJson(res, listedEntry(deps, req, listed.entry));
    })
    .add("POST", "/api/modules/:id/reload", async (req, res, { id }) => {
      const entry = await deps.host.reload(id);
      if (!entry) return sendJson(res, { error: `no reloadable in-process module "${id}"` }, 404);
      if (entry.status === "disabled") return sendJson(res, { error: `module "${id}" is disabled; enable it to load it` }, 409);
      sendJson(res, listedEntry(deps, req, entry));
    })
    .add("PUT", "/api/modules/:id/enabled", async (req, res, { id }) => {
      let body: { enabled?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return sendJson(res, { error: "invalid JSON" }, 400);
      }
      if (typeof body?.enabled !== "boolean") return sendJson(res, { error: "enabled must be true or false" }, 400);
      const entry = await deps.host.setEnabled(id, body.enabled);
      if (!entry) return sendJson(res, { error: `no in-process module "${id}"` }, 404);
      sendJson(res, listedEntry(deps, req, entry));
    })
    .add("GET", "/api/config", (_req, res) => sendJson(res, { secretsEnabled: deps.configStore?.secretsEnabled === true, entries: configListing(deps) }))
    .add("PUT", "/api/config/:scope/:key", async (req, res, { scope, key }) => {
      if (!deps.configStore) return sendJson(res, { error: "no configuration store" }, 503);
      if (scope !== GLOBAL_SCOPE && scope !== CORE_ID && !deps.host.manifests().some((m) => m.manifest.id === scope)) return sendJson(res, { error: `unknown scope "${scope}"` }, 404);
      let body: { value?: unknown; secret?: unknown; from?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return sendJson(res, { error: "invalid JSON" }, 400);
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return sendJson(res, { error: "body must be a JSON object" }, 400);
      if ((body.value === undefined) === (body.from === undefined)) return sendJson(res, { error: "send either value or from" }, 400);
      try {
        if (body.from !== undefined) {
          // Copy the value stored in another scope; it never passes through the request or response.
          if (typeof body.from !== "string" || !body.from) return sendJson(res, { error: "from must be a non-empty string" }, 400);
          if (body.from === scope) return sendJson(res, { error: "from must be another scope" }, 400);
          // The copy is never weaker than its source (copy keeps a secret secret) or the declaration.
          const copied = deps.configStore.copy(body.from, scope, key, { secret: isDeclaredSecret(deps.host, key) });
          if (copied === "missing") return sendJson(res, { error: `${key} is not stored for "${body.from}"` }, 404);
          if (copied === "unreadable") return sendJson(res, { error: `${body.from}/${key} cannot be read (wrong or missing FRIDAY_MASTER_KEY); enter the value again` }, 503);
        } else {
          if (typeof body.value !== "string" || !body.value) return sendJson(res, { error: "value must be a non-empty string" }, 400);
          // A key any module declares secret is always stored encrypted; the request cannot downgrade it.
          const secret = isDeclaredSecret(deps.host, key) || body.secret === true;
          deps.configStore.set(scope, key, body.value, { secret });
        }
      } catch (e) {
        if (e instanceof ConfigStoreDisabled) return sendJson(res, { error: e.message }, 503);
        throw e;
      }
      notifyConfigChange(deps, scope, key);
      res.statusCode = 204;
      res.end();
    })
    .add("DELETE", "/api/config/:scope/:key", (_req, res, { scope, key }) => {
      if (!deps.configStore) return sendJson(res, { error: "no configuration store" }, 503);
      deps.configStore.delete(scope, key);
      notifyConfigChange(deps, scope, key);
      res.statusCode = 204;
      res.end();
    })
    .add("GET", "/api/mcp/servers", (_req, res) => {
      const store = deps.mcpStore;
      sendJson(res, { secretsEnabled: store?.secretsEnabled === true, servers: store?.list().map((s) => mcpServerEntry(deps, s)) ?? [] });
    })
    .add("POST", "/api/mcp/servers", (req, res) =>
      mcpWrite(deps, req, res, async (store, body) => {
        const created = store.create(parseServerInput(body));
        await deps.mcp.apply(created.name);
        sendJson(res, mcpServerEntry(deps, store.get(created.name)!), 201);
      }),
    )
    .add("PUT", "/api/mcp/servers/:name", (req, res, { name }) =>
      mcpWrite(deps, req, res, async (store, body) => {
        if (!store.get(name)) return sendJson(res, { error: `unknown MCP server "${name}"` }, 404);
        store.update(parseServerInput(body, name));
        await deps.mcp.apply(name);
        sendJson(res, mcpServerEntry(deps, store.get(name)!));
      }),
    )
    .add("DELETE", "/api/mcp/servers/:name", async (_req, res, { name }) => {
      if (!deps.mcpStore) return sendJson(res, { error: "no MCP server store" }, 503);
      if (!deps.mcpStore.delete(name)) return sendJson(res, { error: `unknown MCP server "${name}"` }, 404);
      // A new server with the same name starts at the default access.
      deps.access?.clear(mcpOwner(name));
      await deps.mcp.apply(name);
      res.statusCode = 204;
      res.end();
    })
    .add("POST", "/api/mcp/servers/:name/reconnect", async (_req, res, { name }) => {
      if (!deps.mcpStore) return sendJson(res, { error: "no MCP server store" }, 503);
      if (!deps.mcpStore.get(name)) return sendJson(res, { error: `unknown MCP server "${name}"` }, 404);
      await deps.mcp.apply(name);
      sendJson(res, mcpServerEntry(deps, deps.mcpStore.get(name)!));
    })
    .add("POST", "/api/chat", chatRoute(deps.chat, { heartbeatMs: deps.chatHeartbeatMs }))
    // Conversations are private: everyone, admins too, reads only their own. Another user's id is a 404, like an
    // unknown one, so ids can't be probed.
    .add("GET", "/api/conversations", (req, res, _params, url) => {
      const mine = ownConversations(deps, req);
      if (!mine) return sendJson(res, { conversations: [], next: null });
      const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("limit") ?? DEFAULT_LIST_LIMIT)) || DEFAULT_LIST_LIMIT, 1), 200);
      try {
        // One extra row tells whether there is a next page.
        const channel = url.searchParams.get("channel") || undefined;
        const rows = mine.list({ limit: limit + 1, before: url.searchParams.get("before") || undefined, channel: channel as ConversationChannel | undefined });
        const page = rows.slice(0, limit);
        const users = deps.conversations!.usersOf(page.map((c) => c.id));
        sendJson(res, { conversations: page.map((c) => ({ ...c, user: users.get(c.id) ?? null })), next: rows.length > limit ? cursorOf(page[page.length - 1]) : null });
      } catch (e) {
        if (e instanceof InvalidQuery) return sendJson(res, { error: e.message }, 400);
        throw e;
      }
    })
    .add("GET", "/api/conversations/:id", (req, res, { id }) => {
      const c = ownConversations(deps, req)?.get(id);
      if (!c) return sendJson(res, { error: "unknown conversation" }, 404);
      sendJson(res, { ...c, user: deps.conversations!.usersOf([id]).get(id) ?? null });
    })
    .add("DELETE", "/api/conversations/:id", (req, res, { id }) => {
      const outcome = ownConversations(deps, req)?.delete(id) ?? "missing";
      if (outcome === "missing") return sendJson(res, { error: "unknown conversation" }, 404);
      if (outcome === "live") return sendJson(res, { error: "conversation is still being recorded" }, 409);
      res.statusCode = 204;
      res.end();
    })
    .add("GET", "/api/keys",(_req, res) => sendJson(res, deps.keys?.list() ?? []))
    .add("POST", "/api/keys", async (req, res) => {
      if (!deps.keys) return sendJson(res, { error: "no key store" }, 503);
      let body: { moduleId?: unknown; label?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        return sendJson(res, { error: "invalid JSON" }, 400);
      }
      if (typeof body.moduleId !== "string" || !/^[a-z][a-z0-9-]*$/.test(body.moduleId)) return sendJson(res, { error: "moduleId must be a kebab-case id" }, 400);
      const { record, key } = deps.keys.create(body.moduleId, typeof body.label === "string" && body.label ? body.label : body.moduleId);
      sendJson(res, { ...record, key }, 201);
    })
    .add("DELETE", "/api/keys/:id", (_req, res, { id }) => {
      if (!deps.keys) return sendJson(res, { error: "no key store" }, 503);
      const moduleId = deps.keys.revoke(id);
      if (!moduleId) return sendJson(res, { error: "unknown or already revoked key" }, 404);
      // A live connection authenticated with a stored key loses access immediately. Env-key
      // connections for the same id are indistinguishable here and are closed too; they reconnect.
      deps.remote?.disconnect(moduleId);
      res.statusCode = 204;
      res.end();
    })
    .add("GET", "/api/devices", (req, res) =>
      deviceRoute(deps, req, res, false, (store) => {
        const { devices, pending } = store.list();
        sendJson(res, { devices: devices.map((d) => withConnected(deps, d)), pending });
      }),
    )
    .add("POST", "/api/devices/pending/:id/accept", (req, res, { id }) =>
      deviceRoute(deps, req, res, true, (store, body) => sendJson(res, withConnected(deps, store.accept(id, body)), 201)),
    )
    .add("DELETE", "/api/devices/pending/:id", (req, res, { id }) =>
      deviceRoute(deps, req, res, false, (store) => {
        store.ignore(id);
        res.statusCode = 204;
        res.end();
      }),
    )
    .add("PUT", "/api/devices/:id", (req, res, { id }) =>
      deviceRoute(deps, req, res, true, (store, body) => sendJson(res, withConnected(deps, store.update(id, body)))),
    )
    // Replacing, revoking and deleting end the device's open sessions and control connection; replacing so the old
    // key stops at once.
    .add("POST", "/api/devices/:id/replace-key", (req, res, { id }) =>
      deviceRoute(deps, req, res, true, (store, body) => {
        const d = store.replaceKey(id, body);
        disconnectDevice(deps, id);
        sendJson(res, withConnected(deps, d));
      }),
    )
    .add("POST", "/api/devices/:id/revoke", (req, res, { id }) =>
      deviceRoute(deps, req, res, false, (store) => {
        const d = store.revoke(id);
        disconnectDevice(deps, id);
        sendJson(res, withConnected(deps, d));
      }),
    )
    .add("DELETE", "/api/devices/:id", (req, res, { id }) =>
      deviceRoute(deps, req, res, false, (store) => {
        store.remove(id);
        disconnectDevice(deps, id);
        deps.alerts?.cancelDevice(id);
        res.statusCode = 204;
        res.end();
      }),
    )
    .add("GET", "/api/alerts", (_req, res) => {
      if (!deps.alerts) return sendJson(res, { error: "no alert service" }, 503);
      const labels = new Map(deps.devices?.list().devices.map((d) => [d.id, d.label]) ?? []);
      sendJson(res, { alerts: deps.alerts.list().map((a) => alertJson(a, labels)) });
    })
    .add("DELETE", "/api/alerts/:id", (_req, res, { id }) => {
      if (!deps.alerts) return sendJson(res, { error: "no alert service" }, 503);
      try {
        deps.alerts.cancel(id);
      } catch (e) {
        if (e instanceof AlertNotFound) return sendJson(res, { error: e.message }, 404);
        if (e instanceof AlertConflict) return sendJson(res, { error: e.message }, 409);
        throw e;
      }
      res.statusCode = 204;
      res.end();
    })
    .add("GET", "/api/jobs", (_req, res) => sendJson(res, deps.jobs?.list() ?? []))
    .add("GET", "/api/jobs/:owner/:name/runs", (_req, res, { owner, name }) => {
      const runs = deps.jobs?.runs(`${owner}/${name}`);
      if (!runs) return sendJson(res, { error: `unknown job "${owner}/${name}"` }, 404);
      sendJson(res, runs);
    })
    .add("POST", "/api/jobs/:owner/:name/run", (req, res, { owner, name }) => {
      // An agent's job runs in its creator's scope: an admin may not start someone else's agent from here.
      const agent = owner === CORE_ID && name.startsWith(AGENT_JOB_PREFIX) ? deps.agents?.agents.get(name.slice(AGENT_JOB_PREFIX.length)) : undefined;
      if (agent && agent.createdBy?.id !== requestUser(req)?.id) return sendJson(res, { error: "only the agent's creator can run it" }, 403);
      const r = deps.jobs?.runNow(`${owner}/${name}`, "manual") ?? { status: "unknown" as const };
      if (r.status === "unknown") return sendJson(res, { error: `unknown job "${owner}/${name}"` }, 404);
      if (r.status === "running") return sendJson(res, { error: "job is already running" }, 409);
      sendJson(res, { runId: r.runId }, 202);
    });
  addOAuthRoutes(router, deps.oauth);

  const moduleRoute = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const m = /^\/api\/modules\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!m) return false;
    const id = decodeURIComponent(m[1]);
    const table = deps.host.routesOf(id);
    const sub = m[2] || "/";
    const hit = table?.find(req.method ?? "GET", sub);
    if (!table || hit === null || hit === undefined) return false;
    if (deps.access && !deps.access.allowsModule(id, requestCallUser(req))) {
      sendJson(res, { error: `${id} isn't available to you`, code: "no_access" }, 403);
      return true;
    }
    if (hit === "method") {
      res.statusCode = 405;
      res.end("method not allowed");
      return true;
    }
    const out = adaptResponse(res);
    try {
      await hit.handler(adaptRequest(req, url, sub, requestUser(req)), out, hit.params);
      if (!out.sent) {
        res.statusCode = res.statusCode === 200 ? 204 : res.statusCode;
        res.end();
      }
    } catch (e) {
      console.error(`module route ${req.method} ${url.pathname} failed`, e);
      if (!out.sent) out.status(500).json({ error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  };

  mountAgentRoutes(router, deps.agents);
  mountLlmRoutes(router, deps.llm);
  if (deps.auth?.oidc) addAuthRoutes(router, { ...deps.auth, oidc: deps.auth.oidc });
  if (deps.auth) addUserRoutes(router, deps.auth);

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    if ((isApiPath(url.pathname) || url.pathname.startsWith("/auth/")) && !SAFE_METHODS.has(req.method ?? "GET") && isCrossOrigin(req)) {
      return sendJson(res, { error: "cross-origin requests may not change Friday" }, 403);
    }
    // Every API request needs a user, before routing, so unknown paths can't be probed; the household's setup needs
    // an admin. Without `auth` (tests of other features) nothing is checked; the server always passes it.
    if (deps.auth && isApiPath(url.pathname)) {
      const who = await deps.auth.auth.authenticate(req);
      if (!who) return sendJson(res, { error: "unauthenticated" }, 401);
      if (who.user.role !== "admin" && adminOnly(req.method ?? "GET", url.pathname)) return sendJson(res, { error: "forbidden" }, 403);
    }
    if (await router.dispatch(req, res, url)) return;
    if (await moduleRoute(req, res, url)) return;
    if (RESERVED.some((p) => url.pathname === p || url.pathname.startsWith(p + "/"))) {
      res.statusCode = 404;
      return res.end("not found");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      return res.end("method not allowed");
    }

    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      res.statusCode = 400;
      return res.end("bad path");
    }
    const file = resolve(webRoot, path === "/" ? "index.html" : path.slice(1));
    if (!file.startsWith(webRoot + sep)) {
      res.statusCode = 400;
      return res.end("bad path");
    }
    if (await serveFile(res, file, /\/assets\//.test(file))) return;
    // SPA fallback: let the router render client-side routes such as /m/media.
    if (!extname(path) && (await serveFile(res, resolve(webRoot, "index.html"), false))) return;
    res.statusCode = 404;
    res.end("not found");
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      await handle(req, res);
    } catch (e) {
      // A failing route answers 500 instead of becoming an unhandled rejection that ends the process.
      console.error(`${req.method} ${req.url} failed`, e);
      if (!res.headersSent) sendJson(res, { error: "internal error" }, 500);
      else res.end();
    }
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

async function serveFile(res: ServerResponse, file: string, immutable: boolean): Promise<boolean> {
  try {
    const body = await readFile(file);
    res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
    res.setHeader("cache-control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

/** The requesting user's conversations; none without a store or a user. */
function ownConversations(deps: AppDeps, req: IncomingMessage): UserConversationView | undefined {
  const user = requestUser(req);
  return user && deps.conversations?.forUser(user.id);
}
