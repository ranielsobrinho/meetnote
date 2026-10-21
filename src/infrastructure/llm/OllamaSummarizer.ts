import { Ollama } from "ollama";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import type pino from "pino";

/** Ollama streaming client implementing SummarizerPort (localhost only). */
export class OllamaSummarizer implements SummarizerPort {
  private readonly client: Ollama;

  constructor(
    host: string,
    private readonly logger?: pino.Logger,
  ) {
    this.client = new Ollama({ host });
  }

  async *complete({
    model,
    prompt,
  }: {
    model: string;
    prompt: string;
  }): AsyncIterable<string> {
    try {
      const stream = await this.client.generate({
        model,
        prompt,
        stream: true,
      });
      for await (const part of stream) {
        if (part.response) yield part.response;
      }
    } catch (err) {
      this.logger?.error({ err, model }, "ollama generation failed");
      throw new ApplicationError(
        `ollama failed: ${(err as Error).message}`,
        "UNAVAILABLE",
      );
    }
  }

  /** Doctor support: list available models. */
  async listModels(): Promise<string[]> {
    const res = await this.client.list();
    return res.models.map((m) => m.name);
  }
}
