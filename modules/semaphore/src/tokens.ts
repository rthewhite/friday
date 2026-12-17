/**
 * Confirmation tokens for runs (design D4), on calendar's pattern: a preview stores the exact request under a random
 * 6-character token that works once and for 5 minutes. Each token belongs to the user (and voice device) that previewed: anyone else
 * gets the unknown-token answer and the entry stays, so they can neither use it up nor tell it exists.
 */
import { randomInt } from "node:crypto";
import { SemaphoreError } from "./client.js";
import type { RunOptions, TaskRequest } from "./run.js";

export const TOKEN_TTL_MS = 5 * 60_000;
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

export interface PendingRun {
  projectId: number;
  projectName: string;
  templateId: number;
  templateName: string;
  body: TaskRequest;
  options: RunOptions;
  /** `user:<id>` or `none` for a call without a user, plus `|device:<id>` for a voice device's call. */
  userKey: string;
}

/**
 * Who may confirm: the caller's user, and the voice device when the call comes from one. Every device acts for the
 * owner, so without the device a preview heard in the kitchen could be confirmed from the bedroom.
 */
export const userKeyOf = (call: { user?: { id: string }; device?: string }): string =>
  `${call.user ? `user:${call.user.id}` : "none"}${call.device ? `|device:${call.device}` : ""}`;

const AGAIN = "so nothing was started. Preview the run again with semaphore_run_task.";

export class RunTokens {
  private readonly pending = new Map<string, { run: PendingRun; expires: number }>();

  constructor(private readonly now: () => Date, private readonly ttlMs = TOKEN_TTL_MS) {}

  issue(run: PendingRun): { token: string; expiresInSeconds: number } {
    const t = this.now().getTime();
    for (const [k, v] of this.pending) if (v.expires <= t) this.pending.delete(k);
    let token: string;
    do token = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    while (this.pending.has(token));
    this.pending.set(token, { run, expires: t + this.ttlMs });
    return { token, expiresInSeconds: Math.round(this.ttlMs / 1000) };
  }

  /** The run behind `token` for this user, removed so it can't be used twice. */
  take(token: unknown, userKey: string): PendingRun {
    const key = (typeof token === "string" ? token : "").trim().toLowerCase();
    const entry = this.pending.get(key);
    if (!entry || entry.run.userKey !== userKey) throw new SemaphoreError(undefined, `That confirmation token is unknown or was already used, ${AGAIN}`);
    this.pending.delete(key);
    if (entry.expires <= this.now().getTime()) throw new SemaphoreError(undefined, `That confirmation token expired (they last 5 minutes), ${AGAIN}`);
    return entry.run;
  }
}
