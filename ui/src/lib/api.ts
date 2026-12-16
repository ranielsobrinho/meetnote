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
  speaker: "you" | "others";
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
export interface StatusJson {
  state: "idle" | "recording" | "processing";
  meeting: MeetingJson | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}
export interface SearchHit {
  meetingId: string;
  meetingTitle: string;
  segmentId: number;
  speaker: "you" | "others";
  startMs: number;
  text: string;
}

export interface PracticeReply {
  sessionId: string;
  learnerText: string;
  reply: string;
  audioBase64: string | null;
  speechError?: string;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { error?: { message?: string } }).error?.message ??
        `HTTP ${res.status}`,
    );
  }
  return res.json() as Promise<T>;
}

export const api = {
  status: () => fetch("/api/status").then((r) => json<StatusJson>(r)),
  meetings: () =>
    fetch("/api/meetings")
      .then((r) => json<{ meetings: MeetingJson[] }>(r))
      .then((r) => r.meetings),
  meeting: (id: string) =>
    fetch(`/api/meetings/${id}`).then((r) =>
      json<{
        meeting: MeetingJson;
        segments: SegmentJson[];
        summaries: SummaryJson[];
      }>(r),
    ),
  deleteMeeting: (id: string) =>
    fetch(`/api/meetings/${encodeURIComponent(id)}`, { method: "DELETE" }).then(
      (r) => json<{ ok: boolean }>(r),
    ),
  segments: (id: string) =>
    fetch(`/api/meetings/${id}/segments`)
      .then((r) => json<{ segments: SegmentJson[] }>(r))
      .then((r) => r.segments),
  search: (q: string) =>
    fetch(`/api/meetings/search?q=${encodeURIComponent(q)}`)
      .then((r) => json<{ hits: SearchHit[] }>(r))
      .then((r) => r.hits),
  summarize: (id: string, model?: string) =>
    fetch(`/api/meetings/${id}/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    }).then((r) => json<{ summary: SummaryJson }>(r)),
  retranscribe: (id: string) =>
    fetch(`/api/meetings/${id}/retranscribe`, { method: "POST" }).then((r) =>
      json<{ ok: boolean }>(r),
    ),
  exportUrl: (id: string, format: "md" | "html") =>
    `/api/meetings/${id}/export?format=${format}`,
  toggle: () =>
    fetch("/api/toggle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => json<{ action: string; title: string }>(r)),
  startPractice: (topic: string) =>
    fetch("/api/practice/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic }),
    }).then((r) => json<PracticeReply>(r)),
  practiceTurn: (sessionId: string, audio: Blob) =>
    fetch(`/api/practice/sessions/${encodeURIComponent(sessionId)}/turn`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: audio,
    }).then((r) => json<PracticeReply>(r)),
  endPractice: (sessionId: string) =>
    fetch(`/api/practice/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    }).then((r) => json<{ ok: boolean }>(r)),
};
