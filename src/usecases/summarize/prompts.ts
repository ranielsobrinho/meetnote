import { Segment } from "../../domain/entities/Segment.js";

export const PROMPT_VERSION = "v2";

/** English structured output contract. */
const ENGLISH_STRUCTURE = `\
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

/** Portuguese structured output contract. */
const PORTUGUESE_STRUCTURE = `\
Você é um assistente de reuniões. Responda em português, em Markdown, com EXATAMENTE estas quatro seções:

## Resumo
3 a 6 frases cobrindo o que foi discutido e os resultados.

## Decisões
- lista de decisões tomadas; escreva "Nenhuma." se não houver decisões.

## Itens de ação
- lista no formato "- [ ] <tarefa> — <responsável>[, prazo <quando>]", usando apenas responsáveis mencionados na transcrição; "você" se refere à pessoa que está gravando.

## Questões em aberto
- lista de questões não resolvidas; escreva "Nenhuma." se não houver questões.
`;

type SummaryLanguage = "en" | "pt";

function structure(language: SummaryLanguage): string {
  return language === "pt" ? PORTUGUESE_STRUCTURE : ENGLISH_STRUCTURE;
}

export function formatTranscript(
  segments: Segment[],
  language: SummaryLanguage = "en",
): string {
  return segments
    .map((s) => {
      const label =
        language === "pt"
          ? s.speaker === "you"
            ? "Você"
            : "Outros"
          : s.speaker === "you"
            ? "You"
            : "Others";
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
  single: (transcript: string, language: SummaryLanguage = "en"): string =>
    language === "pt"
      ? `${structure(language)}\nTranscrição:\n${transcript}\n`
      : `${structure(language)}\nTranscript:\n${transcript}\n`,

  /** Map step: summarize one time block. */
  block: (
    blockIndex: number,
    blockCount: number,
    transcript: string,
    language: SummaryLanguage = "en",
  ): string =>
    language === "pt"
      ? `Você está resumindo a parte ${blockIndex + 1} de ${blockCount} de uma transcrição de reunião.
Produza um resumo conciso em tópicos: assuntos discutidos, decisões, itens de ação
(mencione os responsáveis) e questões em aberto. Seja fiel aos fatos; não invente.

Transcrição:
${transcript}
`
      : `You are condensing part ${blockIndex + 1} of ${blockCount} of a meeting transcript.
Produce a compact bullet summary: topics discussed, any decisions, any action items
(mention owners), any open questions. Be factual; do not invent.

Transcript:
${transcript}
`,

  /** Reduce step: merge block summaries into the final report. */
  merge: (
    blockSummaries: string[],
    language: SummaryLanguage = "en",
  ): string =>
    language === "pt"
      ? `${structure(language)}
A reunião foi longa demais para ser processada de uma só vez. Abaixo estão os resumos
de cada parte. Combine-os em UM único relatório coerente (remova repetições e
preserve a ordem das decisões e ações):

${blockSummaries.map((b, i) => `### Parte ${i + 1}\n${b}`).join("\n\n")}
`
      : `${structure(language)}
The meeting was too long to process at once. Below are per-block condensed
summaries. Merge them into ONE coherent final report (deduplicate repeated
points, keep chronological sense of decisions and actions):

${blockSummaries.map((b, i) => `### Block ${i + 1}\n${b}`).join("\n\n")}
`,
} as const;
