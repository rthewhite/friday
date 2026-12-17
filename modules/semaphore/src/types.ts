/** The parts of SemaphoreUI's API objects the module reads (api-docs.yml, 2.x). Everything else is ignored. */

export interface Project {
  id: number;
  name: string;
}

export interface SurveyVar {
  name: string;
  title?: string;
  description?: string;
  /** "", int, enum, select, secret or text. */
  type?: string;
  required?: boolean;
  values?: { name?: string; value: string }[] | null;
  default_value?: string | string[] | null;
}

export interface Template {
  id: number;
  project_id: number;
  name: string;
  /** ansible, terraform, tofu, bash, powershell, python, ...; empty on templates from older versions (Ansible). */
  app?: string;
  description?: string | null;
  survey_vars?: SurveyVar[] | null;
  /** Which run options a task may set (Semaphore 2.13+, `AnsibleTemplateParams`); omitted when empty. */
  task_params?: TemplateTaskParams | null;
}

export interface TemplateTaskParams {
  /** Without it, a task's `params.limit` is stored but not applied. */
  allow_override_limit?: boolean;
  /** Dry run (`--check`) and diff are applied unless the template hides them. */
  hide_dry_run?: boolean;
  hide_diff?: boolean;
}

export interface Task {
  id: number;
  project_id?: number;
  template_id: number;
  status: string;
  message?: string | null;
  created?: string | null;
  start?: string | null;
  end?: string | null;
  user_name?: string | null;
}

export interface TaskOutputLine {
  task_id?: number;
  time?: string;
  output: string;
}
