import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { TranscriptionPipeline } from "../../../src/usecases/pipeline/TranscriptionPipeline.js";
import { AudioFrame } from "../../../src/domain/ports/AudioCapturePort.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { sinePcm, silencePcm } from "../../support/synth-pcm.js";

function framesOf(source: "mic" | "sys", pcm: Buffer): AudioFrame[] {
  const frames: AudioFrame[] = [];
  const FRAME = 3200;
  for (let off = 0, seq = 0; off < pcm.length; off += FRAME, seq++) {
    frames.push({
      source,
      pcm: pcm.subarray(off, Math.min(off + FRAME, pcm.length)),
      seq,
      startMs: Math.floor((off * 1000) / 32_000),
    });
  }
  return frames;
}

describe("TranscriptionPipeline", () => {
  it("transcribes both sources tagged with speaker and absolute timestamps", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m1",
    });
    const transcriber = new FakeTranscriber();
    const events = new EventEmitter();
    const segments: Array<{ speaker: string; startMs: number; text: string }> =
      [];
    events.on("segment", (s) => segments.push(s));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m1",
      transcriber,
      repository: repo,
      events,
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 2_000,
        overlapMs: 200,
        silenceRunMs: 200,
      },
    });

    const audio = Buffer.concat([sinePcm({ seconds: 1.5 }), silencePcm(0.5)]);
    for (const f of framesOf("mic", audio)) pipeline.handleFrame(f);
    for (const f of framesOf("sys", audio)) pipeline.handleFrame(f);
    await pipeline.drain();

    const stored = await repo.listSegments("m1");
    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(stored.some((s) => s.speaker === "you")).toBe(true);
    expect(stored.some((s) => s.speaker === "others")).toBe(true);
    for (const s of stored) expect(s.startMs).toBeGreaterThanOrEqual(0);
    expect(segments.length).toBe(stored.length);
    expect(transcriber.calls).toBeGreaterThanOrEqual(2);
  });

  it("drops hallucination-only chunks", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m2",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m2",
    });
    const transcriber = {
      async transcribe() {
        return {
          language: "en",
          parts: [
            { text: "Thank you.", startMs: 0, endMs: 100, noSpeechProb: 0.1 },
          ],
        };
      },
    };
    const pipeline = new TranscriptionPipeline({
      meetingId: "m2",
      transcriber,
      repository: repo,
      events: new EventEmitter(),
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 1_500,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    for (const f of framesOf("mic", sinePcm({ seconds: 3 })))
      pipeline.handleFrame(f);
    await pipeline.drain();
    expect((await repo.listSegments("m2")).length).toBe(0);
  });

  it("marks degraded when the queue overflows and drops oldest chunks", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m3",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m3",
    });
    const transcriber = new FakeTranscriber();
    transcriber.delayMs = 30;
    const events = new EventEmitter();
    let degraded = false;
    let recovered = false;
    events.on("degraded", () => (degraded = true));
    events.on("recovered", () => (recovered = true));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m3",
      transcriber,
      repository: repo,
      events,
      maxQueue: 2,
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 600,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    // ~30 chunks of 600 ms each, transcriber slow → queue must overflow
    for (const f of framesOf("mic", sinePcm({ seconds: 20 })))
      pipeline.handleFrame(f);
    await pipeline.drain();
    expect(pipeline.stats.dropped).toBeGreaterThan(0);
    expect(degraded).toBe(true);
    // after drain, queue empties → recovered should fire
    expect(recovered).toBe(true);
  });
});
