/**
 * The SemaphoreUI tools. Offered on every channel and not owner-only: module access decides who gets them, and the
 * token's Semaphore user decides what they can see and start.
 */
import { Type, type ModuleContext } from "@friday/sdk";
import { clientFromConfig, type SemaphoreClient } from "./client.js";
import type { SemaphoreOptions } from "./index.js";
import { listTemplates, projectsIn } from "./resolve.js";
import type { SurveyVar, Template } from "./types.js";

const PROJECT_PARAM = {
  type: Type.STRING,
  description: "SemaphoreUI project name or id. Optional: without it every project the token can see is searched.",
};

/** The app a template runs; templates from older Semaphore versions have none and are Ansible. */
export const appOf = (t: Pick<Template, "app">): string => t.app?.trim() || "ansible";

export interface SurveyView {
  name: string;
  title?: string;
  type: string;
  required: boolean;
  values?: string[];
  default?: string | string[];
}

export function surveyView(v: SurveyVar): SurveyView {
  const type = v.type?.trim() || "text";
  const values = (v.values ?? []).map((x) => x.value).filter((x) => typeof x === "string");
  const dflt = v.default_value;
  const hasDefault = type !== "secret" && dflt !== undefined && dflt !== null && dflt !== "" && !(Array.isArray(dflt) && !dflt.length);
  return {
    name: v.name,
    ...(v.title?.trim() && v.title.trim() !== v.name && { title: v.title.trim() }),
    type,
    required: v.required === true,
    ...(values.length && { values }),
    ...(hasDefault && { default: dflt }),
  };
}

export function templateView(t: Template) {
  const survey = (t.survey_vars ?? []).map(surveyView);
  return {
    id: t.id,
    name: t.name,
    app: appOf(t),
    ...(t.description?.trim() && { description: t.description.trim() }),
    ...(survey.length && { survey }),
  };
}

export function defineSemaphoreTools(ctx: ModuleContext, opts: SemaphoreOptions): void {
  const client = (): SemaphoreClient => clientFromConfig(ctx.config, { fetch: opts.fetch, timeoutMs: opts.timeoutMs });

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
}
