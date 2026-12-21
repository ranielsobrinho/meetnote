import { Meeting } from "../../domain/entities/Meeting.js";
import { Segment } from "../../domain/entities/Segment.js";
import { Summary } from "../../domain/entities/Summary.js";

export function buildMarkdownExport(
  meeting: Meeting,
  segments: Segment[],
  summaries: Summary[],
): string {
  const lines = [
    `# ${meeting.title}`,
    "",
    `- **Started:** ${meeting.startedAt.toISOString()}`,
    `- **Ended:** ${meeting.endedAt?.toISOString() ?? "-"}`,
    `- **Status:** ${meeting.status}`,
    "",
  ];
  if (summaries.length) {
    lines.push(
      "## Latest summary",
      "",
      summaries[summaries.length - 1]!.content,
      "",
    );
  }
  lines.push("## Transcript", "");
  for (const s of segments) {
    const label = s.speaker === "you" ? "**You**" : "*Others*";
    lines.push(`- ${label} (${fmt(s.startMs)}): ${s.text}`);
  }
  return lines.join("\n");
}

export function buildHtmlExport(
  meeting: Meeting,
  segments: Segment[],
  summaries: Summary[],
): string {
  const md = buildMarkdownExport(meeting, segments, summaries);
  // minimal self-contained HTML; suitable for chromium --print-to-pdf
  const escaped = escapeHtml(md)
    .replace(/^# (.*)$/gm, "<h1>$1</h1>")
    .replace(/^## (.*)$/gm, "<h2>$1</h2>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/^- (.*)$/gm, "<li>$1</li>")
    .replace(/(<li>.*<\/li>\n?)+/gs, (m) => `<ul>${m}</ul>`)
    .replace(/\n\n/g, "<br><br>");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(meeting.title)}</title>
<style>body{font-family:sans-serif;max-width:720px;margin:2rem auto;color:#111}</style>
</head><body>${escaped}</body></html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmt(ms: number): string {
  const t = Math.floor(ms / 1_000);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}
