import { EventEmitter } from "node:events";
import {
  AudioFrame,
  AudioSource,
} from "../../domain/ports/AudioCapturePort.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import {
  ChunkerOptions,
  PcmChunker,
  AudioChunk,
} from "../../domain/services/PcmChunker.js";
import { OverlapDeduper } from "../../domain/services/OverlapDeduper.js";
import { HallucinationFilter } from "../../domain/services/HallucinationFilter.js";
import { WavCodec } from "../../domain/services/WavCodec.js";
import type { Segment, Speaker } from "../../domain/entities/Segment.js";
import type pino from "pino";

export interface PipelineDeps {
  meetingId: string;
  transcriber: TranscriberPort;
  repository: MeetingRepositoryPort;
  events: EventEmitter;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  maxQueue?: number; // default 32 (ADR-6)
  logger?: pino.Logger;
}

interface QueuedChunk {
  chunk: AudioChunk;
  speaker: Speaker;
}

/**
 * Consumes capture frames per stream: chunk → queue → transcribe (serialized)
 * → dedupe overlap → filter hallucinations → persist segments → emit events.
 * Implements bounded-queue back-pressure by dropping the OLDEST chunk and
 * flagging `degraded` (ADR-6); audio on disk remains the source of truth.
 */
export class TranscriptionPipeline {
  private readonly chunkers = new Map<AudioSource, PcmChunker>();
  private readonly dedupers = new Map<AudioSource, OverlapDeduper>();
  private readonly filter = new HallucinationFilter();
  private readonly queue: QueuedChunk[] = [];
  private processing: Promise<void> = Promise.resolve();
  private readonly maxQueue: number;
  private droppedCount = 0;
  private processedCount = 0;
  private degradedEmitted = false;

  constructor(private readonly deps: PipelineDeps) {
    this.maxQueue = deps.maxQueue ?? 32;
    for (const source of ["mic", "sys"] as const) {
      this.chunkers.set(
        source,
        new PcmChunker({ ...deps.chunkerOptions, source }),
      );
      this.dedupers.set(source, new OverlapDeduper());
    }
  }

  get stats(): { queued: number; dropped: number; processed: number } {
    return {
      queued: this.queue.length,
      dropped: this.droppedCount,
      processed: this.processedCount,
    };
  }

  handleFrame(frame: AudioFrame): void {
    const chunker = this.chunkers.get(frame.source)!;
    const chunks = chunker.push(frame.pcm, frame.startMs);
    for (const chunk of chunks)
      this.enqueue({
        chunk,
        speaker: frame.source === "mic" ? "you" : "others",
      });
  }

  private enqueue(item: QueuedChunk): void {
    this.queue.push(item);
    if (this.queue.length > this.maxQueue) {
      this.queue.shift(); // drop oldest (still on disk — ADR-6)
      this.droppedCount++;
      if (!this.degradedEmitted) {
        this.degradedEmitted = true;
        this.deps.events.emit("degraded", { meetingId: this.deps.meetingId });
      }
    }
    this.processing = this.processing
      .then(() => this.processOne())
      .catch((err) => {
        this.deps.logger?.error({ err }, "pipeline processing error");
      });
  }

  private async processOne(): Promise<void> {
    const item = this.queue.shift();
    if (!item) return;
    const wav = WavCodec.encode(item.chunk.pcm);
    const result = await this.deps.transcriber.transcribe(wav);
    const deduper = this.dedupers.get(item.chunk.source)!;
    for (const part of result.parts) {
      const text = deduper.push(part.text);
      if (!text || this.filter.isHallucination(text, part.noSpeechProb))
        continue;
      const segment = await this.deps.repository.saveSegment({
        meetingId: this.deps.meetingId,
        speaker: item.speaker,
        startMs: item.chunk.startMs + part.startMs,
        endMs: item.chunk.startMs + part.endMs,
        text,
      });
      this.processedCount++;
      this.deps.events.emit("segment", segment);
    }
    // Clear degraded flag when queue drains to half capacity or below
    if (this.degradedEmitted && this.queue.length <= this.maxQueue / 2) {
      this.degradedEmitted = false;
      this.deps.events.emit("recovered", { meetingId: this.deps.meetingId });
    }
  }

  /** Stop accepting frames, flush chunkers and wait for the queue to empty. */
  async drain(): Promise<void> {
    for (const [source, chunker] of this.chunkers) {
      for (const chunk of chunker.flush()) {
        this.enqueue({ chunk, speaker: source === "mic" ? "you" : "others" });
      }
    }
    await this.processing;
  }
}

// re-export for consumers that build search hits from segments
export type { SearchHit, Segment };
