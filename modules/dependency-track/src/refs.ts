/**
 * Short finding references. Tools hand out `f7k2q`-style refs instead of Dependency-Track UUIDs: easy for a voice
 * model to copy, and impossible to aim a triage at a finding Friday never listed. Kept in memory, LRU-bounded, and
 * alive for two hours after the finding was last listed (as the calendar's event ids).
 */
import { randomInt } from "node:crypto";
import { invalid } from "./errors.js";

export interface FindingRef {
  projectUuid: string;
  componentUuid: string;
  vulnUuid: string;
  /** `name` or `name version`, for previews. */
  project: string;
  /** `name version`, for previews. */
  component: string;
  vulnId: string;
}

export const REF_TTL_MS = 2 * 60 * 60_000;
export const MAX_REFS = 2000;
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

const keyOf = (r: Pick<FindingRef, "projectUuid" | "componentUuid" | "vulnUuid">) => `${r.projectUuid}:${r.componentUuid}:${r.vulnUuid}`;

export class FindingRefs {
  private readonly byId = new Map<string, { ref: FindingRef; seen: number }>();
  private readonly idByKey = new Map<string, string>();

  constructor(private readonly now: () => Date, private readonly ttlMs = REF_TTL_MS, private readonly max = MAX_REFS) {}

  /** The ref for this finding (the same one while it is live), refreshed and pointing at `ref`. */
  idFor(ref: FindingRef): string {
    const key = keyOf(ref);
    let id = this.idByKey.get(key);
    if (id && this.expired(id)) {
      this.drop(id);
      id = undefined;
    }
    if (!id) {
      do id = `f${Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;
      while (this.byId.has(id));
      this.idByKey.set(key, id);
    }
    this.byId.delete(id);
    this.byId.set(id, { ref, seen: this.now().getTime() });
    while (this.byId.size > this.max) this.drop(this.byId.keys().next().value!);
    return id;
  }

  /** The finding behind `id`; refused when Friday never gave it out, dropped it, or it expired. */
  get(id: unknown): FindingRef {
    const key = typeof id === "string" ? id.trim().toLowerCase() : "";
    const entry = this.byId.get(key);
    if (entry && this.expired(key)) {
      this.drop(key);
      throw invalid(`The finding reference ${key} expired (references last 2 hours after a finding was listed). List the findings again.`);
    }
    if (!entry) throw invalid(`${key ? `"${key}"` : "That"} isn't a finding reference Friday knows, or it expired. List the findings again and use a ref from that result.`);
    return entry.ref;
  }

  private expired(id: string): boolean {
    const entry = this.byId.get(id);
    return !!entry && this.now().getTime() - entry.seen > this.ttlMs;
  }

  private drop(id: string): void {
    const entry = this.byId.get(id);
    if (entry) this.idByKey.delete(keyOf(entry.ref));
    this.byId.delete(id);
  }
}
