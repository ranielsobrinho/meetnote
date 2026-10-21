import { describe, expect, it } from "vitest";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";

describe("ApplicationError", () => {
  it("carries message and code", () => {
    const err = new ApplicationError("meeting not found", "NOT_FOUND");
    expect(err.message).toBe("meeting not found");
    expect(err.code).toBe("NOT_FOUND");
    expect(err).toBeInstanceOf(Error);
  });
});
