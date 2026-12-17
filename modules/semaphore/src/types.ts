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
