import { Segment } from "../../domain/entities/Segment.js";

export const PROMPT_VERSION = "v1";

/** Single-pass + merge share the same structured output contract (ADR-8). */
const STRUCTURE = `\
You are a meeting assistant. Reply in Markdown with EXACTLY these four sections:

## Summary
3-6 sentences covering what was discussed and outcomes.

## Decisions
- bullet list of decisions made; write "None." if there were no decisions.

## Action Items
- bullet list in the form "- [ ] <task> — <owner>[, due <when>]" using only owners
  mentioned in the transcript; "you" means the recorder's side.

## Open Questions
- bullet list of unresolved questions; write "None." if there were none.
`;

export function formatTranscript(segments: Segment[]): string {
  return segments
    .map((s) => {
      const label = s.speaker === "you" ? "You" : "Others";
      const t = fmtClock(s.startMs);
      return `[${t}] ${label}: ${s.text}`;
    })
    .join("\n");
}

function fmtClock(ms: number): string {
  const total = Math.floor(ms / 1_000);
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

export const PROMPTS = {
  /** Short meetings (≤ 15 min): one shot. */
  single: (transcript: string): string =>
    `${STRUCTURE}\nTranscript:\n${transcript}\n`,

  /** Map step: summarize one time block. */
  block: (blockIndex: number, blockCount: number, transcript: string): string =>
    `You are condensing part ${blockIndex + 1} of ${blockCount} of a meeting transcript.
Produce a compact bullet summary: topics discussed, any decisions, any action items
(mention owners), any open questions. Be factual; do not invent.

Transcript:
${transcript}
`,

  /** Reduce step: merge block summaries into the final report. */
  merge: (blockSummaries: string[]): string =>
    `${STRUCTURE}
The meeting was too long to process at once. Below are per-block condensed
summaries. Merge them into ONE coherent final report (deduplicate repeated
points, keep chronological sense of decisions and actions):

${blockSummaries.map((b, i) => `### Block ${i + 1}\n${b}`).join("\n\n")}
`,
} as const;
