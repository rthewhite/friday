/** Templates as the tools show them: compact, with survey variables and never a secret default. */
import type { SurveyVar, Template } from "./types.js";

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

/**
 * The run options a task of this template may set, as Semaphore applies them: dry run and diff unless the template
 * hides them, limit only when it allows overriding it (otherwise Semaphore stores the limit and silently ignores it).
 * None for templates that don't run Ansible.
 */
export function runOptionsOf(t: Template): ("dryRun" | "diff" | "limit")[] {
  if (appOf(t) !== "ansible") return [];
  const p = t.task_params ?? {};
  return [
    ...(p.hide_dry_run === true ? [] : ["dryRun" as const]),
    ...(p.hide_diff === true ? [] : ["diff" as const]),
    ...(p.allow_override_limit === true ? ["limit" as const] : []),
  ];
}

export function templateView(t: Template) {
  const survey = (t.survey_vars ?? []).map(surveyView);
  const options = runOptionsOf(t);
  return {
    id: t.id,
    name: t.name,
    app: appOf(t),
    ...(t.description?.trim() && { description: t.description.trim() }),
    ...(options.length && { options }),
    ...(survey.length && { survey }),
  };
}
