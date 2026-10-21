export interface SummarizerPort {
  /** Stream completion tokens for a single prompt. */
  complete(req: { model: string; prompt: string }): AsyncIterable<string>;
}
