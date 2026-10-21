import { Meeting } from "../../domain/entities/Meeting.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import type pino from "pino";

/**
 * On daemon startup: any meeting still marked recording/processing was
 * interrupted by a crash — flag it so the user can re-transcribe from WAVs.
 */
export class RecoverOrphanedMeetingsUseCase {
  constructor(
    private readonly repository: MeetingRepositoryPort,
    private readonly logger?: pino.Logger,
  ) {}

  async execute(): Promise<Meeting[]> {
    const orphans = await this.repository.findUnfinishedMeetings();
    for (const meeting of orphans) {
      await this.repository.setMeetingStatus(meeting.id, "interrupted");
      this.logger?.warn(
        { meetingId: meeting.id },
        "marked orphaned meeting as interrupted",
      );
    }
    return orphans;
  }
}
