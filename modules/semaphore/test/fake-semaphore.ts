/**
 * An in-memory SemaphoreUI behind an injectable fetch, answering the endpoints the module uses the way the 2.x API
 * does (shapes from api-docs.yml). Every request is recorded; `override` answers one "METHOD /path" with a canned
 * status and body instead.
 */

export const TOKEN = "sem-t0ken-abcdef123456";
export const URL_BASE = "http://semaphore.test";

export interface FakeProject {
  id: number;
  name: string;
}

export interface FakeSurveyVar {
  name: string;
  title?: string;
  description?: string;
  type?: string;
  required?: boolean;
  values?: { name: string; value: string }[];
  default_value?: string;
}

export interface FakeTemplate {
  id: number;
  project_id: number;
  name: string;
  app?: string;
  description?: string;
  playbook?: string;
  survey_vars?: FakeSurveyVar[] | null;
  task_params?: { allow_override_limit?: boolean; hide_dry_run?: boolean; hide_diff?: boolean };
}

export interface FakeTask {
  id: number;
  project_id: number;
  template_id: number;
  status: string;
  created?: string;
  start?: string | null;
  end?: string | null;
  message?: string;
  user_name?: string;
  environment?: string;
  [key: string]: unknown;
}

export interface FakeRequest {
  method: string;
  path: string;
  search: string;
  authorization: string | null;
  body: unknown;
}

export interface FakeSemaphoreState {
  projects?: FakeProject[];
  templates?: FakeTemplate[];
  tasks?: FakeTask[];
  output?: Record<number, { task_id?: number; time: string; output: string }[]>;
}

export function fakeSemaphore(state: FakeSemaphoreState = {}) {
  const projects = state.projects ?? [];
  const templates = state.templates ?? [];
  const tasks = state.tasks ?? [];
  const output = state.output ?? {};
  const requests: FakeRequest[] = [];
  const override = new Map<string, { status: number; body?: unknown; headers?: Record<string, string> }>();
  let nextTaskId = Math.max(1000, ...tasks.map((t) => t.id + 1));

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const notFound = () => json({ error: "Not found" }, 404);

  const fetchImpl: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const authorization = new Headers(init?.headers).get("authorization");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: u.pathname, search: u.search, authorization, body });

    const canned = override.get(`${method} ${u.pathname}`);
    if (canned) {
      const text = canned.body === undefined ? null : typeof canned.body === "string" ? canned.body : JSON.stringify(canned.body);
      return new Response(text, { status: canned.status, headers: canned.headers });
    }
    if (authorization !== `Bearer ${TOKEN}`) return json({ error: "Unauthorized" }, 401);
    if (!u.pathname.startsWith("/api/")) return notFound();
    const parts = u.pathname.slice("/api/".length).split("/");

    if (method === "GET" && u.pathname === "/api/projects") return json(projects);
    if (parts[0] !== "project" || !parts[1]) return notFound();
    const project = projects.find((p) => p.id === Number(parts[1]));
    if (!project) return notFound();
    const rest = parts.slice(2);

    if (method === "GET" && rest.length === 1 && rest[0] === "templates") {
      if (!u.searchParams.get("sort") || !u.searchParams.get("order")) return json({ error: "sort and order are required" }, 400);
      return json(templates.filter((t) => t.project_id === project.id).map((t) => ({ survey_vars: null, app: "ansible", description: "", ...t })));
    }
    if (method === "POST" && rest.length === 1 && rest[0] === "tasks") {
      const b = body as { template_id?: number; message?: string; environment?: string };
      const template = templates.find((t) => t.id === b?.template_id && t.project_id === project.id);
      if (!template) return json({ error: "Template not found" }, 400);
      const task: FakeTask = { ...b, id: nextTaskId++, project_id: project.id, template_id: template.id, status: "waiting", created: "2026-12-17T10:00:00Z", start: null, end: null };
      tasks.push(task);
      return json(task, 201);
    }
    // Semaphore orders these newest first (created desc, id desc) and keeps 200.
    const newest = (xs: FakeTask[]) => [...xs].sort((a, b) => (b.created ?? "").localeCompare(a.created ?? "") || b.id - a.id).slice(0, 200);
    if (method === "GET" && rest.length === 2 && rest[0] === "tasks" && rest[1] === "last") {
      return json(newest(tasks.filter((t) => t.project_id === project.id)));
    }
    if (method === "GET" && rest.length === 4 && rest[0] === "templates" && rest[2] === "tasks" && rest[3] === "last") {
      const template = templates.find((t) => t.id === Number(rest[1]) && t.project_id === project.id);
      if (!template) return notFound();
      return json(newest(tasks.filter((t) => t.template_id === template.id)));
    }
    if (method === "GET" && rest[0] === "tasks" && rest.length >= 2) {
      const task = tasks.find((t) => t.id === Number(rest[1]) && t.project_id === project.id);
      if (!task) return notFound();
      if (rest.length === 2) return json(task);
      if (rest.length === 3 && rest[2] === "output") return json((output[task.id] ?? []).map((o) => ({ task_id: task.id, ...o })));
    }
    return notFound();
  };

  return { fetch: fetchImpl, requests, override, tasks, env: { SEMAPHORE_URL: URL_BASE, SEMAPHORE_API_TOKEN: TOKEN } };
}
