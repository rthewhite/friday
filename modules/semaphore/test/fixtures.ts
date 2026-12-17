/** A small household Semaphore: two projects, a handful of templates and tasks, shared by the tool tests. */
import type { FakeSemaphoreState } from "./fake-semaphore.js";

export function household(): FakeSemaphoreState {
  return {
    projects: [{ id: 1, name: "Homelab" }, { id: 2, name: "Media" }],
    templates: [
      {
        id: 10, project_id: 1, name: "Nightly backup", app: "ansible", description: "Back up the NAS shares",
        survey_vars: [
          { name: "target", title: "Target", type: "enum", required: true, values: [{ name: "NAS", value: "nas" }, { name: "Cloud", value: "cloud" }] },
          { name: "keep", title: "keep", type: "int", required: false, default_value: "7" },
          { name: "note", type: "", required: false },
        ],
      },
      { id: 11, project_id: 1, name: "Deploy core", app: "ansible", task_params: { allow_override_limit: true } },
      { id: 12, project_id: 1, name: "Deploy", app: "" },
      {
        id: 13, project_id: 1, name: "Rotate secrets", app: "bash",
        survey_vars: [{ name: "vault_password", type: "secret", required: true, default_value: "" }],
      },
      { id: 14, project_id: 1, name: "Prune images", app: "bash", survey_vars: [{ name: "token", type: "secret", required: false }] },
      { id: 20, project_id: 2, name: "Deploy jellyfin", app: "ansible", description: "  ", task_params: { hide_dry_run: true, hide_diff: true } },
      { id: 21, project_id: 2, name: "Café cleanup", app: "bash" },
    ],
    tasks: [],
  };
}
