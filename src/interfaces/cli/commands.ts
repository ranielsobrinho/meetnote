import { MeetingJson, SummaryJson, SegmentJson } from "../presenters.js";

export interface StatusPayload {
  state: "idle" | "recording" | "processing";
  meeting: MeetingJson | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}

export interface WaybarJson {
  text: string;
  alt: string;
  class: string;
  tooltip: string;
}

function fmtElapsed(startIso: string | null): string {
  if (!startIso) return "00:00";
  const ms = Date.now() - new Date(startIso).getTime();
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(Math.floor((ms % 60_000) / 1_000)).padStart(2, "0")}`;
}

export function formatStatusJson(status: StatusPayload): WaybarJson {
  if (status.state === "recording") {
    const title = status.meeting?.title ?? "recording";
    const tooltip = `Meetnote: recording "${title}"\n${status.segmentsSoFar} segments`;
    return {
      text: `● REC ${fmtElapsed(status.recordingStartedAt)}`,
      alt: "recording",
      class: status.degraded ? "recording degraded" : "recording",
      tooltip: status.degraded
        ? `${tooltip}\n⚠ transcription is behind`
        : tooltip,
    };
  }
  if (status.state === "processing") {
    return {
      text: "◌ PROC",
      alt: "processing",
      class: "processing",
      tooltip: "Meetnote: finishing transcription…",
    };
  }
  return {
    text: "○",
    alt: "idle",
    class: "idle",
    tooltip: "Meetnote: idle — SUPER+M to toggle",
  };
}

export function formatStatusHuman(status: StatusPayload): string {
  if (status.state === "idle") return "idle";
  const title = status.meeting?.title ?? "?";
  const elapsed = fmtElapsed(status.recordingStartedAt);
  const degraded = status.degraded ? "  (transcription behind)" : "";
  return `${status.state}: "${title}" for ${elapsed}${degraded}  [${status.segmentsSoFar} segments]`;
}

export function formatMeetingLine(m: MeetingJson): string {
  const date = new Date(m.startedAt);
  const dur =
    m.endedAt !== null
      ? fmtDuration(new Date(m.endedAt).getTime() - date.getTime())
      : "live";
  return `${m.id.slice(0, 8)}  ${date.toISOString().slice(0, 16).replace("T", " ")}  ${dur.padStart(7)}  ${m.status.padEnd(11)}  ${m.title}`;
}

function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  return min >= 60
    ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}m`
    : `${min}m`;
}

export function formatMeetingDetail(
  meeting: MeetingJson,
  segments: SegmentJson[],
  summaries: SummaryJson[],
): string {
  const lines: string[] = [
    `${meeting.title}`,
    `${"=".repeat(meeting.title.length)}`,
    `id:       ${meeting.id}`,
    `started:  ${meeting.startedAt}`,
    `ended:    ${meeting.endedAt ?? "-"}`,
    `status:   ${meeting.status}`,
    "",
    "Transcript:",
  ];
  for (const s of segments) {
    const label = s.speaker === "you" ? "You    " : "Others ";
    lines.push(`  [${fmtElapsedFromZero(s.startMs)}] ${label} ${s.text}`);
  }
  if (summaries.length) {
    lines.push("", `Summaries (${summaries.length}):`);
    for (const s of summaries) {
      lines.push(
        "",
        `--- ${s.model} / ${s.promptVersion} @ ${s.createdAt} ---`,
        s.content,
      );
    }
  }
  return lines.join("\n");
}

function fmtElapsedFromZero(ms: number): string {
  const total = Math.floor(ms / 1_000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseArgs(argv: string[]): {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command, positional, flags };
}
