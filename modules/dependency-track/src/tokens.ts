/**
 * Confirmation tokens for triage (as the calendar's). A preview stores the exact decision under a random 6-character
 * token that works once, only for 5 minutes, and only for the user who previewed it. Another user's token reads as
 * unknown, so a token reveals nothing, and it isn't used up by them either.
 */
import { randomInt } from "node:crypto";
import { invalid } from "./errors.js";
import type { FindingRef } from "./refs.js";

export const TOKEN_TTL_MS = 5 * 60_000;
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

export interface Decision {
  state: string;
  justification?: string;
  response?: string;
  details: string;
  suppress?: boolean;
}

export interface PendingTriage {
  /** The previewing user's id; null for a call without a user. */
  userId: string | null;
  decision: Decision;
  /** Each finding with its analysis as the preview showed it. */
  findings: { id: string; ref: FindingRef; before: { state: string; justification: string; response: string; suppressed: boolean } }[];
}

const UNKNOWN = "That confirmation token is unknown or was already used, so nothing changed. Preview the change again with dtrack_set_analysis.";

export class TokenStore {
  private readonly pending = new Map<string, { change: PendingTriage; expires: number }>();

  constructor(private readonly now: () => Date, private readonly ttlMs = TOKEN_TTL_MS) {}

  issue(change: PendingTriage): { token: string; expiresInSeconds: number } {
    const t = this.now().getTime();
    for (const [k, v] of this.pending) if (v.expires <= t) this.pending.delete(k);
    let token: string;
    do token = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    while (this.pending.has(token));
    this.pending.set(token, { change, expires: t + this.ttlMs });
    return { token, expiresInSeconds: Math.round(this.ttlMs / 1000) };
  }

  /** The triage behind `token` for this user, removed so it can't be used twice. */
  take(token: unknown, userId: string | null): PendingTriage {
    const key = typeof token === "string" ? token.trim().toLowerCase() : "";
    const entry = this.pending.get(key);
    if (!entry || entry.change.userId !== userId) throw invalid(UNKNOWN);
    this.pending.delete(key);
    if (entry.expires <= this.now().getTime()) {
      throw invalid("That confirmation token expired (they last 5 minutes), so nothing changed. Preview the change again with dtrack_set_analysis.");
    }
    return entry.change;
  }
}
