import { SummarizerPort } from "../../src/domain/ports/SummarizerPort.js";

export class FakeSummarizer implements SummarizerPort {
  prompts: string[] = [];

  async *complete({
    prompt,
  }: {
    model: string;
    prompt: string;
  }): AsyncIterable<string> {
    this.prompts.push(prompt);
    for (const word of "Summary of the meeting.".split(" ")) {
      await new Promise((r) => setTimeout(r, 1));
      yield word + " ";
    }
  }
}
