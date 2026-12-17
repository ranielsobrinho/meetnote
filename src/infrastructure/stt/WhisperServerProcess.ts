import { spawn, type ChildProcess } from "node:child_process";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import {
  TranscriberPort,
  TranscriptResult,
} from "../../domain/ports/TranscriberPort.js";
import type { Logger } from "pino";

export interface WhisperServerOptions {
  binary: string;
  modelPath: string;
  host: string;
  port: number;
  threads?: number;
  language?: string; // 'en' | 'auto'
  healthPath?: string; // default '/'
  spawnImpl?: typeof spawn;
  healthIntervalMs?: number; // default 250
  retryDelaysMs?: number[]; // default [1000, 2000, 5000, 10000]
  logger?: Logger;
}

interface WhisperVerboseJson {
  text?: string;
  language?: string;
  segments?: Array<{
    text: string;
    start: number;
    end: number;
    no_speech_prob?: number;
  }>;
}

/**
 * Manages a whisper-server sidecar: spawn, health-check, restart with backoff,
 * and a serialized /inference client (ADR-6). Implements TranscriberPort.
 */
export class WhisperServerProcess implements TranscriberPort {
  private child: ChildProcess | null = null;
  private ready: Promise<void> | null = null;
  private stopped = false;
  private readonly spawnImpl: typeof spawn;
  private readonly healthPath: string;
  private readonly healthIntervalMs: number;
  private readonly retryDelaysMs: number[];

  constructor(private readonly opts: WhisperServerOptions) {
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.healthPath = opts.healthPath ?? "/";
    this.healthIntervalMs = opts.healthIntervalMs ?? 250;
    this.retryDelaysMs = opts.retryDelaysMs ?? [1_000, 2_000, 5_000, 10_000];
  }

  /** Spawn the sidecar and wait until its health endpoint answers. */
  async start(): Promise<void> {
    this.stopped = false;
    if (await this.healthy()) return;
    this.spawnChild();
    await this.waitHealthy();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.child?.kill("SIGTERM");
    this.child = null;
    this.ready = null;
  }

  async transcribe(wav: Buffer, language?: string): Promise<TranscriptResult> {
    await this.ensureReady();
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
      "chunk.wav",
    );
    form.append("response_format", "verbose_json");
    form.append("temperature", "0.0");
    if (language) form.append("language", language);
    const res = await fetch(
      `http://${this.opts.host}:${this.opts.port}/inference`,
      {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(120_000),
      },
    );
    if (!res.ok) {
      throw new ApplicationError(
        `whisper-server /inference failed: HTTP ${res.status}`,
        "UNAVAILABLE",
      );
    }
    const body = (await res.json()) as WhisperVerboseJson;
    return {
      language: body.language ?? this.opts.language ?? "auto",
      parts: (body.segments ?? []).map((s) => ({
        text: s.text.trim(),
        startMs: Math.round(s.start * 1_000),
        endMs: Math.round(s.end * 1_000),
        noSpeechProb: s.no_speech_prob ?? 0,
      })),
    };
  }

  private async ensureReady(): Promise<void> {
    if (await this.healthy()) return;
    this.ready ??= this.start().finally(() => {
      this.ready = null;
    });
    await this.ready;
  }

  private spawnChild(): void {
    const args = [
      "-m",
      this.opts.modelPath,
      "--host",
      this.opts.host,
      "--port",
      String(this.opts.port),
      "-l",
      this.opts.language ?? "en",
      "-sns",
    ];
    if (this.opts.threads) args.push("-t", String(this.opts.threads));
    this.opts.logger?.info({ args }, "spawning whisper-server");
    const child = this.spawnImpl(this.opts.binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (b: Buffer) =>
      this.opts.logger?.trace({ out: b.toString().trim() }, "whisper-server"),
    );
    child.stderr?.on("data", (b: Buffer) =>
      this.opts.logger?.debug({ err: b.toString().trim() }, "whisper-server"),
    );
    child.on("error", (err) => {
      this.opts.logger?.error({ err }, "whisper-server spawn error");
      this.child = null;
      if (!this.stopped) {
        void this.restartWithBackoff();
      }
    });
    child.on("exit", () => {
      this.child = null;
      if (!this.stopped) {
        this.opts.logger?.warn("whisper-server exited unexpectedly");
        void this.restartWithBackoff();
      }
    });
    this.child = child;
  }

  private async restartWithBackoff(): Promise<void> {
    for (const delay of this.retryDelaysMs) {
      if (this.stopped) return;
      await sleep(delay);
      if (this.stopped) return;
      try {
        await this.start();
        this.opts.logger?.info("whisper-server recovered");
        return;
      } catch {
        this.opts.logger?.warn({ delay }, "whisper-server restart failed");
      }
    }
    this.opts.logger?.error("whisper-server gave up restarting");
  }

  private async waitHealthy(): Promise<void> {
    for (const delay of [this.healthIntervalMs, ...this.retryDelaysMs]) {
      await sleep(delay);
      if (this.stopped)
        throw new ApplicationError(
          "whisper-server start aborted",
          "UNAVAILABLE",
        );
      if (await this.healthy()) return;
    }
    throw new ApplicationError(
      `whisper-server not healthy on port ${this.opts.port}`,
      "UNAVAILABLE",
    );
  }

  private async healthy(): Promise<boolean> {
    try {
      const res = await fetch(
        `http://${this.opts.host}:${this.opts.port}${this.healthPath}`,
        { method: "GET", signal: AbortSignal.timeout(1_500) },
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
