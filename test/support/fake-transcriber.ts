import {
  TranscriptResult,
  TranscriberPort,
} from "../../src/domain/ports/TranscriberPort.js";

/** Canned transcriber: echoes a label + chunk duration; controllable delay/failure. */
export class FakeTranscriber implements TranscriberPort {
  calls = 0;
  queueLength = 0;
  failNext = false;
  delayMs = 0;

  constructor(private readonly label = "chunk") {}

  async transcribe(wav: Buffer): Promise<TranscriptResult> {
    this.calls++;
    this.queueLength++;
    try {
      if (this.delayMs > 0)
        await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.failNext) {
        this.failNext = false;
        throw new Error("fake whisper failure");
      }
      // 44-byte header + pcm; duration = pcmBytes / 32000 s
      const pcmBytes = Math.max(0, wav.length - 44);
      const ms = Math.round((pcmBytes / 32_000) * 1_000);
      return {
        language: "en",
        parts: [
          {
            text: `${this.label} ${this.calls}`,
            startMs: 0,
            endMs: ms,
            noSpeechProb: 0.01,
          },
        ],
      };
    } finally {
      this.queueLength--;
    }
  }
}
