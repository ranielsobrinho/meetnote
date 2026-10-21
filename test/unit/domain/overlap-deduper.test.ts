import { describe, expect, it } from "vitest";
import { OverlapDeduper } from "../../../src/domain/services/OverlapDeduper.js";

describe("OverlapDeduper", () => {
  it("removes a duplicated overlap prefix from the next chunk text", () => {
    const d = new OverlapDeduper({ minWords: 2 });
    expect(d.push("we should ship the beta on friday")).toBe(
      "we should ship the beta on friday",
    );
    // next chunk starts mid-sentence with the overlap words
    expect(d.push("on friday and delay the retro")).toBe("and delay the retro");
  });

  it("requires at least minWords before trimming", () => {
    const d = new OverlapDeduper({ minWords: 3 });
    d.push("hello there friend");
    // only 2 words overlap → keep everything
    expect(d.push("there friend again")).toBe("there friend again");
  });

  it("is case-insensitive when matching but preserves the new text", () => {
    const d = new OverlapDeduper({ minWords: 1 });
    d.push("Deploy the service tomorrow");
    expect(d.push("tomorrow morning please")).toBe("morning please");
  });

  it("passes through when previous chunk was filtered empty", () => {
    const d = new OverlapDeduper();
    expect(d.push("first words here")).toBe("first words here");
    d.push("");
    expect(d.push("totally new content")).toBe("totally new content");
  });

  it("reset() clears history", () => {
    const d = new OverlapDeduper();
    d.push("alpha beta gamma delta");
    d.reset();
    expect(d.push("delta epsilon")).toBe("delta epsilon");
  });

  it("ADR-7 default minWords=3 does not trim 1-word overlaps", () => {
    const d = new OverlapDeduper();
    d.push("we should ship it");
    // 1-word overlap "it" should NOT be trimmed with default minWords=3
    expect(d.push("It was delayed anyway")).toBe("It was delayed anyway");
  });
});
