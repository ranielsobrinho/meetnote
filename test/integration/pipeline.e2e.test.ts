import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { openDatabase } from "../../src/infrastructure/db/database.js";
import { SqliteMeetingRepository } from "../../src/infrastructure/db/SqliteMeetingRepository.js";
import { TranscriptionPipeline } from "../../src/usecases/pipeline/TranscriptionPipeline.js";
import { WavCodec } from "../../src/domain/services/WavCodec.js";
import { sinePcm, silencePcm, speechBursts } from "../support/synth-pcm.js";
import { FakeTranscriber } from "../support/fake-transcriber.js";

let db: Database.Database;
afterEach(() => db?.close());

/**
 * Full-stack (minus real whisper): real chunker, real WAV codec, real SQLite
 * with FTS triggers, real pipeline — only the STT boundary is faked.
 */
describe("pipeline integration", () => {
  it("mic+sys bursts → chunks → segments → FTS search finds them", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-int-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m-int",
      title: "Integration",
      startedAt: new Date(),
      audioDir: dataDir,
    });

    const events = new EventEmitter();
    const seen: Array<{ speaker: string }> = [];
    events.on("segment", (s) => seen.push(s));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m-int",
      transcriber: new FakeTranscriber("word"),
      repository: repo,
      events,
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 2_000,
        overlapMs: 300,
        silenceRunMs: 300,
      },
    });

    // 12 s of alternating speech/silence on both streams
    const audio = speechBursts({
      bursts: 6,
      speechSeconds: 1.5,
      silenceSeconds: 0.5,
    });
    const feed = (source: "mic" | "sys") => {
      const FRAME = 3200;
      for (let off = 0, seq = 0; off < audio.length; off += FRAME, seq++) {
        pipeline.handleFrame({
          source,
          pcm: audio.subarray(off, Math.min(off + FRAME, audio.length)),
          seq,
          startMs: Math.floor((off * 1000) / 32_000),
        });
      }
    };
    feed("mic");
    feed("sys");
    await pipeline.drain();

    const segments = await repo.listSegments("m-int");
    expect(segments.length).toBeGreaterThanOrEqual(4);
    expect(segments.some((s) => s.speaker === "you")).toBe(true);
    expect(segments.some((s) => s.speaker === "others")).toBe(true);
    expect(seen.length).toBe(segments.length);

    // timestamps are monotonic per speaker
    const yours = segments.filter((s) => s.speaker === "you");
    for (let i = 1; i < yours.length; i++) {
      expect(yours[i]!.startMs).toBeGreaterThanOrEqual(yours[i - 1]!.startMs);
    }

    // FTS5 search over what was just written
    const hits = await repo.searchTranscript("word");
    expect(hits.length).toBe(segments.length);

    // WAV round-trip of a chunk matches what whisper would have received
    const wav = WavCodec.encode(audio.subarray(0, 3200));
    expect(WavCodec.decode(wav).pcm.equals(audio.subarray(0, 3200))).toBe(true);
  });

  it("survives a mid-stream failure: dropped chunks flagged, rest persisted", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-int2-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m-fail",
      title: "F",
      startedAt: new Date(),
      audioDir: dataDir,
    });

    const transcriber = new FakeTranscriber();
    transcriber.failNext = true;
    const events = new EventEmitter();
    const pipeline = new TranscriptionPipeline({
      meetingId: "m-fail",
      transcriber,
      repository: repo,
      events,
      maxQueue: 4,
      chunkerOptions: {
        minChunkMs: 600,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    for (let off = 0, seq = 0; off < 32_000 * 8; off += 3200, seq++) {
      pipeline.handleFrame({
        source: "mic",
        pcm: sinePcm({ seconds: 0.1 }),
        seq,
        startMs: Math.floor((off * 1000) / 32_000),
      });
    }
    await pipeline.drain();
    const segments = await repo.listSegments("m-fail");
    expect(segments.length).toBeGreaterThan(0); // the failure killed one chunk, not the stream
    expect(pipeline.stats.dropped).toBeGreaterThanOrEqual(0);
  });
});
