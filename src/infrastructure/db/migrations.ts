import type Database from "better-sqlite3";

const MIGRATION_V1 = `
CREATE TABLE IF NOT EXISTS meetings (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  status     TEXT NOT NULL CHECK (status IN ('recording','processing','completed','interrupted')),
  audio_dir  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS segments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  speaker    TEXT NOT NULL CHECK (speaker IN ('you','others')),
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  text       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_meeting ON segments(meeting_id, start_ms);

CREATE TABLE IF NOT EXISTS summaries (
  id             TEXT PRIMARY KEY,
  meeting_id     TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  content        TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
  text, meeting_id UNINDEXED, segment_id UNINDEXED, tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS segments_ai AFTER INSERT ON segments BEGIN
  INSERT INTO segments_fts(text, meeting_id, segment_id)
  VALUES (new.text, new.meeting_id, new.id);
END;

CREATE TRIGGER IF NOT EXISTS segments_ad AFTER DELETE ON segments BEGIN
  INSERT INTO segments_fts(segments_fts, text, meeting_id, segment_id)
  VALUES ('delete', old.text, old.meeting_id, old.id);
END;
`;

// Delete the matching FTS row directly. Migration v1's FTS5 special delete
// command caused SQL logic errors when the segment row was deleted.
const MIGRATION_V2 = `
DROP TRIGGER IF EXISTS segments_ad;
CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN
  DELETE FROM segments_fts WHERE rowid = old.id;
END;
`;

// Version 2 may already be recorded by databases that ran the earlier FTS
// delete trigger. Reinstall it in a new migration so those databases upgrade.
const MIGRATION_V3 = `
DROP TRIGGER IF EXISTS segments_ad;
CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN
  DELETE FROM segments_fts WHERE rowid = old.id;
END;
`;

const migrations: Array<{ version: number; sql: string }> = [
  { version: 1, sql: MIGRATION_V1 },
  { version: 2, sql: MIGRATION_V2 },
  { version: 3, sql: MIGRATION_V3 },
];

export function migrate(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)",
  );
  const current =
    (
      db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
        v: number | null;
      }
    ).v ?? 0;
  for (const m of migrations) {
    if (m.version > current) {
      db.transaction(() => {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(
          m.version,
        );
      })();
    }
  }
}
