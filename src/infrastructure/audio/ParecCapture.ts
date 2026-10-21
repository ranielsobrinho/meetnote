import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type ChildProcessByStdio,
} from "node:child_process";
import type { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import {
  AudioCapturePort,
  AudioFrame,
  AudioSource,
} from "../../domain/ports/AudioCapturePort.js";
import { PactlDevices } from "./PactlDevices.js";
import type { Logger } from "pino";

export interface ParecCaptureOptions {
  /** Empty string ⇒ re-resolve the current default on every (re)start (ADR-2). */
  micDevice: string;
  monitorDevice: string;
  pactl?: PactlDevices;
  sampleRate?: number;
  logger?: Logger;
  /** Test seams: run a fake binary instead of `parec`. */
  spawnPath?: string;
  spawnPrefixArgs?: string[];
  restartBackoffMs?: number[];
}

interface StreamState {
  source: AudioSource;
  device: string;
  child: ChildProcessByStdio<null, Readable, Readable> | null;
  bytes: number;
  seq: number;
  restartTimer: NodeJS.Timeout | null;
  stopping: boolean;
  pending: Buffer;
  restartAttempt: number;
}

const BYTES_PER_MS = 32; // 16 000 samples/s × 2 bytes ÷ 1000 (ADR-3)

/**
 * Supervises two `parec` processes (mic + system monitor). Frames carry
 * sample-counted, capture-relative timestamps shared across both streams.
 * Implements AudioCapturePort.
 */
export class ParecCapture implements AudioCapturePort {
  private readonly emitter = new EventEmitter();
  private readonly streams = new Map<AudioSource, StreamState>();
  private readonly pactl: PactlDevices;
  private readonly backoff: number[];
  private anchorNs: bigint | null = null;

  constructor(private readonly opts: ParecCaptureOptions) {
    this.pactl = opts.pactl ?? new PactlDevices();
    this.backoff = opts.restartBackoffMs ?? [1_000, 2_000, 5_000, 10_000];
  }

  onFrame(listener: (frame: AudioFrame) => void): () => void {
    this.emitter.on("frame", listener);
    return () => this.emitter.off("frame", listener);
  }

  async start(): Promise<void> {
    this.anchorNs = process.hrtime.bigint();
    this.streams.set("mic", this.makeState("mic", this.opts.micDevice));
    this.streams.set("sys", this.makeState("sys", this.opts.monitorDevice));
    for (const state of this.streams.values()) await this.launch(state);
  }

  async stop(): Promise<void> {
    for (const state of this.streams.values()) {
      state.stopping = true;
      if (state.restartTimer) clearTimeout(state.restartTimer);
      state.child?.kill("SIGTERM");
      state.child = null;
    }
  }

  private makeState(source: AudioSource, device: string): StreamState {
    return {
      source,
      device,
      child: null,
      bytes: 0,
      seq: 0,
      restartTimer: null,
      stopping: false,
      pending: Buffer.alloc(0),
      restartAttempt: 0,
    };
  }

  private async launch(state: StreamState): Promise<void> {
    if (state.stopping) return;
    const device = await this.resolveDevice(state);
    const args = [
      ...(this.opts.spawnPrefixArgs ?? []),
      `--device=${device}`,
      "--format=s16le",
      `--rate=${this.opts.sampleRate ?? 16_000}`,
      "--channels=1",
      "--latency=100",
    ];
    const child = spawn(this.opts.spawnPath ?? "parec", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    state.child = child;
    state.restartAttempt = 0; // reset on successful launch
    this.opts.logger?.debug({ source: state.source, device }, "parec started");

    child.stdout.on("data", (chunk: Buffer) => this.consume(state, chunk));
    child.stderr.on("data", (b: Buffer) =>
      this.opts.logger?.trace(
        { source: state.source, stderr: b.toString().trim() },
        "parec stderr",
      ),
    );
    child.on("error", (err) => {
      this.opts.logger?.error(
        { source: state.source, err },
        "parec spawn error",
      );
      this.scheduleRestart(state);
    });
    child.on("exit", (code, signal) => {
      if (state.stopping) return;
      this.opts.logger?.warn(
        { source: state.source, code, signal },
        "parec exited, restarting",
      );
      this.scheduleRestart(state);
    });
  }

  private async resolveDevice(state: StreamState): Promise<string> {
    // Re-resolve defaults on every launch so device switches are picked up (ADR-2)
    if (state.source === "mic") {
      return this.opts.micDevice || (await this.pactl.getDefaultSource());
    }
    return this.opts.monitorDevice || (await this.pactl.monitorOfDefaultSink());
  }

  private scheduleRestart(state: StreamState): void {
    if (state.stopping || state.restartTimer) return;
    const attempt = Math.min(state.restartAttempt, this.backoff.length - 1);
    const delay = this.backoff[attempt] ?? 10_000;
    state.restartAttempt++;
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      void this.launch(state).catch((err) =>
        this.opts.logger?.error(
          { source: state.source, err },
          "parec relaunch failed",
        ),
      );
    }, delay);
  }

  private consume(state: StreamState, chunk: Buffer): void {
    let data = state.pending.length
      ? Buffer.concat([state.pending, chunk])
      : chunk;
    const aligned = data.length - (data.length % 2); // never split an s16 sample
    if (aligned === 0) {
      state.pending = data;
      return;
    }
    const pcm = data.subarray(0, aligned);
    state.pending = data.subarray(aligned);
    const startMs = Math.floor(state.bytes / BYTES_PER_MS);
    state.bytes += pcm.length;
    const frame: AudioFrame = {
      source: state.source,
      pcm,
      seq: state.seq++,
      startMs,
    };
    this.emitter.emit("frame", frame);
  }
}
