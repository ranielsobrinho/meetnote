import { ApplicationError } from "../domain/errors/ApplicationError.js";

const MAX_PAGE_SIZE = 200;

export function parseLimit(
  value: string | undefined,
  defaultValue: number,
): number {
  if (value === undefined) return defaultValue;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new ApplicationError(
      `limit must be an integer between 1 and ${MAX_PAGE_SIZE}`,
      "VALIDATION_ERROR",
    );
  }
  return limit;
}
