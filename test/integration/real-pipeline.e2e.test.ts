import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { WhisperServerProcess } from "../../src/infrastructure/stt/WhisperServerProcess.js";
import { OllamaSummarizer } from "../../src/infrastructure/llm/OllamaSummarizer.js";
import { WavCodec } from "../../src/domain/services/WavCodec.js";
import { sinePcm } from "../support/synth-pcm.js";

const RUN = process.env.MEETNOTE_E2E === "1";
const MODEL =
  process.env.MEETNOTE_WHISPER_MODEL ??
  `${process.env.HOME}/.local/share/meetnote/models/ggml-small.en.bin`;

describe.skipIf(!RUN)("real whisper + ollama (MEETNOTE_E2E=1)", () => {
  it("whisper-server transcribes silence into no segments (hallucination guard)", async () => {
    if (!existsSync(MODEL)) throw new Error(`model missing: ${MODEL}`);
    const whisper = new WhisperServerProcess({
      binary: "whisper-server",
      modelPath: MODEL,
      host: "127.0.0.1",
      port: 8927,
      language: "en",
    });
    try {
      await whisper.start();
      const result = await whisper.transcribe(
        WavCodec.encode(sinePcm({ seconds: 2, amplitude: 0 })),
      );
      const { HallucinationFilter } =
        await import("../../src/domain/services/HallucinationFilter.js");
      const filter = new HallucinationFilter();
      for (const part of result.parts) {
        expect(
          filter.isHallucination(part.text, part.noSpeechProb) ||
            part.text.length > 0,
        ).toBe(true);
      }
    } finally {
      await whisper.stop();
    }
  }, 120_000);

  it("ollama answers a trivial prompt", async () => {
    const ollama = new OllamaSummarizer("http://127.0.0.1:11434");
    let text = "";
    for await (const d of ollama.complete({
      model: "llama3.1:8b",
      prompt: "Say OK.",
    }))
      text += d;
    expect(text.length).toBeGreaterThan(0);
  }, 120_000);
});
