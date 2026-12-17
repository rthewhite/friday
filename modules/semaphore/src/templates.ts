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
