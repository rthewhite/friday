/**
 * `/api/llm`: text-model providers, models and assignments (llm-providers). Admins only: `llm` is an admin area in
 * `auth/access.ts`. Keys are write-only; a test is one short call that answers 200 whether or not the model worked.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson, type NodeHandler, type Router } from "../router.js";
import { targetOf, type ModelResolver, type Target } from "./resolver.js";
import type { ModelTest } from "./service.js";
import { LlmExists, LlmInputError, LlmInUse, LlmNotFound, LlmStoreDisabled, ROLES, type LlmStore, type Role } from "./store.js";

export interface LlmApi {
  store: LlmStore;
  resolver: Pick<ModelResolver, "resolve" | "defaults">;
  /** Runs one short call on a target (LlmService.test). */
  test: (target: Target, signal?: AbortSignal) => Promise<ModelTest>;
  /** The loaded in-process modules, which a tier override can name. */
  moduleIds: () => string[];
  /** Whether a master key is set, so keys can be stored. */
  keysEnabled: boolean;
}

const MAX_BODY = 50_000;

export function mountLlmRoutes(router: Router, api: LlmApi | undefined): void {
  const need = (handler: (api: LlmApi, req: IncomingMessage, res: ServerResponse, params: Record<string, string>) => void | Promise<void>): NodeHandler =>
    (req, res, params) => (api ? guarded(res, () => handler(api, req, res, params)) : sendJson(res, { error: "model settings are not available" }, 503));
  const write = (handler: (api: LlmApi, body: unknown, res: ServerResponse, params: Record<string, string>) => void) =>
    need(async (a, req, res, params) => {
      const body = await json(req, res);
      if (body !== undefined) handler(a, body, res, params);
    });
  const assignments = (a: LlmApi) => {
    const stored = a.store.assignments();
    const defaults = a.resolver.defaults();
    const roles = Object.fromEntries(
      ROLES.map((r) => [r, { ...(stored.roles[r] ? { model: stored.roles[r] } : {}), default: { provider: defaults[r].provider, model: defaults[r].model, label: defaults[r].label } }]),
    );
    return { roles, modules: stored.modules, moduleIds: a.moduleIds() };
  };
  const noContent = (res: ServerResponse) => {
    res.statusCode = 204;
    res.end();
  };

  router
    .add("GET", "/api/llm/providers", need((a, _req, res) => sendJson(res, { keysEnabled: a.keysEnabled, providers: a.store.providers() })))
    .add("POST", "/api/llm/providers", write((a, body, res) => sendJson(res, a.store.createProvider(body), 201)))
    .add("PUT", "/api/llm/providers/:id", write((a, body, res, { id }) => sendJson(res, a.store.updateProvider(id, body))))
    .add("DELETE", "/api/llm/providers/:id", need((a, _req, res, { id }) => (a.store.removeProvider(id), noContent(res))))
    .add("GET", "/api/llm/models", need((a, _req, res) => sendJson(res, { models: a.store.models() })))
    .add("POST", "/api/llm/models", write((a, body, res) => sendJson(res, a.store.createModel(body), 201)))
    .add("PUT", "/api/llm/models/:id", write((a, body, res, { id }) => sendJson(res, a.store.updateModel(id, body))))
    .add("DELETE", "/api/llm/models/:id", need((a, _req, res, { id }) => (a.store.removeModel(id), noContent(res))))
    .add("POST", "/api/llm/models/:id/test", need(async (a, _req, res, { id }) => {
      const m = a.store.model(id);
      if (!m) return sendJson(res, { error: `unknown model "${id}"` }, 404);
      sendJson(res, await a.test(targetOf(m), untilClosed(res)));
    }))
    // What a role runs on now, assigned or the environment's default.
    .add("POST", "/api/llm/roles/:role/test", need(async (a, _req, res, { role }) => {
      if (!ROLES.includes(role as Role)) return sendJson(res, { error: `unknown role "${role}"` }, 404);
      const slot = role === "chat" ? { kind: "chat" as const } : role === "agent" ? { kind: "agent" as const } : { kind: "tier" as const, module: "models:test", tier: role as "standard" | "fast" };
      sendJson(res, await a.test(a.resolver.resolve(slot), untilClosed(res)));
    }))
    .add("GET", "/api/llm/assignments", need((a, _req, res) => sendJson(res, assignments(a))))
    .add("PUT", "/api/llm/assignments", write((a, body, res) => (a.store.setAssignments(body), sendJson(res, assignments(a)))));
}

/** A signal that aborts when the client goes away before its answer was sent (a test then frees its slot). */
function untilClosed(res: ServerResponse): AbortSignal {
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });
  return ac.signal;
}

/** Maps the store's errors to their status codes. */
async function guarded(res: ServerResponse, run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    if (e instanceof LlmInputError) return sendJson(res, { error: e.message }, 400);
    if (e instanceof LlmNotFound) return sendJson(res, { error: e.message }, 404);
    if (e instanceof LlmExists || e instanceof LlmInUse) return sendJson(res, { error: e.message }, 409);
    if (e instanceof LlmStoreDisabled) return sendJson(res, { error: e.message }, 503);
    throw e;
  }
}

/** The JSON body (empty = {}), or undefined after answering 400/413. */
async function json(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  let raw: string;
  try {
    raw = await readBody(req, MAX_BODY);
  } catch {
    sendJson(res, { error: `body too large (limit ${MAX_BODY / 1000} kB)` }, 413);
    return undefined;
  }
  try {
    return JSON.parse(raw || "{}");
  } catch {
    sendJson(res, { error: "invalid JSON" }, 400);
    return undefined;
  }
}
