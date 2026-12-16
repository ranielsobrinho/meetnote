import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { Meeting, MeetingStatus } from "../../domain/entities/Meeting.js";
import { Segment, Speaker } from "../../domain/entities/Segment.js";
import { Summary } from "../../domain/entities/Summary.js";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../domain/ports/MeetingRepositoryPort.js";

interface MeetingRow {
  id: string;
  title: string;
  started_at: number;
  ended_at: number | null;
  status: string;
  audio_dir: string;
}

const DEFAULT_LIST_LIMIT = 50;

function toMeeting(row: MeetingRow): Meeting {
  return new Meeting(
    row.id,
    row.title,
    new Date(row.started_at),
    row.ended_at === null ? null : new Date(row.ended_at),
    row.status as MeetingStatus,
    row.audio_dir,
  );
}

export class SqliteMeetingRepository implements MeetingRepositoryPort {
  constructor(private readonly db: Database.Database) {}

  async createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting> {
    this.db
      .prepare(
        `INSERT INTO meetings (id, title, started_at, status, audio_dir) VALUES (?, ?, ?, 'recording', ?)`,
      )
      .run(
        params.id,
        params.title,
        params.startedAt.getTime(),
        params.audioDir,
      );
    return new Meeting(
      params.id,
      params.title,
      params.startedAt,
      null,
      "recording",
      params.audioDir,
    );
  }

  async setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void> {
    const result = this.db
      .prepare(
        `UPDATE meetings SET status = ?, ended_at = COALESCE(?, ended_at) WHERE id = ?`,
      )
      .run(status, endedAt?.getTime() ?? null, id);
    if (result.changes === 0) {
      throw new ApplicationError(`meeting ${id} not found`, "NOT_FOUND");
    }
  }

  async getMeeting(id: string): Promise<Meeting | null> {
    const row = this.db
      .prepare(`SELECT * FROM meetings WHERE id = ?`)
      .get(id) as MeetingRow | undefined;
    return row ? toMeeting(row) : null;
  }

  async deleteMeeting(id: string): Promise<void> {
    const result = this.db.prepare(`DELETE FROM meetings WHERE id = ?`).run(id);
    if (result.changes === 0) {
      throw new ApplicationError(`meeting ${id} not found`, "NOT_FOUND");
    }
  }

  async listMeetings(limit = DEFAULT_LIST_LIMIT): Promise<Meeting[]> {
    const rows = this.db
      .prepare(`SELECT * FROM meetings ORDER BY started_at DESC LIMIT ?`)
      .all(limit) as MeetingRow[];
    return rows.map(toMeeting);
  }

  async findUnfinishedMeetings(): Promise<Meeting[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM meetings WHERE status IN ('recording','processing') ORDER BY started_at`,
      )
      .all() as MeetingRow[];
    return rows.map(toMeeting);
  }

  async saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment> {
    const result = this.db
      .prepare(
        `INSERT INTO segments (meeting_id, speaker, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        params.meetingId,
        params.speaker,
        params.startMs,
        params.endMs,
        params.text,
      );
    return new Segment(
      Number(result.lastInsertRowid),
      params.meetingId,
      params.speaker,
      params.startMs,
      params.endMs,
      params.text,
    );
  }

  async listSegments(meetingId: string): Promise<Segment[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM segments WHERE meeting_id = ? ORDER BY start_ms ASC`,
      )
      .all(meetingId) as Array<{
      id: number;
      meeting_id: string;
      speaker: string;
      start_ms: number;
      end_ms: number;
      text: string;
    }>;
    return rows.map(
      (r) =>
        new Segment(
          r.id,
          r.meeting_id,
          r.speaker as Speaker,
          r.start_ms,
          r.end_ms,
          r.text,
        ),
    );
  }

  async searchTranscript(query: string, limit = 50): Promise<SearchHit[]> {
    // Use OR between terms for broader matching; escape quotes
    const ftsQuery = query
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/"/g, '""'))
      .join(" OR ");
    if (!ftsQuery) return [];
    const rows = this.db
      .prepare(
        `SELECT s.id AS segment_id, s.meeting_id, s.speaker, s.start_ms, s.text, m.title AS meeting_title
         FROM segments_fts f
         JOIN segments s ON s.id = f.segment_id
         JOIN meetings m ON m.id = s.meeting_id
         WHERE segments_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
      )
      .all(ftsQuery, limit) as Array<{
      segment_id: number;
      meeting_id: string;
      speaker: string;
      start_ms: number;
      text: string;
      meeting_title: string;
    }>;
    return rows.map((r) => ({
      meetingId: r.meeting_id,
      meetingTitle: r.meeting_title,
      segmentId: r.segment_id,
      speaker: r.speaker as Speaker,
      startMs: r.start_ms,
      text: r.text,
    }));
  }

  async saveSummary(params: {
    id: string;
    meetingId: string;
    model: string;
    promptVersion: string;
    content: string;
    createdAt: Date;
  }): Promise<Summary> {
    this.db
      .prepare(
        `INSERT INTO summaries (id, meeting_id, model, prompt_version, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.id,
        params.meetingId,
        params.model,
        params.promptVersion,
        params.content,
        params.createdAt.getTime(),
      );
    return new Summary(
      params.id,
      params.meetingId,
      params.model,
      params.promptVersion,
      params.content,
      params.createdAt,
    );
  }

  async listSummaries(meetingId: string): Promise<Summary[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM summaries WHERE meeting_id = ? ORDER BY created_at ASC`,
      )
      .all(meetingId) as Array<{
      id: string;
      meeting_id: string;
      model: string;
      prompt_version: string;
      content: string;
      created_at: number;
    }>;
    return rows.map(
      (r) =>
        new Summary(
          r.id,
          r.meeting_id,
          r.model,
          r.prompt_version,
          r.content,
          new Date(r.created_at),
        ),
    );
  }
}
