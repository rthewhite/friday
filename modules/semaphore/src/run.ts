/**
 * Run options (design D5): survey values checked against the template's survey, Ansible-only dry run, diff and limit,
 * and the exact body `POST /project/{p}/tasks` will get.
 */
import { SemaphoreError } from "./client.js";
import { appOf, runOptionsOf } from "./templates.js";
import type { SurveyVar, Template } from "./types.js";

export interface RunArgs {
  survey?: unknown;
  dryRun?: unknown;
  diff?: unknown;
  limit?: unknown;
}

/** Ansible run options, as Semaphore 2.10+ keeps them on a task (`AnsibleTaskParams`); `limit` is a list of patterns. */
export interface AnsibleParams {
  dry_run?: true;
  diff?: true;
  limit?: string[];
}

/**
 * The body of `POST /api/project/{p}/tasks`. Run options go in `params`, as Semaphore's own form sends them: the
 * top-level `dry_run`/`diff` in api-docs.yml are ignored by 2.20 (checked against a live server).
 */
export interface TaskRequest {
  template_id: number;
  message: string;
  environment?: string;
  params?: AnsibleParams;
}

/** The options as the preview shows them. */
export interface RunOptions {
  survey?: Record<string, string | number>;
  dryRun?: true;
  diff?: true;
  limit?: string;
}

const START_IN_SEMAPHORE = "Start it in SemaphoreUI itself.";

const fail = (message: string): never => {
  throw new SemaphoreError(undefined, message);
};

const typeOf = (v: SurveyVar) => v.type?.trim() || "text";
const allowedOf = (v: SurveyVar) => (v.values ?? []).map((x) => x.value).filter((x) => typeof x === "string");
const defaultOf = (v: SurveyVar): string | undefined => {
  const d = v.default_value;
  if (typeof d === "string" && d !== "") return d;
  if (Array.isArray(d) && typeof d[0] === "string") return d[0];
  return undefined;
};

function flag(value: unknown, name: string): true | undefined {
  if (value === undefined || value === null || value === false) return undefined;
  if (value === true) return true;
  return fail(`${name} must be true or false.`);
}

/** One survey value, checked against its variable: an integer for `int`, one of the choices when it has them. */
function surveyValue(v: SurveyVar, raw: unknown): string | number {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
    return fail(`The survey value for ${v.name} must be text or a number.`);
  }
  const text = String(raw).trim();
  if (typeOf(v) === "int") {
    if (!/^-?\d+$/.test(text)) fail(`${v.name} must be a whole number.`);
    return Number(text);
  }
  const allowed = allowedOf(v);
  if (allowed.length) {
    const hit = allowed.find((a) => a === text) ?? allowed.find((a) => a.toLowerCase() === text.toLowerCase());
    if (hit === undefined) fail(`${v.name} must be one of: ${allowed.join(", ")}.`);
    return hit!;
  }
  return text;
}

/**
 * The task request for `template` with these options, or a failure naming what's wrong. `userName` (and whether an
 * agent asked) goes into the message, the only place Semaphore shows who actually asked (the token's user starts it).
 */
export function checkRunOptions(template: Template, args: RunArgs, userName?: string, byAgent = false): { body: TaskRequest; options: RunOptions } {
  const vars = template.survey_vars ?? [];
  const given = args.survey ?? {};
  if (typeof given !== "object" || given === null || Array.isArray(given)) fail("survey must be an object from survey variable name to value.");
  const entries = Object.entries(given as Record<string, unknown>).filter(([, value]) => value !== undefined && value !== null);

  const blocked = vars.find((v) => typeOf(v) === "secret" && v.required === true && defaultOf(v) === undefined);
  if (blocked) fail(`${template.name} needs the secret survey variable ${blocked.name}, which Friday doesn't pass. ${START_IN_SEMAPHORE}`);

  const values: Record<string, string | number> = {};
  for (const [name, raw] of entries) {
    const v = vars.find((x) => x.name === name);
    if (!v) {
      fail(vars.length
        ? `${template.name} has no survey variable ${name}. Its survey variables are: ${vars.map((x) => x.name).join(", ")}.`
        : `${template.name} has no survey variables, so ${name} can't be given.`);
    }
    if (typeOf(v!) === "secret") fail(`${name} is a secret survey variable, which Friday doesn't pass. ${START_IN_SEMAPHORE}`);
    if (typeof raw === "string" && raw.trim() === "") continue;
    values[name] = surveyValue(v!, raw);
  }

  // Like Semaphore's own form: a variable not given gets its default; a required one without either is missing.
  const missing: string[] = [];
  for (const v of vars) {
    if (typeOf(v) === "secret" || v.name in values) continue;
    const d = defaultOf(v);
    if (d !== undefined) values[v.name] = surveyValue(v, d);
    else if (v.required === true) missing.push(allowedOf(v).length ? `${v.name} (one of: ${allowedOf(v).join(", ")})` : v.name);
  }
  if (missing.length) fail(`${template.name} needs the survey variable${missing.length > 1 ? "s" : ""} ${missing.join(", ")}.`);

  const dryRun = flag(args.dryRun, "dryRun");
  const diff = flag(args.diff, "diff");
  let limit: string | undefined;
  if (args.limit !== undefined && args.limit !== null) {
    if (typeof args.limit !== "string" || !args.limit.trim()) fail("limit must name the hosts or groups to run on.");
    limit = (args.limit as string).trim();
  }
  if ((dryRun || diff || limit !== undefined) && appOf(template) !== "ansible") {
    fail(`Dry run, diff and limit apply only to Ansible templates, and ${template.name} runs ${appOf(template)}.`);
  }
  // Semaphore applies these per the template's own settings and silently drops the rest, so refuse what it would drop.
  const allowed = runOptionsOf(template);
  if (dryRun && !allowed.includes("dryRun")) fail(`${template.name} doesn't offer a dry run (it's hidden on the template in SemaphoreUI).`);
  if (diff && !allowed.includes("diff")) fail(`${template.name} doesn't offer diff (it's hidden on the template in SemaphoreUI).`);
  if (limit !== undefined && !allowed.includes("limit")) {
    fail(`${template.name} doesn't allow overriding the host limit, so SemaphoreUI would run it on every host. ` +
      "Run it without a limit, or allow overriding the limit on the template in SemaphoreUI.");
  }

  const body: TaskRequest = {
    template_id: template.id,
    message: `Started by ${byAgent ? "a Friday agent" : "Friday"}${userName ? ` for ${userName}` : ""}`,
    ...(Object.keys(values).length && { environment: JSON.stringify(values) }),
    ...((dryRun || diff || limit !== undefined) && {
      params: {
        ...(dryRun && { dry_run: true as const }),
        ...(diff && { diff: true as const }),
        ...(limit !== undefined && { limit: [limit] }),
      },
    }),
  };
  const options: RunOptions = {
    ...(Object.keys(values).length && { survey: values }),
    ...(dryRun && { dryRun }),
    ...(diff && { diff }),
    ...(limit !== undefined && { limit }),
  };
  return { body, options };
}
