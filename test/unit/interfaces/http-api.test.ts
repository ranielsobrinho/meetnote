import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildHttpServer } from "../../../src/interfaces/http/server.js";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { FakeSummarizer } from "../../support/fake-summarizer.js";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

async function makeHttp() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-http-"));
  const repository = new FakeMeetingRepository();
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture: new FakeCapture(),
    repository,
    transcriber: new FakeTranscriber(),
    summarizer: new FakeSummarizer(),
    autoSummarize: false,
  });
  app = await buildHttpServer(daemon, repository, {
    model: "llama3.1:8b",
    config: {
      dataDir: "/test/data",
      language: "en",
      modelPath: "/test/model.bin",
      llmModel: "llama3.1:8b",
      httpPort: 8916,
    },
  });
  return { app, daemon, repository };
}

describe("HTTP API for the UI", () => {
  it("GET /api/status mirrors daemon state", async () => {
    const { app } = await makeHttp();
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(JSON.parse(res.body).state).toBe("idle");
  });

  it("GET /api/settings returns config fields", async () => {
    const { app } = await makeHttp();
    const res = await app.inject({ method: "GET", url: "/api/settings" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.config).toEqual({
      dataDir: "/test/data",
      language: "en",
      modelPath: "/test/model.bin",
      llmModel: "llama3.1:8b",
      httpPort: 8916,
    });
  });

  it("POST /api/meetings/:id/summarize streams nothing but saves a summary", async () => {
    const { app, repository } = await makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "hello team",
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/meetings/m1/summarize",
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.summary.content).toContain("Summary");
    expect(body.summary.promptVersion).toBe("v1");
  });

  it("GET /api/meetings/search proxies FTS", async () => {
    const { app, repository } = await makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "quarterly revenue discussion",
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/meetings/search?q=revenue",
    });
    expect(JSON.parse(res.body).hits).toHaveLength(1);
  });

  it("GET /api/theme falls back to a default palette when Omarchy is absent", async () => {
    const { app } = await makeHttp();
    const res = await app.inject({ method: "GET", url: "/api/theme" });
    const theme = JSON.parse(res.body);
    expect(theme.palette.background).toMatch(/^#/);
    expect(theme.source).toBeTruthy();
  });

  it("GET /api/meetings/:id/export?format=md returns markdown", async () => {
    const { app, repository } = await makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "Sync",
      startedAt: new Date("2026-10-21T10:00:00Z"),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "ship it friday",
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/meetings/m1/export?format=md",
    });
    expect(res.headers["content-type"]).toContain("text/markdown");
    expect(res.body).toContain("# Sync");
    expect(res.body).toContain("ship it friday");
  });

  it("POST /api/toggle starts then stops a meeting", async () => {
    const { app } = await makeHttp();
    const start = await app.inject({
      method: "POST",
      url: "/api/toggle",
      payload: {},
    });
    expect(start.statusCode).toBe(200);
    const startBody = JSON.parse(start.body);
    expect(startBody.action).toBe("started");
    const meetingId = startBody.id;

    const stop = await app.inject({
      method: "POST",
      url: "/api/toggle",
      payload: {},
    });
    expect(stop.statusCode).toBe(200);
    const stopBody = JSON.parse(stop.body);
    expect(stopBody.action).toBe("stopped");
    expect(stopBody.id).toBe(meetingId);
    expect(stopBody.status).toBe("completed");
  });
});
