/**
 * The SemaphoreUI tools. Offered on every channel and not owner-only: module access decides who gets them, and the
 * token's Semaphore user decides what they can see and start.
 */
import { Type, type ModuleContext } from "@friday/sdk";
import { clientFromConfig, SemaphoreError, type SemaphoreClient } from "./client.js";
import type { SemaphoreOptions } from "./index.js";
import { findTemplate, listTemplates, projectsIn } from "./resolve.js";
import { checkRunOptions, type RunArgs } from "./run.js";
import { appOf, templateView } from "./templates.js";
import { RunTokens, userKeyOf } from "./tokens.js";
import type { Task } from "./types.js";

const PROJECT_PARAM = {
  type: Type.STRING,
  description: "SemaphoreUI project name or id. Optional: without it every project the token can see is searched.",
};

export function defineSemaphoreTools(ctx: ModuleContext, opts: SemaphoreOptions): void {
  const client = (): SemaphoreClient => clientFromConfig(ctx.config, { fetch: opts.fetch, timeoutMs: opts.timeoutMs });
  const now = opts.now ?? (() => new Date());
  const tokens = new RunTokens(now);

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

  ctx.defineTool<RunArgs & { template?: string; project?: string }>({
    name: "semaphore_run_task",
    description:
      "Prepare to start a SemaphoreUI task from a template. This starts NOTHING: it checks the template and options and " +
      "returns a preview and a confirmation token. Tell the user what will run (project, template, options) and call " +
      "semaphore_confirm_run with the token only after they agreed. The token works once, for 5 minutes, and only for " +
      "the same user. Survey variables the template declares go in `survey`; dryRun, diff and limit are for Ansible templates only.",
    parametersJsonSchema: {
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
    },
    handler: async (args, call) => {
      if (typeof args.template !== "string" && typeof args.template !== "number") throw new SemaphoreError(undefined, "Name the template to run.");
      const { project, template } = await findTemplate(client(), args.template, args.project);
      const { body, options } = checkRunOptions(template, args, call.user?.name);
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
    parameters: {
      type: Type.OBJECT,
      properties: { token: { type: Type.STRING, description: "The token semaphore_run_task returned" } },
      required: ["token"],
    },
    handler: async ({ token }, call) => {
      const run = tokens.take(token, userKeyOf(call.user));
      let task: Task | undefined;
      try {
        task = await client().post<Task>(`/project/${run.projectId}/tasks`, run.body, { project: run.projectName, notFound: `Project ${run.projectName} or template ${run.templateName} wasn't found in SemaphoreUI.` });
      } catch (e) {
        if (e instanceof SemaphoreError && e.status === undefined) {
          throw new SemaphoreError(undefined, `${e.message} The task may have started anyway: check semaphore_list_tasks before trying again.`);
        }
        throw e;
      }
      if (!task || typeof task.id !== "number") {
        throw new SemaphoreError(undefined, "SemaphoreUI accepted the request but didn't say which task it started: check semaphore_list_tasks.");
      }
      return { taskId: task.id, project: run.projectName, template: run.templateName, status: task.status ?? "waiting" };
    },
  });
}
