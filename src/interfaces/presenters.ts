import { Meeting } from "../domain/entities/Meeting.js";
import { Segment } from "../domain/entities/Segment.js";
import { Summary } from "../domain/entities/Summary.js";

export interface MeetingJson {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
}

export interface SegmentJson {
  id: number;
  meetingId: string;
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface SummaryJson {
  id: string;
  meetingId: string;
  model: string;
  promptVersion: string;
  content: string;
  createdAt: string;
}

export function toMeetingJson(m: Meeting): MeetingJson {
  return {
    id: m.id,
    title: m.title,
    startedAt: m.startedAt.toISOString(),
    endedAt: m.endedAt?.toISOString() ?? null,
    status: m.status,
  };
}

export function toSegmentJson(s: Segment): SegmentJson {
  return {
    id: s.id,
    meetingId: s.meetingId,
    speaker: s.speaker,
    startMs: s.startMs,
    endMs: s.endMs,
    text: s.text,
  };
}

export function toSummaryJson(s: Summary): SummaryJson {
  return {
    id: s.id,
    meetingId: s.meetingId,
    model: s.model,
    promptVersion: s.promptVersion,
    content: s.content,
    createdAt: s.createdAt.toISOString(),
  };
}
