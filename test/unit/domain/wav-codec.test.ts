import { describe, expect, it } from "vitest";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";

describe("WavCodec", () => {
  it("encodes a valid 44-byte-header WAV that decodes back to the same PCM", () => {
    const pcm = sinePcm({ seconds: 0.1, freq: 440 }); // 3200 bytes @16k mono
    const wav = WavCodec.encode(pcm, 16_000, 1);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.subarray(12, 16).toString("ascii")).toBe("fmt ");
    expect(wav.subarray(36, 40).toString("ascii")).toBe("data");
    const dataLen = wav.readUInt32LE(40);
    expect(dataLen).toBe(pcm.length);
    expect(wav.length).toBe(44 + pcm.length);
    const decoded = WavCodec.decode(wav);
    expect(decoded.sampleRate).toBe(16_000);
    expect(decoded.channels).toBe(1);
    expect(decoded.pcm.equals(pcm)).toBe(true);
  });

  it("skips unknown chunks before data when decoding", () => {
    const pcm = sinePcm({ seconds: 0.05 });
    const wav = WavCodec.encode(pcm);
    // splice a LIST chunk after fmt (before data)
    const listChunk = Buffer.alloc(8 + 4);
    listChunk.write("LIST", 0, "ascii");
    listChunk.writeUInt32LE(4, 4);
    listChunk.write("INFO", 8, "ascii");
    const patched = Buffer.concat([
      wav.subarray(0, 36),
      listChunk,
      wav.subarray(36),
    ]);
    patched.writeUInt32LE(patched.length - 8, 4); // fix RIFF size
    const decoded = WavCodec.decode(patched);
    expect(decoded.pcm.equals(pcm)).toBe(true);
  });

  it("throws on non-RIFF input", () => {
    expect(() =>
      WavCodec.decode(Buffer.from("not a wav file at all....")),
    ).toThrow(/RIFF/);
  });
});
