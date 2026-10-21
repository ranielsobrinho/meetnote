import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import { ChunkerOptions } from "../../domain/services/PcmChunker.js";
import { WavCodec } from "../../domain/services/WavCodec.js";
import { TranscriptionPipeline } from "../pipeline/TranscriptionPipeline.js";
import type pino from "pino";

export interface RetranscribeDeps {
  repository: MeetingRepositoryPort;
  transcriber: TranscriberPort;
  events: EventEmitter;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  logger?: pino.Logger;
  /** Test seam: returns the raw PCM for a given meeting/file; default reads the WAV. */
  readWavPcm?: (
    meetingId: string,
    file: "mic.wav" | "sys.wav",
    audioDir: string,
  ) => Promise<Buffer>;
}

export interface RetranscribeInput {
  meetingId: string;
  force?: boolean;
}

/**
 * Re-runs the transcription pipeline over the saved WAVs of an interrupted
 * (or completed) meeting, replacing nothing — new segments are appended and
 * the meeting moves to completed (ADR-4).
 */
export class RetranscribeMeetingUseCase {
  constructor(private readonly deps: RetranscribeDeps) {}

  async execute(input: RetranscribeInput): Promise<void> {
    const { meetingId, force } = input;
    const meeting = await this.deps.repository.getMeeting(meetingId);
    if (!meeting)
      throw new ApplicationError(`meeting ${meetingId} not found`, "NOT_FOUND");

    // F6: double-append guard
    if (!force) {
      const segments = await this.deps.repository.listSegments(meetingId);
      if (meeting.status === "completed" && segments.length > 0) {
        throw new ApplicationError(
          "meeting already transcribed; pass force to re-transcribe",
          "CONFLICT",
        );
      }
    }

    await this.deps.repository.setMeetingStatus(meetingId, "processing");
    const pipeline = new TranscriptionPipeline({
      meetingId,
      transcriber: this.deps.transcriber,
      repository: this.deps.repository,
      events: this.deps.events,
      chunkerOptions: this.deps.chunkerOptions,
      logger: this.deps.logger,
    });

    for (const [file, source] of [
      ["mic.wav", "mic"],
      ["sys.wav", "sys"],
    ] as const) {
      const pcm = await this.readPcm(meetingId, file, meeting.audioDir);
      if (pcm.length === 0) continue;
      // feed in 100 ms frames with sample-counted timestamps (ADR-3)
      const FRAME = 3200;
      for (let off = 0, seq = 0; off < pcm.length; off += FRAME, seq++) {
        pipeline.handleFrame({
          source,
          pcm: pcm.subarray(off, Math.min(off + FRAME, pcm.length)),
          seq,
          startMs: Math.floor((off * 1000) / 32_000),
        });
      }
    }
    await pipeline.drain();
    await this.deps.repository.setMeetingStatus(
      meetingId,
      "completed",
      new Date(),
    );
  }

  private async readPcm(
    meetingId: string,
    file: "mic.wav" | "sys.wav",
    audioDir: string,
  ): Promise<Buffer> {
    if (this.deps.readWavPcm)
      return this.deps.readWavPcm(meetingId, file, audioDir);
    try {
      const wav = await readFile(join(audioDir, file));
      return WavCodec.decode(wav).pcm;
    } catch {
      return Buffer.alloc(0); // missing stream is fine (e.g. old meeting without sys.wav)
    }
  }
}
