import { describe, expect, it } from "vitest";
import {
  PcmChunker,
  AudioChunk,
} from "../../../src/domain/services/PcmChunker.js";
import { silencePcm, sinePcm, speechBursts } from "../../support/synth-pcm.js";

const FRAME_MS = 100;
const BYTES_PER_FRAME = 3200; // 16 kHz mono s16le

/** Feed a buffer as successive 100 ms frames starting at startMs. */
function feed(chunker: PcmChunker, pcm: Buffer, startMs = 0): AudioChunk[] {
  const out: AudioChunk[] = [];
  for (
    let off = 0, t = startMs;
    off < pcm.length;
    off += BYTES_PER_FRAME, t += FRAME_MS
  ) {
    out.push(
      ...chunker.push(
        pcm.subarray(off, Math.min(off + BYTES_PER_FRAME, pcm.length)),
        t,
      ),
    );
  }
  return out;
}

describe("PcmChunker", () => {
  it("cuts at a silence boundary once the minimum window is reached", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 5_000,
      overlapMs: 200,
      silenceRunMs: 200,
    });
    // 1.2 s speech, then 0.5 s silence → one chunk ending at the silence
    const audio = Buffer.concat([
      sinePcm({ seconds: 1.2 }),
      silencePcm(0.5),
      sinePcm({ seconds: 1.2, freq: 660 }),
      silencePcm(0.5),
    ]);
    const chunks = feed(chunker, audio);
    expect(chunks.length).toBe(2);
    const [a, b] = chunks;
    expect(a!.startMs).toBe(0);
    // cut happens within one silence run after minWindow (1200..1700)
    expect(a!.endMs).toBeGreaterThanOrEqual(1_200);
    expect(a!.endMs).toBeLessThanOrEqual(1_700 + FRAME_MS);
    // next window starts with overlap before the previous cut
    expect(b!.startMs).toBe(a!.endMs - 200);
  });

  it("force-cuts at maxChunkMs even mid-speech", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 3_000,
      overlapMs: 200,
      silenceRunMs: 5_000,
    });
    const chunks = feed(chunker, sinePcm({ seconds: 7 }));
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]!.endMs).toBeLessThanOrEqual(3_000 + FRAME_MS);
    // no silence anywhere: force cuts only
    for (const c of chunks)
      expect(c.endMs - c.startMs).toBeLessThanOrEqual(3_000 + FRAME_MS);
  });

  it("does not cut before minChunkMs even with immediate silence", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 5_000,
      overlapMs: 200,
      silenceRunMs: 100,
    });
    const chunks = feed(
      chunker,
      Buffer.concat([silencePcm(0.8), sinePcm({ seconds: 1 })]),
    );
    expect(
      chunks.every((c) => c.endMs >= 1_000 || c === chunks[chunks.length - 1]),
    ).toBe(true);
  });

  it("flush emits the remainder when long enough and drops tiny tails", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 10_000,
      overlapMs: 0,
      silenceRunMs: 10_000,
    });
    feed(chunker, sinePcm({ seconds: 2 }));
    const chunks = chunker.flush();
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.endMs).toBe(2_000);

    const chunker2 = new PcmChunker({
      minChunkMs: 1_000,
      overlapMs: 0,
      silenceRunMs: 10_000,
    });
    feed(chunker2, sinePcm({ seconds: 0.4 }));
    expect(chunker2.flush()).toEqual([]); // below minRemainderMs → dropped
  });

  it("carries overlap bytes into the next window", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 1_000,
      overlapMs: 300,
      silenceRunMs: 10_000,
    });
    const chunks = feed(chunker, sinePcm({ seconds: 3 }));
    expect(chunks.length).toBe(3);
    expect(chunks[1]!.startMs).toBe(chunks[0]!.endMs - 300);
    expect(chunks[2]!.startMs).toBe(chunks[1]!.endMs - 300);
  });
});
