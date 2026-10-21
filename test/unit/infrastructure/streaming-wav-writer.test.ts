import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StreamingWavWriter } from "../../../src/infrastructure/audio/StreamingWavWriter.js";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";

describe("StreamingWavWriter", () => {
  it("produces a playable WAV after close, with patched sizes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-wav-"));
    const file = join(dir, "out.wav");
    const writer = new StreamingWavWriter(file, {
      sampleRate: 16_000,
      patchIntervalMs: 0,
    });
    await writer.open();
    const chunkA = sinePcm({ seconds: 0.2 });
    const chunkB = sinePcm({ seconds: 0.3, freq: 880 });
    await writer.write(chunkA);
    await writer.write(chunkB);
    await writer.close();
    const wav = readFileSync(file);
    const decoded = WavCodec.decode(wav);
    expect(decoded.pcm.length).toBe(chunkA.length + chunkB.length);
    expect(decoded.pcm.subarray(0, chunkA.length).equals(chunkA)).toBe(true);
    expect(statSync(file).size).toBe(44 + chunkA.length + chunkB.length);
  });

  it("keeps a valid (possibly oversized) header while still writing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-wav-"));
    const file = join(dir, "live.wav");
    const writer = new StreamingWavWriter(file, { patchIntervalMs: 5_000 });
    await writer.open();
    await writer.write(sinePcm({ seconds: 0.1 }));
    // mid-recording: header exists with 0xFFFFFFFF placeholders, decode as "unknown size" is still RIFF/WAVE
    const mid = readFileSync(file);
    expect(mid.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(mid.subarray(8, 12).toString("ascii")).toBe("WAVE");
    await writer.close();
  });
});
