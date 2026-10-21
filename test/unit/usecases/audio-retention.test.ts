import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyAudioRetention } from "../../../src/infrastructure/audio/AudioRetention.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";

describe("audio retention", () => {
  it("keeps everything with deleteAudioAfter=never", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret-"));
    const audioDir = join(dir, "m1");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    const repo = new FakeMeetingRepository();
    const m = await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir,
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    const removed = await applyAudioRetention(repo, "never", 0);
    expect(removed).toHaveLength(0);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(true);
  });

  it("deletes wav files of completed meetings with after_transcription", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret2-"));
    const audioDir = join(dir, "m2");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    writeFileSync(join(audioDir, "sys.wav"), "x");
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m2",
      title: "T",
      startedAt: new Date(),
      audioDir,
    });
    await repo.setMeetingStatus("m2", "completed", new Date());
    const removed = await applyAudioRetention(repo, "after_transcription", 0);
    expect(removed).toEqual(["m2"]);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(false);
  });

  it("deletes meetings older than days:N", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret3-"));
    const audioDir = join(dir, "m3");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m3",
      title: "Old",
      startedAt: new Date("2026-01-01T00:00:00Z"),
      audioDir,
    });
    await repo.setMeetingStatus(
      "m3",
      "completed",
      new Date("2026-01-01T01:00:00Z"),
    );
    const removed = await applyAudioRetention(repo, "days:7", 0);
    expect(removed).toEqual(["m3"]);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(false);
  });
});
