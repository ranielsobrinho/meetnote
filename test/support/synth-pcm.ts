/** Generate deterministic s16le mono PCM of a sine wave (or silence). */
export function sinePcm(opts: {
  seconds: number;
  freq?: number;
  sampleRate?: number;
  amplitude?: number;
}): Buffer {
  const { seconds, freq = 440, sampleRate = 16_000, amplitude = 8000 } = opts;
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const sample = Math.round(
      amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate),
    );
    buf.writeInt16LE(sample, i * 2);
  }
  return buf;
}

export function silencePcm(seconds: number, sampleRate = 16_000): Buffer {
  return Buffer.alloc(Math.round(seconds * sampleRate) * 2);
}

/** Speech-like: bursts of sine separated by silence, for chunker tests. */
export function speechBursts(opts: {
  bursts: number;
  speechSeconds: number;
  silenceSeconds: number;
  freq?: number;
}): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i < opts.bursts; i++) {
    parts.push(
      sinePcm({ seconds: opts.speechSeconds, freq: opts.freq ?? 220 + i * 10 }),
    );
    if (i < opts.bursts - 1) parts.push(silencePcm(opts.silenceSeconds));
  }
  return Buffer.concat(parts);
}
