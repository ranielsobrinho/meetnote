import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { migrate } from "../../src/infrastructure/db/migrations.js";

export function tmpDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), "meetnote-db-"));
  const db = new Database(join(dir, "meetnote.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}
