import { AudioSource } from "../ports/AudioCapturePort.js";

export interface AudioChunk {
  pcm: Buffer;
  startMs: number;
  endMs: number;
  source: AudioSource;
}

export interface ChunkerOptions {
  minChunkMs?: number; // default 5_000
  maxChunkMs?: number; // default 10_000
  overlapMs?: number; // default 500
  silenceRunMs?: number; // default 400
  silenceRms?: number; // default 400
  minRemainderMs?: number; // flush(): drop tails shorter than this (default 1_000)
  source?: AudioSource;
}

const FRAME_MS = 100;
const SAMPLE_RATE = 16_000;
const BYTES_PER_FRAME = (SAMPLE_RATE * 2 * FRAME_MS) / 1_000; // 3200

function frameRms(pcm: Buffer): number {
  let sum = 0;
  const n = pcm.length >> 1;
  if (n === 0) return 0;
  for (let i = 0; i < n; i++) {
    const s = pcm.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/**
 * Energy-based VAD chunker: accumulates PCM and emits 5–10 s windows cut at
 * silence boundaries with a small overlap (ADR-5). Pure and deterministic —
 * timestamps come from the caller (sample-counted clock, ADR-3).
 */
export class PcmChunker {
  private readonly minChunkMs: number;
  private readonly maxChunkMs: number;
  private readonly overlapMs: number;
  private readonly silenceRunMs: number;
  private readonly silenceRms: number;
  private readonly minRemainderMs: number;
  private readonly source: AudioSource;

  private window: Buffer[] = [];
  private windowStartMs = 0;
  private windowHasData = false;
  private windowMs = 0;
  private silentRunMs = 0;

  constructor(opts: ChunkerOptions = {}) {
    this.minChunkMs = opts.minChunkMs ?? 5_000;
    this.maxChunkMs = opts.maxChunkMs ?? 10_000;
    this.overlapMs = opts.overlapMs ?? 500;
    this.silenceRunMs = opts.silenceRunMs ?? 400;
    this.silenceRms = opts.silenceRms ?? 400;
    this.minRemainderMs = opts.minRemainderMs ?? 1_000;
    this.source = opts.source ?? "mic";
  }

  push(pcm: Buffer, startMs: number): AudioChunk[] {
    if (!this.windowHasData) {
      this.windowStartMs = startMs;
      this.windowHasData = true;
    }
    const out: AudioChunk[] = [];
    let offset = 0;
    // Process in FRAME_MS units for energy detection
    while (offset + BYTES_PER_FRAME <= pcm.length) {
      const frame = pcm.subarray(offset, offset + BYTES_PER_FRAME);
      const cut = this.absorb(frame, startMs + (offset * 1000) / 32 / 1000);
      offset += BYTES_PER_FRAME;
      if (cut) out.push(cut);
    }
    if (offset < pcm.length) {
      const rest = pcm.subarray(offset);
      const cut = this.absorb(rest, startMs + (offset * 1000) / 32 / 1000);
      if (cut) out.push(cut);
    }
    return out;
  }

  private absorb(frame: Buffer, frameStartMs: number): AudioChunk | null {
    this.window.push(frame);
    this.windowMs = frameStartMs + frameMsOf(frame) - this.windowStartMs;
    const rms = frameRms(frame);
    if (rms < this.silenceRms) {
      this.silentRunMs += frameMsOf(frame);
    } else {
      this.silentRunMs = 0;
    }
    const silenceCut =
      this.windowMs >= this.minChunkMs && this.silentRunMs >= this.silenceRunMs;
    const forceCut = this.windowMs >= this.maxChunkMs;
    if (silenceCut || forceCut) return this.cut();
    return null;
  }

  private cut(): AudioChunk {
    const pcm = Buffer.concat(this.window);
    const endMs = this.windowStartMs + this.windowMs;
    const chunk: AudioChunk = {
      pcm,
      startMs: this.windowStartMs,
      endMs,
      source: this.source,
    };
    // seed next window with the trailing overlapMs for whisper context;
    // OverlapDeduper removes the duplicated words later (ADR-7)
    const overlapBytes = Math.min(
      pcm.length,
      Math.round((this.overlapMs / 1000) * SAMPLE_RATE) * 2,
    );
    this.window =
      overlapBytes > 0 ? [pcm.subarray(pcm.length - overlapBytes)] : [];
    this.windowStartMs = endMs - this.overlapMs;
    this.windowMs = this.overlapMs;
    this.silentRunMs = this.silentRunMs; // silence at the boundary may continue into overlap
    return chunk;
  }

  flush(): AudioChunk[] {
    if (!this.windowHasData || this.windowMs < this.minRemainderMs) {
      this.reset();
      return [];
    }
    const chunk: AudioChunk = {
      pcm: Buffer.concat(this.window),
      startMs: this.windowStartMs,
      endMs: this.windowStartMs + this.windowMs,
      source: this.source,
    };
    this.reset();
    return [chunk];
  }

  private reset(): void {
    this.window = [];
    this.windowHasData = false;
    this.windowMs = 0;
    this.silentRunMs = 0;
  }
}

function frameMsOf(frame: Buffer): number {
  return Math.round((frame.length / 32_000) * 1_000); // bytes → ms at 32 000 B/s
}
