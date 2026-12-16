import { EventEmitter } from "node:events";
import { join } from "node:path";
import type pino from "pino";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { Meeting } from "../../domain/entities/Meeting.js";
import {
  AudioCapturePort,
  AudioFrame,
} from "../../domain/ports/AudioCapturePort.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import { ChunkerOptions } from "../../domain/services/PcmChunker.js";
import { StreamingWavWriter } from "../../infrastructure/audio/StreamingWavWriter.js";
import { Notifier } from "../../infrastructure/notify/notifier.js";
import { TranscriptionPipeline } from "../pipeline/TranscriptionPipeline.js";
import { StartMeetingUseCase } from "../meeting/StartMeetingUseCase.js";
import { StopMeetingUseCase } from "../meeting/StopMeetingUseCase.js";
import {
  ToggleMeetingUseCase,
  ToggleResult,
} from "../meeting/ToggleMeetingUseCase.js";
import {
  DaemonState,
  GetStatusUseCase,
  DaemonStatus,
} from "../meeting/GetStatusUseCase.js";
import {
  toMeetingJson,
  toSegmentJson,
  type MeetingJson,
  type SegmentJson,
} from "../../interfaces/presenters.js";
import { Summary } from "../../domain/entities/Summary.js";
import type { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import { randomUUID } from "node:crypto";

export interface DaemonEventStatus {
  state: DaemonState;
  meeting: MeetingJson | null;
  degraded: boolean;
}
export type DaemonEvent =
  | { type: "status"; status: DaemonEventStatus }
  | { type: "segment"; meetingId: string; segment: SegmentJson }
  | { type: "degraded"; meetingId: string }
  | { type: "summary_delta"; meetingId: string; delta: string }
  | {
      type: "summary_done";
      meetingId: string;
      summaryId: string;
      content: string;
    };

export interface DaemonOptions {
  dataDir: string;
  capture: AudioCapturePort;
  repository: MeetingRepositoryPort;
  transcriber: TranscriberPort;
  summarizer?: SummarizerPort;
  llmModel?: string;
  summaryLanguage?: string;
  autoSummarize?: boolean;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  maxQueue?: number;
  notifier?: Notifier;
  logger?: pino.Logger;
}

/**
 * Single owner of the recording state machine:
 *   idle → (start) → recording → (stop) → processing → (drain done) → idle
 * Emits typed events consumed by the HTTP/WS interfaces.
 */
export class MeetnoteDaemon {
  readonly events = new EventEmitter();
  private state: DaemonState = "idle";
  private activeMeetingId: string | null = null;
  private pipeline: TranscriptionPipeline | null = null;
  private micWriter: StreamingWavWriter | null = null;
  private sysWriter: StreamingWavWriter | null = null;
  private unsubscribe: (() => void) | null = null;
  private segmentCount = 0;
  private degraded = false;
  private starting = false; // F7: concurrent start guard

  readonly startMeeting: StartMeetingUseCase;
  readonly stopMeetingUseCase: StopMeetingUseCase;
  readonly toggleMeeting: ToggleMeetingUseCase;
  readonly getStatusUseCase: GetStatusUseCase;

  private readonly notifier: Notifier;

  constructor(private readonly opts: DaemonOptions) {
    this.notifier = opts.notifier ?? new Notifier(opts.logger);
    this.startMeeting = new StartMeetingUseCase({
      dataDir: opts.dataDir,
      repository: opts.repository,
      capture: opts.capture,
      events: this.events,
    });
    this.stopMeetingUseCase = new StopMeetingUseCase({
      repository: opts.repository,
      capture: opts.capture,
      getPipeline: () => this.pipeline,
      getActiveMeetingId: () => this.activeMeetingId,
    });
    this.toggleMeeting = new ToggleMeetingUseCase(
      this.startMeeting,
      this.stopMeetingUseCase,
      () => this.state === "idle",
    );
    this.getStatusUseCase = new GetStatusUseCase(
      opts.repository,
      () => this.state,
      () => this.activeMeetingId,
      () => this.degraded,
      () => this.segmentCount,
    );
    this.events.on("segment", () => this.segmentCount++);
    this.events.on("degraded", () => {
      this.degraded = true;
    });
    // F8: clear degraded flag on recovered
    this.events.on("recovered", () => {
      this.degraded = false;
    });
  }

  async start(title?: string): Promise<Meeting> {
    if (this.state !== "idle" || this.starting) {
      throw new ApplicationError(
        `cannot start while ${this.state}`,
        "CONFLICT",
      );
    }
    this.starting = true;
    try {
      const meeting = await this.startMeeting.execute(title);
      this.activeMeetingId = meeting.id;
      this.segmentCount = 0;
      this.degraded = false;
      this.state = "recording";

      this.micWriter = new StreamingWavWriter(
        join(meeting.audioDir, "mic.wav"),
      );
      this.sysWriter = new StreamingWavWriter(
        join(meeting.audioDir, "sys.wav"),
      );
      await this.micWriter.open();
      await this.sysWriter.open();

      this.pipeline = new TranscriptionPipeline({
        meetingId: meeting.id,
        transcriber: this.opts.transcriber,
        repository: this.opts.repository,
        events: this.events,
        chunkerOptions: this.opts.chunkerOptions,
        maxQueue: this.opts.maxQueue,
        logger: this.opts.logger,
      });
      this.unsubscribe = this.opts.capture.onFrame((frame) =>
        this.handleFrame(frame),
      );

      this.emitStatus();
      this.notifier.notify("Meetnote", `Recording "${meeting.title}"`);
      this.opts.logger?.info({ meetingId: meeting.id }, "recording started");
      return meeting;
    } finally {
      this.starting = false;
    }
  }

  private handleFrame(frame: AudioFrame): void {
    const writer = frame.source === "mic" ? this.micWriter : this.sysWriter;
    void writer
      ?.write(frame.pcm)
      .catch((err) =>
        this.opts.logger?.error(
          { err, source: frame.source },
          "audio backup write failed",
        ),
      );
    this.pipeline?.handleFrame(frame);
  }

  async stop(): Promise<Meeting> {
    if (this.state !== "recording") {
      throw new ApplicationError("daemon is idle", "CONFLICT");
    }
    this.state = "processing";
    this.emitStatus();
    const meeting = await this.stopMeetingUseCase.execute();
    await this.micWriter?.close();
    await this.sysWriter?.close();
    this.micWriter = null;
    this.sysWriter = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pipeline = null;
    this.activeMeetingId = null;
    this.state = "idle";
    this.emitStatus();
    this.notifier.notify("Meetnote", `Saved "${meeting.title}"`);
    this.opts.logger?.info({ meetingId: meeting.id }, "recording completed");

    if (this.opts.autoSummarize && this.opts.summarizer) {
      void this.runAutoSummary(meeting.id);
    }
    return meeting;
  }

  private async runAutoSummary(meetingId: string): Promise<void> {
    try {
      const { SummarizeMeetingUseCase } =
        await import("../summarize/SummarizeMeetingUseCase.js");
      const useCase = new SummarizeMeetingUseCase({
        repository: this.opts.repository,
        summarizer: this.opts.summarizer!,
        model: this.opts.llmModel ?? "llama3.1:8b",
        language: this.opts.summaryLanguage,
        events: this.events,
      });
      const summary = await useCase.summarize({ meetingId });
      this.notifier.notify(
        "Meetnote",
        `Summary ready for ${summary.meetingId.slice(0, 8)}…`,
      );
    } catch (err) {
      this.opts.logger?.error({ err, meetingId }, "auto-summarize failed");
    }
  }

  async toggle(title?: string): Promise<ToggleResult> {
    if (this.state === "idle") {
      const meeting = await this.start(title);
      return { action: "started", meeting };
    }
    const meeting = await this.stop();
    return { action: "stopped", meeting };
  }

  async getStatus(): Promise<DaemonStatus> {
    return this.getStatusUseCase.execute();
  }

  async shutdown(): Promise<void> {
    if (this.state === "recording") await this.stop();
  }

  private emitStatus(): void {
    this.events.emit("status", {
      state: this.state,
      meeting: null, // filled by HTTP layer via getStatus()
      degraded: this.degraded,
    });
  }

  // Public getters for socket routes
  get repository(): MeetingRepositoryPort {
    return this.opts.repository;
  }
  get transcriber(): TranscriberPort {
    return this.opts.transcriber;
  }
  get summarizer(): SummarizerPort | undefined {
    return this.opts.summarizer;
  }
}

export { Summary, toMeetingJson };
