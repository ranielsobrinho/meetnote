import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { openDatabase } from "../../src/infrastructure/db/database.js";
import { SqliteMeetingRepository } from "../../src/infrastructure/db/SqliteMeetingRepository.js";
import { MeetnoteDaemon } from "../../src/usecases/daemon/MeetnoteDaemon.js";
import { buildSocketServer } from "../../src/interfaces/socket/socketServer.js";
import { buildHttpServer } from "../../src/interfaces/http/server.js";
import { FakeCapture } from "../support/fake-capture.js";
import { FakeTranscriber } from "../support/fake-transcriber.js";
import { FakeSummarizer } from "../support/fake-summarizer.js";
import { sinePcm } from "../support/synth-pcm.js";

let db: Database.Database;
let socketApp: FastifyInstance;
let httpApp: FastifyInstance;
afterEach(async () => {
  await socketApp?.close();
  await httpApp?.close();
  db?.close();
});

/** End-to-end over the real socket+http layers with fake hardware. */
describe("daemon e2e", () => {
  it("start → segments flow → stop → summarize → export, all through the APIs", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-e2e-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repository = new SqliteMeetingRepository(db);
    const capture = new FakeCapture();
    const daemon = new MeetnoteDaemon({
      dataDir,
      capture,
      repository,
      transcriber: new FakeTranscriber(),
      summarizer: new FakeSummarizer(),
      autoSummarize: false,
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    socketApp = buildSocketServer(daemon, false);
    httpApp = await buildHttpServer(daemon, repository, {
      model: "llama3.1:8b",
      audioStore: { deleteMeetingAudio: async () => {} },
      serveStatic: false,
      logger: false,
      config: {
        dataDir,
        language: "en",
        modelPath: "dummy",
        llmModel: "llama3.1:8b",
        httpPort: 8916,
      },
    });

    // start via the CLI socket API
    const start = await socketApp.inject({
      method: "POST",
      url: "/start",
      payload: { title: "E2E" },
    });
    expect(start.statusCode).toBe(200);
    const meetingId = JSON.parse(start.body).id as string;

    // feed audio through the (fake) capture
    const pcm = sinePcm({ seconds: 2 });
    for (let off = 0, seq = 0; off < pcm.length; off += 3200, seq++) {
      capture.emitFrame({
        source: "mic",
        pcm: pcm.subarray(off, off + 3200),
        seq,
        startMs: Math.floor((off * 1000) / 32_000),
      });
    }

    // stop
    const stop = await socketApp.inject({ method: "POST", url: "/stop" });
    expect(stop.statusCode).toBe(200);

    // summarize via the HTTP API
    const sum = await httpApp.inject({
      method: "POST",
      url: `/api/meetings/${meetingId}/summarize`,
      payload: {},
    });
    expect(sum.statusCode).toBe(200);

    // detail + export via HTTP
    const detail = await httpApp.inject({
      method: "GET",
      url: `/api/meetings/${meetingId}`,
    });
    expect(JSON.parse(detail.body).meeting.status).toBe("completed");
    expect(JSON.parse(detail.body).summaries).toHaveLength(1);

    const md = await httpApp.inject({
      method: "GET",
      url: `/api/meetings/${meetingId}/export?format=md`,
    });
    expect(md.body).toContain("# E2E");

    // status back to idle on the socket API
    const status = await socketApp.inject({ method: "GET", url: "/status" });
    expect(JSON.parse(status.body).state).toBe("idle");
  });
});
