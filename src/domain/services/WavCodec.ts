const HEADER_BYTES = 44;

/** Encode raw s16le PCM into a canonical 44-byte-header WAV. Pure. */
function encode(pcm: Buffer, sampleRate = 16_000, channels = 1): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Decode a WAV into its PCM payload; skips unknown chunks (LIST, fact...). */
function decode(wav: Buffer): {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
} {
  if (wav.length < 44 || wav.subarray(0, 4).toString("ascii") !== "RIFF") {
    throw new Error("not a RIFF/WAVE file");
  }
  let offset = 12;
  let fmt: { sampleRate: number; channels: number } | null = null;
  while (offset + 8 <= wav.length) {
    const id = wav.subarray(offset, offset + 4).toString("ascii");
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      fmt = {
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
      };
      if (wav.readUInt16LE(body) !== 1)
        throw new Error("only PCM WAV is supported");
    } else if (id === "data") {
      if (!fmt) throw new Error("data chunk before fmt chunk");
      return {
        pcm: wav.subarray(body, body + size),
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
      };
    }
    offset = body + size + (size % 2); // chunks are word-aligned
  }
  throw new Error("no data chunk found");
}

export const WavCodec = { encode, decode };
