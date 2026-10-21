export type MeetingStatus =
  "recording" | "processing" | "completed" | "interrupted";

export class Meeting {
  constructor(
    public readonly id: string,
    public readonly title: string,
    public readonly startedAt: Date,
    public readonly endedAt: Date | null,
    public readonly status: MeetingStatus,
    public readonly audioDir: string,
  ) {}
}
