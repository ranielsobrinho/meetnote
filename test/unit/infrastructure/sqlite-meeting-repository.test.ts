import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { SqliteMeetingRepository } from "../../../src/infrastructure/db/SqliteMeetingRepository.js";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";
import { tmpDb } from "../../support/tmp-db.js";
import { migrate } from "../../../src/infrastructure/db/migrations.js";

let db: Database.Database;
afterEach(() => db?.close());

describe("SqliteMeetingRepository", () => {
  it("creates, reads and lists meetings", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    const m = await repo.createMeeting({
      id: "abc",
      title: "Standup",
      startedAt: new Date("2026-10-21T10:00:00Z"),
      audioDir: "/data/abc",
    });
    expect(m.status).toBe("recording");
    expect(await repo.getMeeting("abc")).toMatchObject({
      id: "abc",
      title: "Standup",
    });
    expect(await repo.getMeeting("nope")).toBeNull();
    expect(await repo.listMeetings()).toHaveLength(1);
  });

  it("saves and lists segments ordered by start time", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "others",
      startMs: 5_000,
      endMs: 8_000,
      text: "second",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 2_000,
      text: "first",
    });
    const segs = await repo.listSegments("m1");
    expect(segs.map((s) => s.text)).toEqual(["first", "second"]);
    expect(segs[0]!.speaker).toBe("you");
  });

  it("updates meeting status and finds unfinished meetings", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.createMeeting({
      id: "m2",
      title: "U",
      startedAt: new Date(),
      audioDir: "/d2",
    });
    await repo.setMeetingStatus(
      "m2",
      "completed",
      new Date("2026-10-21T11:00:00Z"),
    );
    const unfinished = await repo.findUnfinishedMeetings();
    expect(unfinished.map((m) => m.id)).toEqual(["m1"]);
    const m2 = await repo.getMeeting("m2");
    expect(m2!.status).toBe("completed");
    expect(m2!.endedAt).not.toBeNull();
  });

  it("searches the transcript through FTS5", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "Budget review",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "We need to cut the marketing budget",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "others",
      startMs: 1_000,
      endMs: 2_000,
      text: "Agreed, marketing is overspending",
    });
    const hits = await repo.searchTranscript("marketing");
    expect(hits).toHaveLength(2);
    expect(hits[0]!.meetingTitle).toBe("Budget review");
    // multi-word query matches either term (quoted OR semantics)
    expect((await repo.searchTranscript("budget overspending")).length).toBe(2);
  });

  it("stores summaries and keeps history on re-save", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSummary({
      id: "s1",
      meetingId: "m1",
      model: "llama3.1:8b",
      promptVersion: "v1",
      content: "A",
      createdAt: new Date(),
    });
    await repo.saveSummary({
      id: "s2",
      meetingId: "m1",
      model: "qwen2.5:7b",
      promptVersion: "v1",
      content: "B",
      createdAt: new Date(),
    });
    const all = await repo.listSummaries("m1");
    expect(all).toHaveLength(2);
  });

  it("throws NOT_FOUND when updating a missing meeting", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await expect(repo.setMeetingStatus("ghost", "completed")).rejects.toThrow(
      ApplicationError,
    );
  });

  it("deletes a meeting and cascades transcript, summaries, and FTS entries", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d/m1",
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1000,
      text: "private transcript text",
    });
    await repo.saveSummary({
      id: "s1",
      meetingId: "m1",
      model: "test",
      promptVersion: "v1",
      content: "summary",
      createdAt: new Date(),
    });

    await repo.deleteMeeting("m1");

    expect(await repo.getMeeting("m1")).toBeNull();
    expect(await repo.listSegments("m1")).toEqual([]);
    expect(await repo.listSummaries("m1")).toEqual([]);
    expect(await repo.searchTranscript("private")).toEqual([]);
    await expect(repo.deleteMeeting("m1")).rejects.toThrow(ApplicationError);
  });

  it("repairs the FTS delete trigger in databases that already ran migration v2", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d/m1",
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1000,
      text: "older database transcript",
    });

    // Simulate a v2 installation that recorded the faulty FTS5 delete trigger.
    db.exec(`
      DROP TRIGGER segments_ad;
      CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN
        INSERT INTO segments_fts(segments_fts, rowid, text, meeting_id, segment_id)
        VALUES ('delete', old.id, old.text, old.meeting_id, old.id);
      END;
      DELETE FROM schema_migrations WHERE version = 3;
    `);

    migrate(db);
    await repo.deleteMeeting("m1");

    expect(await repo.searchTranscript("older")).toEqual([]);
  });
});
