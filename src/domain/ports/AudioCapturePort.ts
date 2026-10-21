export type AudioSource = "mic" | "sys";

/** Raw PCM frame: s16le, mono, 16 kHz. startMs is capture-relative (ADR-3). */
export interface AudioFrame {
  source: AudioSource;
  pcm: Buffer;
  seq: number;
  startMs: number;
}

export interface AudioCapturePort {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Subscribe to frames; returns an unsubscribe function. */
  onFrame(listener: (frame: AudioFrame) => void): () => void;
}
