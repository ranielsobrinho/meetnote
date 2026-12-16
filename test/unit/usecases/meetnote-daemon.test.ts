import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { FakeSummarizer } from "../../support/fake-summarizer.js";
import { sinePcm } from "../../support/synth-pcm.js";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";

function makeDaemon() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-daemon-"));
  const capture = new FakeCapture();
  const repository = new FakeMeetingRepository();
  const transcriber = new FakeTranscriber();
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture,
    repository,
    transcriber,
    chunkerOptions: {
      minChunkMs: 500,
      maxChunkMs: 800,
      overlapMs: 0,
      silenceRunMs: 10_000,
    },
    autoSummarize: false,
  });
  return { daemon, capture, repository, transcriber };
}

describe("MeetnoteDaemon", () => {
  it("auto-summarizes in the configured language", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-daemon-"));
    const summarizer = new FakeSummarizer();
    const daemon = new MeetnoteDaemon({
      dataDir,
      capture: new FakeCapture(),
      repository: new FakeMeetingRepository(),
      transcriber: new FakeTranscriber(),
      summarizer,
      summaryLanguage: "pt",
      autoSummarize: true,
    });
    const summaryDone = new Promise<void>((resolve) =>
      daemon.events.once("summary_done", resolve),
    );

    await daemon.start("Portuguese summary");
    await daemon.stop();
    await summaryDone;

    expect(summarizer.prompts[0]).toContain("## Resumo");
  });

  it("starts, records, stops and completes a meeting", async () => {
    const { daemon, capture, repository } = makeDaemon();
    expect((await daemon.getStatus()).state).toBe("idle");

    const meeting = await daemon.start("Standup");
    expect(meeting.status).toBe("recording");
    expect(capture.started).toBe(true);
    expect((await daemon.getStatus()).state).toBe("recording");
    expect((await daemon.getStatus()).meeting?.id).toBe(meeting.id);

    // feed some audio
    const pcm = sinePcm({ seconds: 1 });
    capture.emitFrame({
      source: "mic",
      pcm: pcm.subarray(0, 3200),
      seq: 0,
      startMs: 0,
    });
    capture.emitFrame({
      source: "mic",
      pcm: pcm.subarray(3200),
      seq: 1,
      startMs: 100,
    });

    const stopped = await daemon.stop();
    expect(capture.started).toBe(false);
    expect(stopped.status).toBe("completed");
    expect((await daemon.getStatus()).state).toBe("idle");
    const stored = await repository.getMeeting(meeting.id);
    expect(stored!.status).toBe("completed");
    expect(stored!.endedAt).not.toBeNull();
  });

  it("rejects start while already recording", async () => {
    const { daemon } = makeDaemon();
    await daemon.start();
    await expect(daemon.start()).rejects.toThrow(ApplicationError);
    expect((await daemon.start().catch((e) => e)).code).toBe("CONFLICT");
  });

  it("toggle starts when idle and stops when recording", async () => {
    const { daemon } = makeDaemon();
    const first = await daemon.toggle();
    expect(first.action).toBe("started");
    const second = await daemon.toggle();
    expect(second.action).toBe("stopped");
    expect(second.meeting.status).toBe("completed");
  });

  it("rejects stop when idle", async () => {
    const { daemon } = makeDaemon();
    await expect(daemon.stop()).rejects.toThrow(/idle/);
  });

  it("emits status events on transitions", async () => {
    const { daemon } = makeDaemon();
    const states: string[] = [];
    daemon.events.on("status", (s) => states.push(s.state));
    await daemon.start();
    await daemon.stop();
    expect(states).toEqual(["recording", "processing", "idle"]);
  });

  it("shutdown stops an active recording safely", async () => {
    const { daemon, capture } = makeDaemon();
    await daemon.start();
    await daemon.shutdown();
    expect(capture.started).toBe(false);
    expect((await daemon.getStatus()).state).toBe("idle");
  });

  it("leaves no orphan meeting row when capture.start() fails (F3)", async () => {
    const { daemon, capture, repository } = makeDaemon();
    capture.setFailStart(true);
    await expect(daemon.start("Test")).rejects.toThrow("capture start failed");
    expect((await daemon.getStatus()).state).toBe("idle");
    const meetings = await repository.listMeetings();
    expect(meetings).toHaveLength(0);
  });

  it("full start→stop cycle leaves row completed with ended_at set (F3)", async () => {
    const { daemon, capture, repository } = makeDaemon();
    const meeting = await daemon.start("Cycle Test");
    const pcm = sinePcm({ seconds: 0.1 });
    capture.emitFrame({
      source: "mic",
      pcm: pcm.subarray(0, 3200),
      seq: 0,
      startMs: 0,
    });
    const stopped = await daemon.stop();
    expect(stopped.status).toBe("completed");
    expect(stopped.endedAt).not.toBeNull();
    const stored = await repository.getMeeting(meeting.id);
    expect(stored!.status).toBe("completed");
    expect(stored!.endedAt).not.toBeNull();
  });

  it("concurrent start calls: one succeeds, one rejects CONFLICT, exactly one meeting row (F7)", async () => {
    const { daemon, repository } = makeDaemon();
    const [result1, result2] = await Promise.allSettled([
      daemon.start("First"),
      daemon.start("Second"),
    ]);
    const succeeded =
      result1.status === "fulfilled" ? result1.value : result2.value;
    const failed =
      result1.status === "rejected" ? result1.reason : result2.reason;
    expect(succeeded).toBeDefined();
    expect(failed).toBeInstanceOf(ApplicationError);
    expect(failed.code).toBe("CONFLICT");
    const meetings = await repository.listMeetings();
    expect(meetings).toHaveLength(1);
  });

  it("degraded flag cleared on recovered event (F8)", async () => {
    const { daemon } = makeDaemon();
    await daemon.start("Test");
    // Emit degraded event
    daemon.events.emit("degraded", { meetingId: "test" });
    expect((await daemon.getStatus()).degraded).toBe(true);
    // Emit recovered event
    daemon.events.emit("recovered");
    expect((await daemon.getStatus()).degraded).toBe(false);
    await daemon.stop();
  });
});
