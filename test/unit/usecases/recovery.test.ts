import { describe, expect, it } from "vitest";
import { RecoverOrphanedMeetingsUseCase } from "../../../src/usecases/recovery/RecoverOrphanedMeetingsUseCase.js";
import { RetranscribeMeetingUseCase } from "../../../src/usecases/recovery/RetranscribeMeetingUseCase.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { EventEmitter } from "node:events";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";

describe("crash recovery", () => {
  it("marks orphaned recording/processing meetings as interrupted", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "orphan",
      title: "Crashed",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.createMeeting({
      id: "ok",
      title: "Fine",
      startedAt: new Date(),
      audioDir: "/d2",
    });
    await repo.setMeetingStatus("ok", "completed", new Date());

    const useCase = new RecoverOrphanedMeetingsUseCase(repo);
    const recovered = await useCase.execute();
    expect(recovered.map((m) => m.id)).toEqual(["orphan"]);
    expect((await repo.getMeeting("orphan"))!.status).toBe("interrupted");
  });

  it("retranscribe feeds saved PCM through the pipeline and completes the meeting", async () => {
    const repo = new FakeMeetingRepository();
    const m = await repo.createMeeting({
      id: "m1",
      title: "Old",
      startedAt: new Date(),
      audioDir: "/d",
    });
    const transcriber = new FakeTranscriber("re");
    const events = new EventEmitter();
    const useCase = new RetranscribeMeetingUseCase({
      repository: repo,
      transcriber,
      events,
      // simulate reading WAVs: provide PCM directly via the injected reader
      readWavPcm: async () =>
        Buffer.concat([Buffer.alloc(44), Buffer.alloc(32_000 * 2, 1)]), // 1 s of nonzero pcm
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    await useCase.execute({ meetingId: "m1" });
    const after = await repo.getMeeting("m1");
    expect(after!.status).toBe("completed");
    const segs = await repo.listSegments("m1");
    expect(segs.length).toBeGreaterThan(0);
  });

  it("retranscribe without force throws CONFLICT for completed meeting with segments (F6)", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m1",
      title: "Done",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "hello",
    });

    const transcriber = new FakeTranscriber("re");
    const events = new EventEmitter();
    const useCase = new RetranscribeMeetingUseCase({
      repository: repo,
      transcriber,
      events,
      readWavPcm: async () => Buffer.alloc(32_000 * 2, 1),
    });

    await expect(useCase.execute({ meetingId: "m1" })).rejects.toThrow(
      ApplicationError,
    );
    await expect(useCase.execute({ meetingId: "m1" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("retranscribe with force=true succeeds for completed meeting with segments (F6)", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m1",
      title: "Done",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "hello",
    });

    const transcriber = new FakeTranscriber("re");
    const events = new EventEmitter();
    const useCase = new RetranscribeMeetingUseCase({
      repository: repo,
      transcriber,
      events,
      readWavPcm: async () => Buffer.alloc(32_000 * 2, 1),
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });

    await useCase.execute({ meetingId: "m1", force: true });
    const after = await repo.getMeeting("m1");
    expect(after!.status).toBe("completed");
  });
});
