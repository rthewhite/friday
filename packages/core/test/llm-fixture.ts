/** An LlmStore on a fresh in-memory friday.db, for the llm-providers tests. */
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrations } from "../src/storage/db.js";
import { LlmStore } from "../src/llm/store.js";

export function llmStore(opts: { masterKey?: Buffer | null; geminiConcurrency?: number } = {}) {
  const db = new DatabaseSync(":memory:");
  migrate(db, migrations, { log() {} });
  const masterKey = opts.masterKey === null ? undefined : (opts.masterKey ?? randomBytes(32));
  let t = Date.parse("2026-12-09T10:00:00Z");
  const store = new LlmStore(db, masterKey, { geminiConcurrency: opts.geminiConcurrency ?? 2, now: () => new Date((t += 1000)) });
  return { db, store };
}
