import { Meeting, MeetingStatus } from "../../src/domain/entities/Meeting.js";
import { Segment, Speaker } from "../../src/domain/entities/Segment.js";
import { Summary } from "../../src/domain/entities/Summary.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../src/domain/ports/MeetingRepositoryPort.js";

export class FakeMeetingRepository implements MeetingRepositoryPort {
  meetings = new Map<string, Meeting>();
  segments: Segment[] = [];
  summaries: Summary[] = [];
  private nextSegmentId = 1;

  async createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting> {
    const m = new Meeting(
      params.id,
      params.title,
      params.startedAt,
      null,
      "recording",
      params.audioDir,
    );
    this.meetings.set(m.id, m);
    return m;
  }

  async setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void> {
    const m = this.meetings.get(id);
    if (!m) throw new Error(`no meeting ${id}`);
    this.meetings.set(
      id,
      new Meeting(
        m.id,
        m.title,
        m.startedAt,
        endedAt ?? m.endedAt,
        status,
        m.audioDir,
      ),
    );
  }

  async getMeeting(id: string): Promise<Meeting | null> {
    return this.meetings.get(id) ?? null;
  }

  async deleteMeeting(id: string): Promise<void> {
    if (!this.meetings.delete(id)) throw new Error(`no meeting ${id}`);
    this.segments = this.segments.filter((segment) => segment.meetingId !== id);
    this.summaries = this.summaries.filter(
      (summary) => summary.meetingId !== id,
    );
  }

  async listMeetings(limit = 50): Promise<Meeting[]> {
    return [...this.meetings.values()]
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit);
  }

  async findUnfinishedMeetings(): Promise<Meeting[]> {
    return [...this.meetings.values()].filter(
      (m) => m.status === "recording" || m.status === "processing",
    );
  }

  async saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment> {
    const s = new Segment(
      this.nextSegmentId++,
      params.meetingId,
      params.speaker,
      params.startMs,
      params.endMs,
      params.text,
    );
    this.segments.push(s);
    return s;
  }

  async listSegments(meetingId: string): Promise<Segment[]> {
    return this.segments
      .filter((s) => s.meetingId === meetingId)
      .sort((a, b) => a.startMs - b.startMs);
  }

  async searchTranscript(query: string, limit = 50): Promise<SearchHit[]> {
    const q = query.toLowerCase();
    return this.segments
      .filter((s) => s.text.toLowerCase().includes(q))
      .slice(0, limit)
      .map((s) => ({
        meetingId: s.meetingId,
        meetingTitle: this.meetings.get(s.meetingId)?.title ?? "",
        segmentId: s.id,
        speaker: s.speaker,
        startMs: s.startMs,
        text: s.text,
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
    const s = new Summary(
      params.id,
      params.meetingId,
      params.model,
      params.promptVersion,
      params.content,
      params.createdAt,
    );
    this.summaries.push(s);
    return s;
  }

  async listSummaries(meetingId: string): Promise<Summary[]> {
    return this.summaries.filter((s) => s.meetingId === meetingId);
  }
}
