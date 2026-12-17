/**
 * Naming projects, templates and tasks (design D3). Projects and templates are named by id or by name, compared
 * normalized; a template without a project is looked up in every project the token can see. Tasks are named by id and,
 * without a project, looked for in each project in turn.
 */
import { SemaphoreError, type SemaphoreClient } from "./client.js";
import type { Project, Task, Template } from "./types.js";

const MAX_CANDIDATES = 10;

/** Case and accents ignored, only letters and digits kept. */
export function normalize(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const asId = (value: string | number): number | undefined => {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  return /^\s*\d+\s*$/.test(value) ? Number(value) : undefined;
};

export interface Choice<T> {
  item: T;
  id: number;
  name: string;
  /** How it is listed among candidates, e.g. "Homelab / Deploy". */
  label: string;
}

/**
 * The one choice `value` names: its id, else the one exact normalized name, else the one name containing it. Fails
 * listing the candidates when several match, and saying so when none does.
 */
export function pickOne<T>(choices: Choice<T>[], value: string | number, kind: string): T {
  const id = asId(value);
  if (id !== undefined) {
    const byId = choices.find((c) => c.id === id);
    if (byId) return byId.item;
  }
  const wanted = normalize(String(value));
  if (!wanted) throw new SemaphoreError(undefined, `Name a SemaphoreUI ${kind}.`);
  const exact = choices.filter((c) => normalize(c.name) === wanted);
  const matches = exact.length ? exact : choices.filter((c) => normalize(c.name).includes(wanted));
  if (matches.length === 1) return matches[0]!.item;
  if (!matches.length) {
    throw new SemaphoreError(undefined, `No SemaphoreUI ${kind} matches "${value}".${choices.length ? "" : ` The API token's user can't see any ${kind}.`}`);
  }
  const listed = matches.slice(0, MAX_CANDIDATES).map((c) => c.label).join(", ");
  const more = matches.length > MAX_CANDIDATES ? ` and ${matches.length - MAX_CANDIDATES} more` : "";
  throw new SemaphoreError(undefined, `"${value}" matches several SemaphoreUI ${kind}s: ${listed}${more}. Say which one.`);
}

export async function listProjects(c: SemaphoreClient): Promise<Project[]> {
  return (await c.get<Project[] | null>("/projects")) ?? [];
}

/** A project's templates, sorted by name. */
export async function listTemplates(c: SemaphoreClient, project: Project): Promise<Template[]> {
  const templates = (await c.get<Template[] | null>(`/project/${project.id}/templates?sort=name&order=asc`, { project: project.name, notFound: `Project ${project.name} wasn't found in SemaphoreUI.` })) ?? [];
  return [...templates].sort((a, b) => a.name.localeCompare(b.name));
}

/** Every project the token can see, or only the one `project` names. */
export async function projectsIn(c: SemaphoreClient, project?: string | number): Promise<Project[]> {
  const all = await listProjects(c);
  if (project === undefined || project === "") return all;
  return [pickOne(all.map((p) => ({ item: p, id: p.id, name: p.name, label: p.name })), project, "project")];
}

export interface Located {
  project: Project;
  template: Template;
}

/** The template `template` names, in `project` or in any project; with the templates of the projects searched. */
export async function findTemplate(c: SemaphoreClient, template: string | number, project?: string | number): Promise<Located> {
  const projects = await projectsIn(c, project);
  const choices: Choice<Located>[] = [];
  for (const p of projects) {
    for (const t of await listTemplates(c, p)) choices.push({ item: { project: p, template: t }, id: t.id, name: t.name, label: `${p.name} / ${t.name}` });
  }
  return pickOne(choices, template, "template");
}

/** A task id from a tool argument: a positive whole number. */
export function taskIdOf(value: unknown): number {
  const id = typeof value === "number" || typeof value === "string" ? asId(value) : undefined;
  if (id === undefined) throw new SemaphoreError(undefined, "taskId must be a SemaphoreUI task number, such as 412.");
  return id;
}

/** The task with this id, in `project` or in the first project that has it. */
export async function findTask(c: SemaphoreClient, taskId: number, project?: string | number): Promise<{ project: Project; task: Task }> {
  const projects = await projectsIn(c, project);
  for (const p of projects) {
    try {
      const task = await c.get<Task>(`/project/${p.id}/tasks/${taskId}`, { project: p.name });
      if (task) return { project: p, task };
    } catch (e) {
      if (!(e instanceof SemaphoreError && e.status === 404)) throw e;
    }
  }
  const where = project !== undefined && project !== "" && projects.length === 1 ? ` in project ${projects[0]!.name}` : "";
  throw new SemaphoreError(404, `Task ${taskId} wasn't found in SemaphoreUI${where}.`);
}
