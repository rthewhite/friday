/** Migration 16 (llm-providers): the provider, model and assignment tables, agents.model and agent_runs.tokens_estimated. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { migrate, migrations, openDatabase, schemaVersion } from "../src/storage/db.js";

const quiet = { log() {} };
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

test("a fresh database has the provider, model and assignment tables", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, migrations, quiet);
  assert.ok(schemaVersion(db) >= 16);
  assert.deepEqual(columns(db, "llm_providers"), ["id", "label", "kind", "base_url", "api_key", "api_key_iv", "api_key_tag", "concurrency", "created_at", "updated_at"]);
  assert.deepEqual(columns(db, "llm_models"), ["id", "provider", "name", "label", "everyone", "created_at", "updated_at"]);
  assert.deepEqual(columns(db, "llm_assignments"), ["slot", "model"]);
  assert.ok(columns(db, "agents").includes("model"));
  assert.ok(columns(db, "agent_runs").includes("tokens_estimated"));
  db.close();
});

test("a version-15 database keeps its agents and runs, with no model and counts not estimated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "friday-db-"));
  const old = new DatabaseSync(join(dir, "friday.db"));
  migrate(old, migrations.filter((m) => m.version <= 15), quiet);
  old.exec(`
    INSERT INTO agents (name, description, instructions, enabled, startable, tools_json, budgets_json, created_at, updated_at, created_by)
      VALUES ('weekly-review', 'Sums up the week.', 'Look at the calendar.', 1, 0, '[]', '{}', 't', 't', 'u1');
    INSERT INTO agent_runs (id, agent, trigger, started_at, outcome, tokens) VALUES ('r1', 'weekly-review', 'schedule', 't', 'ok', 1234);
  `);
  old.close();

  const db = openDatabase(dir, "friday.db", quiet);
  assert.equal(schemaVersion(db), Math.max(...migrations.map((m) => m.version)));
  assert.deepEqual({ ...db.prepare("SELECT name, description, created_by, model FROM agents").get() }, { name: "weekly-review", description: "Sums up the week.", created_by: "u1", model: null });
  assert.deepEqual({ ...db.prepare("SELECT id, outcome, tokens, tokens_estimated FROM agent_runs").get() }, { id: "r1", outcome: "ok", tokens: 1234, tokens_estimated: 0 });
  db.close();
});
