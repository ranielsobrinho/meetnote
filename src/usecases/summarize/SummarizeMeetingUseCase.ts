import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Summary } from "../../domain/entities/Summary.js";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import { PROMPTS, PROMPT_VERSION, formatTranscript } from "./prompts.js";
import type pino from "pino";

const SINGLE_PASS_MS = 15 * 60 * 1_000;
const BLOCK_MS = 12 * 60 * 1_000;

export interface SummarizeDeps {
  repository: MeetingRepositoryPort;
  summarizer: SummarizerPort;
  model: string;
  language?: string;
  events: EventEmitter;
  logger?: pino.Logger;
}

export interface SummarizeInput {
  meetingId: string;
  model?: string;
}

/**
 * Summarizes a meeting, streaming deltas on the event bus and persisting a
 * versioned Summary row. Long meetings use map-reduce over ~12-min blocks
 * (ADR-8). Re-running (regenerate) appends history.
 */
export class SummarizeMeetingUseCase {
  constructor(private readonly deps: SummarizeDeps) {}

  async summarize(input: SummarizeInput): Promise<Summary> {
    const meeting = await this.deps.repository.getMeeting(input.meetingId);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${input.meetingId} not found`,
        "NOT_FOUND",
      );
    const segments = await this.deps.repository.listSegments(input.meetingId);
    const model = input.model ?? this.deps.model;
    const language = this.deps.language?.toLowerCase() === "pt" ? "pt" : "en";

    const durationMs = segments.length
      ? segments[segments.length - 1]!.endMs
      : 0;
    let prompt: string;
    if (durationMs <= SINGLE_PASS_MS || segments.length < 4) {
      prompt = PROMPTS.single(formatTranscript(segments, language), language);
    } else {
      const blocks = splitIntoBlocks(segments);
      const blockSummaries: string[] = [];
      for (let i = 0; i < blocks.length; i++) {
        this.deps.logger?.info(
          { meetingId: meeting.id, block: i + 1, of: blocks.length },
          "summarizing block",
        );
        blockSummaries.push(
          await this.collect(
            PROMPTS.block(
              i,
              blocks.length,
              formatTranscript(blocks[i]!, language),
              language,
            ),
            model,
            meeting.id,
          ),
        );
      }
      prompt = PROMPTS.merge(blockSummaries, language);
    }

    const content = await this.collect(prompt, model, meeting.id);
    const summary = await this.deps.repository.saveSummary({
      id: randomUUID(),
      meetingId: meeting.id,
      model,
      promptVersion: PROMPT_VERSION,
      content,
      createdAt: new Date(),
    });
    this.deps.events.emit("summary_done", {
      meetingId: meeting.id,
      summaryId: summary.id,
      content,
    });
    return summary;
  }

  private async collect(
    prompt: string,
    model: string,
    meetingId: string,
  ): Promise<string> {
    let out = "";
    for await (const delta of this.deps.summarizer.complete({
      model,
      prompt,
    })) {
      out += delta;
      this.deps.events.emit("summary_delta", { meetingId, delta });
    }
    return out;
  }
}

/** Split segments into consecutive blocks of ~BLOCK_MS. */
export function splitIntoBlocks<T extends { startMs: number }>(
  segments: T[],
  blockMs = BLOCK_MS,
): T[][] {
  const blocks: T[][] = [];
  let current: T[] = [];
  let blockStart = segments[0]?.startMs ?? 0;
  for (const seg of segments) {
    if (current.length > 0 && seg.startMs - blockStart >= blockMs) {
      blocks.push(current);
      current = [];
      blockStart = seg.startMs;
    }
    current.push(seg);
  }
  if (current.length) blocks.push(current);
  return blocks;
}
