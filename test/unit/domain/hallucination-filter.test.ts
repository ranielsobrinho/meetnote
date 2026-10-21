import { describe, expect, it } from "vitest";
import { HallucinationFilter } from "../../../src/domain/services/HallucinationFilter.js";

describe("HallucinationFilter", () => {
  const filter = new HallucinationFilter();

  it("drops classic whisper silence hallucinations", () => {
    expect(filter.isHallucination("Thank you.", 0.1)).toBe(true);
    expect(filter.isHallucination("Thanks for watching!", 0.2)).toBe(true);
    expect(filter.isHallucination("Subtitles by amara.org", 0.3)).toBe(true);
    expect(filter.isHallucination("Please subscribe.", 0.1)).toBe(true);
    expect(filter.isHallucination("you", 0.9)).toBe(true);
    expect(filter.isHallucination("♪", 0.2)).toBe(true);
  });

  it("drops short segments with high no_speech_prob", () => {
    expect(filter.isHallucination("um yeah so", 0.85)).toBe(true);
  });

  it("keeps real speech, even with moderate no_speech_prob", () => {
    expect(
      filter.isHallucination("We should ship the beta on friday.", 0.2),
    ).toBe(false);
    expect(
      filter.isHallucination("Thank you for the update, Sarah.", 0.4),
    ).toBe(false);
    expect(
      filter.isHallucination(
        "A very long transcript sentence that clearly is real conversation and not a hallucination at all.",
        0.9,
      ),
    ).toBe(false);
  });
});
