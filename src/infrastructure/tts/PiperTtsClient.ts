import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import type { SpeechSynthesizerPort } from "../../domain/ports/SpeechSynthesizerPort.js";

/** Client for a Piper TTS HTTP server bound to the local machine. */
export class PiperTtsClient implements SpeechSynthesizerPort {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async synthesize(text: string): Promise<Buffer> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/synthesize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new ApplicationError(
        `local Piper TTS is unavailable: ${(error as Error).message}`,
        "UNAVAILABLE",
      );
    }

    if (!response.ok) {
      throw new ApplicationError(
        `local Piper TTS failed: HTTP ${response.status}`,
        "UNAVAILABLE",
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }
}
