import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildSocketServer } from "../../../src/interfaces/socket/socketServer.js";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

function makeApp() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-sock-"));
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture: new FakeCapture(),
    repository: new FakeMeetingRepository(),
    transcriber: new FakeTranscriber(),
    autoSummarize: false,
  });
  app = buildSocketServer(daemon);
  return { app, daemon };
}

describe("socket API", () => {
  it("POST /start then GET /status shows recording", async () => {
    const { app } = makeApp();
    const start = await app.inject({
      method: "POST",
      url: "/start",
      payload: { title: "Sync" },
    });
    expect(start.statusCode).toBe(200);
    expect(JSON.parse(start.body)).toMatchObject({
      action: "started",
      title: "Sync",
    });

    const status = await app.inject({ method: "GET", url: "/status" });
    const body = JSON.parse(status.body);
    expect(body.state).toBe("recording");
    expect(body.meeting.title).toBe("Sync");
  });

  it("POST /toggle flips recording on and off", async () => {
    const { app } = makeApp();
    const a = JSON.parse(
      (await app.inject({ method: "POST", url: "/toggle" })).body,
    );
    expect(a.action).toBe("started");
    const b = JSON.parse(
      (await app.inject({ method: "POST", url: "/toggle" })).body,
    );
    expect(b.action).toBe("stopped");
  });

  it("POST /stop while idle returns 409", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "POST", url: "/stop" });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error.code).toBe("CONFLICT");
  });

  it("GET /meetings lists and GET /meetings/:id returns detail with segments", async () => {
    const { app } = makeApp();
    await app.inject({
      method: "POST",
      url: "/start",
      payload: { title: "One" },
    });
    await app.inject({ method: "POST", url: "/stop" });
    const list = JSON.parse(
      (await app.inject({ method: "GET", url: "/meetings" })).body,
    );
    expect(list.meetings.length).toBe(1);
    const id = list.meetings[0].id;
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/meetings/${id}` })).body,
    );
    expect(detail.meeting.id).toBe(id);
    expect(Array.isArray(detail.segments)).toBe(true);
  });

  it("GET /meetings/:id/unknown returns 404", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/meetings/ghost" });
    expect(res.statusCode).toBe(404);
  });
});
