/**
 * Tasks as the tools show them (design D6): Semaphore's own status plus `finished`, times in the household zone with
 * their offset, and a duration that keeps counting while the task runs.
 */
import { formatOffset, offsetMinutes } from "@friday/sdk";
import type { Project, Task } from "./types.js";

/** Statuses after which a task does nothing more. Anything else, an unknown status included, is still going. */
export const FINISHED = new Set(["success", "error", "stopped", "rejected"]);

/** An instant from Semaphore, or undefined for null, empty, unreadable and Go's zero time. */
export function instantOf(value: string | null | undefined): number | undefined {
  if (!value || value.startsWith("0001-01-01")) return undefined;
  const t = Date.parse(value);
  return Number.isNaN(t) ? undefined : t;
}

/** `YYYY-MM-DDTHH:MM:SS±HH:MM` in `zone`. */
export function localTime(instant: number, zone: string): string {
  const off = offsetMinutes(zone, instant);
  return `${new Date(instant + off * 60_000).toISOString().slice(0, 19)}${formatOffset(off)}`;
}

export interface TaskView {
  id: number;
  project: string;
  template?: string;
  status: string;
  finished: boolean;
  message?: string;
  created?: string;
  started?: string;
  ended?: string;
  durationSeconds?: number;
  startedBy?: string;
}

export function taskView(task: Task, project: Project, templateName: string | undefined, zone: string, now: number, withStarter = false): TaskView {
  const status = String(task.status ?? "unknown");
  const finished = FINISHED.has(status);
  const created = instantOf(task.created);
  const start = instantOf(task.start);
  const end = instantOf(task.end);
  const until = end ?? (finished ? undefined : now);
  return {
    id: task.id,
    project: project.name,
    ...(templateName !== undefined && { template: templateName }),
    status,
    finished,
    ...(task.message?.trim() && { message: task.message.trim() }),
    ...(created !== undefined && { created: localTime(created, zone) }),
    ...(start !== undefined && { started: localTime(start, zone) }),
    ...(end !== undefined && { ended: localTime(end, zone) }),
    ...(start !== undefined && until !== undefined && { durationSeconds: Math.max(0, Math.round((until - start) / 1000)) }),
    ...(withStarter && task.user_name?.trim() && { startedBy: task.user_name.trim() }),
  };
}
