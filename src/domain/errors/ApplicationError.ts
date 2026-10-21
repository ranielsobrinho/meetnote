export type ErrorCode =
  "VALIDATION_ERROR" | "NOT_FOUND" | "CONFLICT" | "UNAVAILABLE";

export class ApplicationError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode,
  ) {
    super(message);
    this.name = "ApplicationError";
  }
}
