/**
 * SemaphoreUI: list what can be run, start a task after a confirmed preview, read a task's status and output.
 *
 * Config (declared in the manifest, read on every call through ctx.config):
 *   SEMAPHORE_URL        base URL of the Semaphore web UI (http or https; a trailing / or /api is ignored)
 *   SEMAPHORE_API_TOKEN  API token of the Semaphore user Friday acts as; its project roles decide what Friday can do
 *   FRIDAY_TIMEZONE      zone for the task times Friday returns (default Europe/Amsterdam)
 */
import { DEFAULT_TIME_ZONE, defineModule } from "@friday/sdk";
import { defineSemaphoreTools } from "./tools.js";

export interface SemaphoreOptions {
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Injectable clock for tests (token expiry, running durations). */
  now?: () => Date;
  /** Request timeout; 15 s unless a test shortens it. */
  timeoutMs?: number;
}

export function createSemaphoreModule(opts: SemaphoreOptions = {}) {
  return defineModule({
    manifest: {
      id: "semaphore",
      label: "SemaphoreUI",
      description: "Start SemaphoreUI tasks after a confirmed preview, and read their status and output.",
      config: [
        { key: "SEMAPHORE_URL", required: true, description: "Base URL of the SemaphoreUI server, e.g. https://semaphore.example.com" },
        { key: "SEMAPHORE_API_TOKEN", required: true, secret: true, description: "API token of the Semaphore user Friday acts as (its project roles decide what Friday may run)" },
        { key: "FRIDAY_TIMEZONE", description: `IANA zone for the task times Friday reports (default ${DEFAULT_TIME_ZONE})` },
      ],
    },
    init(ctx) {
      defineSemaphoreTools(ctx, opts);
    },
  });
}

export default createSemaphoreModule();
