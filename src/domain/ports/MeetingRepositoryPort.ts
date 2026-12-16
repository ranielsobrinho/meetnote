import { Meeting, MeetingStatus } from "../entities/Meeting.js";
import { Segment, Speaker } from "../entities/Segment.js";
import { Summary } from "../entities/Summary.js";

export interface SearchHit {
  meetingId: string;
  meetingTitle: string;
  segmentId: number;
  speaker: Speaker;
  startMs: number;
  text: string;
}

export interface MeetingRepositoryPort {
  createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting>;
  setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void>;
  getMeeting(id: string): Promise<Meeting | null>;
  deleteMeeting(id: string): Promise<void>;
  listMeetings(limit?: number): Promise<Meeting[]>;
  findUnfinishedMeetings(): Promise<Meeting[]>;
  saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment>;
  listSegments(meetingId: string): Promise<Segment[]>;
  searchTranscript(query: string, limit?: number): Promise<SearchHit[]>;
  saveSummary(params: {
    id: string;
    meetingId: string;
    model: string;
    promptVersion: string;
    content: string;
    createdAt: Date;
  }): Promise<Summary>;
  listSummaries(meetingId: string): Promise<Summary[]>;
}
