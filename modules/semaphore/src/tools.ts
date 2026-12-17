/**
 * The SemaphoreUI tools. Not owner-only: module access decides who gets them, and the token's Semaphore user decides
 * what they can see and start. Reading is on every channel. Starting is preview + confirm on voice and chat (never from
 * a voice speaker), and one direct start for agents, meant for approve mode.
 */
import { householdTimeZone, Type, type ModuleContext, type ToolCallContext } from "@friday/sdk";
import { clientFromConfig, SemaphoreError, type SemaphoreClient } from "./client.js";
import type { SemaphoreOptions } from "./index.js";
import { findTask, findTemplate, listTemplates, projectsIn, taskIdOf } from "./resolve.js";
import { outputLines, tail } from "./output.js";
import { checkRunOptions, type RunArgs, type TaskRequest } from "./run.js";
import { appOf, templateView } from "./templates.js";
import { RunTokens, userKeyOf } from "./tokens.js";
import { taskView, type TaskView } from "./tasks.js";
import type { Project, Task, TaskOutputLine, Template } from "./types.js";

export const DEFAULT_TASKS = 5;
export const MAX_TASKS = 20;

const PROJECT_PARAM = {
  type: Type.STRING,
  description: "SemaphoreUI project name or id. Optional: without it every project the token can see is searched.",
};

/** The parameters of semaphore_run_task and semaphore_start_task. JSON Schema, because `survey` is an open map. */
const RUN_SCHEMA = {
  type: "object",
  properties: {
    template: { type: "string", description: "Template name (or a unique part of it) or id" },
    project: { type: "string", description: PROJECT_PARAM.description },
    survey: {
      type: "object",
      description: "Answers to the template's survey: variable name to value (as text; numbers for int variables are fine as text). Variables with a default may be left out. Secret variables can't be given.",
      additionalProperties: { type: "string" },
    },
    dryRun: { type: "boolean", description: "Ansible only: run in check mode, changing nothing" },
    diff: { type: "boolean", description: "Ansible only: show the changes Ansible makes (or would make)" },
    limit: { type: "string", description: "Ansible only: limit the run to these hosts or groups (Ansible --limit pattern)" },
  },
  required: ["template"],
};

/**
 * A voice speaker acts for the household owner whoever is talking, so module access can't tell who asked: starting a
 * task needs chat or the Talk page, where a person is logged in.
 */
function notOnSpeaker(call: ToolCallContext): void {
  if (call.device) {
    throw new SemaphoreError(undefined, "SemaphoreUI tasks can't be started from a voice speaker, because a speaker acts for the household owner whoever is talking. Start it from chat or the Talk page.");
  }
}

const TASK_ID_PARAM = { type: Type.INTEGER, description: "The SemaphoreUI task number, e.g. 412" };

const taskLimit = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(MAX_TASKS, Math.max(1, Math.floor(value))) : DEFAULT_TASKS;


export function defineSemaphoreTools(ctx: ModuleContext, opts: SemaphoreOptions): void {
  const client = (): SemaphoreClient => clientFromConfig(ctx.config, { fetch: opts.fetch, timeoutMs: opts.timeoutMs });
  const now = opts.now ?? (() => new Date());
  const tokens = new RunTokens(now);
  const zone = householdTimeZone(ctx.config, (m) => ctx.log.warn(m));

  /** The name of a task's template, from its project's templates (undefined when it is gone). */
  async function templateName(c: SemaphoreClient, project: Project, templateId: number): Promise<string | undefined> {
    return (await listTemplates(c, project)).find((t) => t.id === templateId)?.name;
  }

  /** The project's newest tasks (Semaphore keeps the last 200 here), in whatever order it sends them. */
  async function lastTasks(c: SemaphoreClient, p: Project): Promise<Task[]> {
    return (await c.get<Task[] | null>(`/project/${p.id}/tasks/last`, { project: p.name })) ?? [];
  }

  /**
   * One template's newest tasks from its own list, so a template that runs rarely isn't crowded out of the project's
   * last 200 by one that runs often. A server without that endpoint falls back to filtering the project's list.
   */
  async function lastTemplateTasks(c: SemaphoreClient, p: Project, templateId: number): Promise<Task[]> {
    try {
      return (await c.get<Task[] | null>(`/project/${p.id}/templates/${templateId}/tasks/last`, { project: p.name })) ?? [];
    } catch (e) {
      if (!(e instanceof SemaphoreError && e.status === 404)) throw e;
      return (await lastTasks(c, p)).filter((t) => t.template_id === templateId);
    }
  }

  async function oneTask(taskId: unknown, project: string | undefined) {
    const c = client();
    const found = await findTask(c, taskIdOf(taskId), project);
    const view = taskView(found.task, found.project, await templateName(c, found.project, found.task.template_id), zone(), now().getTime());
    return { c, ...found, view };
  }

  ctx.defineTool<{ project?: string }>({
    name: "semaphore_list_templates",
    description:
      "List the SemaphoreUI projects and the task templates in them that Friday can run (Ansible playbooks, Terraform, " +
      "scripts), with each template's survey variables. Use it to find the template to start, or to answer what can be run.",
    parameters: { type: Type.OBJECT, properties: { project: PROJECT_PARAM } },
    handler: async ({ project }) => {
      const c = client();
      const projects = await projectsIn(c, project);
      const out = [];
      for (const p of projects) out.push({ id: p.id, name: p.name, templates: (await listTemplates(c, p)).map(templateView) });
      return { projects: out };
    },
  });

  /** Resolve the template and check the options: everything a start needs, nothing started. */
  async function prepare(args: RunArgs & { template?: unknown; project?: string }, userName: string | undefined, byAgent: boolean) {
    if (typeof args.template !== "string" && typeof args.template !== "number") throw new SemaphoreError(undefined, "Name the template to run.");
    const { project, template } = await findTemplate(client(), args.template, args.project);
    const { body, options } = checkRunOptions(template, args, userName, byAgent);
    return { project, template, body, options };
  }

  /** POST the task; a start that may have happened without an answer says to look before trying again. */
  async function start(projectId: number, projectName: string, templateName: string, body: TaskRequest) {
    let task: Task | undefined;
    try {
      task = await client().post<Task>(`/project/${projectId}/tasks`, body, { project: projectName, action: "start tasks", notFound: `Project ${projectName} or template ${templateName} wasn't found in SemaphoreUI.` });
    } catch (e) {
      if (e instanceof SemaphoreError && e.status === undefined) {
        throw new SemaphoreError(undefined, `${e.message} The task may have started anyway: check semaphore_list_tasks before trying again.`);
      }
      throw e;
    }
    if (!task || typeof task.id !== "number") {
      throw new SemaphoreError(undefined, "SemaphoreUI accepted the request but didn't say which task it started: check semaphore_list_tasks.");
    }
    return { taskId: task.id, project: projectName, template: templateName, status: task.status ?? "waiting" };
  }

  ctx.defineTool<RunArgs & { template?: string; project?: string }>({
    name: "semaphore_run_task",
    description:
      "Prepare to start a SemaphoreUI task from a template. This starts NOTHING: it checks the template and options and " +
      "returns a preview and a confirmation token. Tell the user what will run (project, template, options) and call " +
      "semaphore_confirm_run with the token only after they agreed. The token works once, for 5 minutes, and only for " +
      "the same user. Not available on a voice speaker. Survey variables the template declares go in `survey`; dryRun, " +
      "diff and limit are for Ansible templates only.",
    channels: ["voice", "chat"],
    parametersJsonSchema: RUN_SCHEMA,
    handler: async (args, call) => {
      notOnSpeaker(call);
      const { project, template, body, options } = await prepare(args, call.user?.name, false);
      const { token, expiresInSeconds } = tokens.issue({
        projectId: project.id, projectName: project.name, templateId: template.id, templateName: template.name,
        body, options, userKey: userKeyOf(call.user),
      });
      return {
        preview: {
          project: project.name,
          template: template.name,
          app: appOf(template),
          ...(template.description?.trim() && { description: template.description.trim() }),
          options,
        },
        token,
        expiresInSeconds,
        instruction: "Nothing has started. Tell the user what will run and call semaphore_confirm_run with this token only after they agree.",
      };
    },
  });

  ctx.defineTool<{ token?: string }>({
    name: "semaphore_confirm_run",
    description:
      "Start the SemaphoreUI task previewed by semaphore_run_task, exactly as previewed. Call it only after the user " +
      "agreed to the preview. Returns the new task's id and status; follow it with semaphore_task_status or semaphore_task_output.",
    channels: ["voice", "chat"],
    parameters: {
      type: Type.OBJECT,
      properties: { token: { type: Type.STRING, description: "The token semaphore_run_task returned" } },
      required: ["token"],
    },
    handler: async ({ token }, call) => {
      notOnSpeaker(call);
      const run = tokens.take(token, userKeyOf(call.user));
      return start(run.projectId, run.projectName, run.templateName, run.body);
    },
  });

  ctx.defineTool<RunArgs & { template?: string; project?: string }>({
    name: "semaphore_start_task",
    description:
      "Start a SemaphoreUI task from a template right away (agents only). Give this tool the mode `approve` in the " +
      "agent, so a person approves each start: the parked call is the preview. Survey variables the template declares " +
      "go in `survey`; dryRun, diff and limit are for Ansible templates only. Returns the new task's id and status.",
    channels: ["agent"],
    parametersJsonSchema: RUN_SCHEMA,
    handler: async (args, call) => {
      const { project, template, body, options } = await prepare(args, call.user?.name, true);
      return { ...(await start(project.id, project.name, template.name, body)), options };
    },
  });

  ctx.defineTool<{ taskId?: number; project?: string }>({
    name: "semaphore_task_status",
    description:
      "The status of one SemaphoreUI task: Semaphore's own status (waiting, running, success, error, stopped, ...), " +
      "whether it has finished, when it was created, started and ended (household time) and how long it ran or has been running.",
    parameters: {
      type: Type.OBJECT,
      properties: { taskId: TASK_ID_PARAM, project: PROJECT_PARAM },
      required: ["taskId"],
    },
    handler: async ({ taskId, project }) => (await oneTask(taskId, project)).view as unknown as Record<string, unknown>,
  });

  ctx.defineTool<{ project?: string; template?: string; limit?: number }>({
    name: "semaphore_list_tasks",
    description:
      "The most recent SemaphoreUI tasks, newest first, with status, times and who started them. Give a template to see " +
      "only its runs, e.g. to answer whether the backup ran or how the last deploy went.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        project: PROJECT_PARAM,
        template: { type: Type.STRING, description: "Only this template's tasks: its name (or a unique part of it) or id" },
        limit: { type: Type.INTEGER, description: `How many tasks (default ${DEFAULT_TASKS}, at most ${MAX_TASKS})` },
      },
    },
    handler: async ({ project, template, limit }) => {
      const c = client();
      const scopes: { project: Project; templates: Template[]; only?: number }[] = [];
      if (template !== undefined && template !== "") {
        const found = await findTemplate(c, template, project);
        scopes.push({ project: found.project, templates: [found.template], only: found.template.id });
      } else {
        for (const p of await projectsIn(c, project)) scopes.push({ project: p, templates: await listTemplates(c, p) });
      }
      const at = now().getTime();
      const rows: { view: TaskView; sort: number }[] = [];
      for (const { project: p, templates, only } of scopes) {
        const tasks = only === undefined ? await lastTasks(c, p) : await lastTemplateTasks(c, p, only);
        for (const t of tasks) {
          if (only !== undefined && t.template_id !== only) continue;
          const view = taskView(t, p, templates.find((x) => x.id === t.template_id)?.name, zone(), at, true);
          rows.push({ view, sort: Date.parse(t.created ?? "") || 0 });
        }
      }
      rows.sort((a, b) => b.sort - a.sort || b.view.id - a.view.id);
      return { tasks: rows.slice(0, taskLimit(limit)).map((r) => r.view) };
    },
  });

  ctx.defineTool<{ taskId?: number; project?: string; lines?: number; match?: string }>({
    name: "semaphore_task_output",
    description:
      "Read the log of one SemaphoreUI task: the last lines (default 40, at most 200), or with `match` only the lines " +
      "containing that text (case-insensitive), e.g. \"fatal\", \"failed\" or \"PLAY RECAP\". Colour codes are removed. " +
      "Summarise what it says rather than reading lines aloud.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskId: TASK_ID_PARAM,
        project: PROJECT_PARAM,
        lines: { type: Type.INTEGER, description: "How many lines from the end (default 40, at most 200)" },
        match: { type: Type.STRING, description: "Only lines containing this text, case-insensitive" },
      },
      required: ["taskId"],
    },
    handler: async ({ taskId, project, lines, match }) => {
      const { c, project: p, task, view } = await oneTask(taskId, project);
      const items = (await c.get<TaskOutputLine[] | null>(`/project/${p.id}/tasks/${task.id}/output`, { project: p.name, notFound: `Task ${task.id} wasn't found in SemaphoreUI.` })) ?? [];
      return {
        taskId: task.id,
        project: p.name,
        ...(view.template !== undefined && { template: view.template }),
        status: view.status,
        finished: view.finished,
        ...tail(outputLines(items), { lines, match }),
      };
    },
  });
}
