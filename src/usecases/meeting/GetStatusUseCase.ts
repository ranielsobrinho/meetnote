import { Meeting } from "../../domain/entities/Meeting.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";

export type DaemonState = "idle" | "recording" | "processing";

export interface DaemonStatus {
  state: DaemonState;
  meeting: Meeting | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}

export class GetStatusUseCase {
  constructor(
    private readonly repository: MeetingRepositoryPort,
    private readonly getState: () => DaemonState,
    private readonly getActiveMeetingId: () => string | null,
    private readonly isDegraded: () => boolean,
    private readonly getSegmentCount: () => number,
  ) {}

  async execute(): Promise<DaemonStatus> {
    const meetingId = this.getActiveMeetingId();
    const meeting = meetingId
      ? await this.repository.getMeeting(meetingId)
      : null;
    return {
      state: this.getState(),
      meeting,
      recordingStartedAt: meeting?.startedAt.toISOString() ?? null,
      degraded: this.isDegraded(),
      segmentsSoFar: this.getSegmentCount(),
    };
  }
}
