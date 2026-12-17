import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { SummarizeMeetingUseCase } from "../../../src/usecases/summarize/SummarizeMeetingUseCase.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeSummarizer } from "../../support/fake-summarizer.js";
import { PROMPT_VERSION } from "../../../src/usecases/summarize/prompts.js";

async function seededRepo(
  meetingId: string,
  segmentCount: number,
  msPerSegment = 60_000,
) {
  const repo = new FakeMeetingRepository();
  await repo.createMeeting({
    id: meetingId,
    title: "Review",
    startedAt: new Date("2026-10-21T10:00:00Z"),
    audioDir: "/d",
  });
  for (let i = 0; i < segmentCount; i++) {
    await repo.saveSegment({
      meetingId,
      speaker: i % 2 === 0 ? "you" : "others",
      startMs: i * msPerSegment,
      endMs: (i + 1) * msPerSegment,
      text: `Point number ${i} about the launch plan and hiring.`,
    });
  }
  return repo;
}

describe("SummarizeMeetingUseCase", () => {
  it("single-pass for short meetings: streams deltas, saves versioned summary", async () => {
    const repo = await seededRepo("m1", 3);
    const summarizer = new FakeSummarizer();
    const events = new EventEmitter();
    const deltas: string[] = [];
    events.on("summary_delta", (e) => deltas.push(e.delta));

    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer,
      model: "llama3.1:8b",
      events,
    });
    const summary = await useCase.summarize({ meetingId: "m1" });

    expect(summary.content).toContain("Summary");
    expect(summary.model).toBe("llama3.1:8b");
    expect(summary.promptVersion).toBe(PROMPT_VERSION);
    expect(deltas.length).toBeGreaterThan(0);
    expect(summarizer.prompts).toHaveLength(1);
    expect(summarizer.prompts[0]).toContain("Point number 0");
    expect(summarizer.prompts[0]).toContain("You are a meeting assistant");
    const saved = await repo.listSummaries("m1");
    expect(saved).toHaveLength(1);
  });

  it("map-reduce for long meetings: block prompts then a merge prompt", async () => {
    // 30 segments × 2 min = 60 min → must use blocks
    const repo = await seededRepo("m2", 30, 120_000);
    const summarizer = new FakeSummarizer();
    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer,
      model: "llama3.1:8b",
      events: new EventEmitter(),
    });
    const summary = await useCase.summarize({ meetingId: "m2" });
    // 60 min / 12-min blocks = 5 block prompts + 1 merge
    expect(summarizer.prompts.length).toBe(6);
    expect(summarizer.prompts[5].toLowerCase()).toContain("merge");
    expect(summary.content.length).toBeGreaterThan(0);
  });

  it("uses Portuguese throughout short and long summary prompts when configured", async () => {
    const shortRepo = await seededRepo("pt-short", 2);
    const shortSummarizer = new FakeSummarizer();
    const shortUseCase = new SummarizeMeetingUseCase({
      repository: shortRepo,
      summarizer: shortSummarizer,
      model: "llama3.1:8b",
      language: "pt",
      events: new EventEmitter(),
    });
    await shortUseCase.summarize({ meetingId: "pt-short" });

    expect(shortSummarizer.prompts[0]).toContain("## Resumo");
    expect(shortSummarizer.prompts[0]).toContain("Transcrição:");
    expect(shortSummarizer.prompts[0]).toContain("Você: Point number 0");

    const longRepo = await seededRepo("pt-long", 30, 120_000);
    const longSummarizer = new FakeSummarizer();
    const longUseCase = new SummarizeMeetingUseCase({
      repository: longRepo,
      summarizer: longSummarizer,
      model: "llama3.1:8b",
      language: "pt",
      events: new EventEmitter(),
    });
    await longUseCase.summarize({ meetingId: "pt-long" });

    expect(longSummarizer.prompts).toHaveLength(6);
    expect(
      longSummarizer.prompts
        .slice(0, 5)
        .every((p) => p.includes("Você está resumindo")),
    ).toBe(true);
    expect(longSummarizer.prompts[5]).toContain("## Resumo");
    expect(longSummarizer.prompts[5]).toContain(
      "Combine-os em UM único relatório",
    );
  });

  it("throws NOT_FOUND for a missing meeting", async () => {
    const useCase = new SummarizeMeetingUseCase({
      repository: new FakeMeetingRepository(),
      summarizer: new FakeSummarizer(),
      model: "m",
      events: new EventEmitter(),
    });
    await expect(useCase.summarize({ meetingId: "ghost" })).rejects.toThrow(
      /not found/,
    );
  });

  it("regenerate keeps history (multiple summaries per meeting)", async () => {
    const repo = await seededRepo("m3", 2);
    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer: new FakeSummarizer(),
      model: "llama3.1:8b",
      events: new EventEmitter(),
    });
    await useCase.summarize({ meetingId: "m3" });
    await useCase.summarize({ meetingId: "m3", model: "qwen2.5:7b" });
    const all = await repo.listSummaries("m3");
    expect(all).toHaveLength(2);
    expect(all.map((s) => s.model)).toEqual(["llama3.1:8b", "qwen2.5:7b"]);
  });
});
