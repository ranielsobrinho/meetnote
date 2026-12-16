import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import type { MeetingAudioStorePort } from "../../domain/ports/MeetingAudioStorePort.js";
import type { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";

export interface DeleteMeetingDeps {
  repository: MeetingRepositoryPort;
  audioStore: MeetingAudioStorePort;
}

export class DeleteMeetingUseCase {
  constructor(private readonly deps: DeleteMeetingDeps) {}

  async execute(meetingId: string): Promise<void> {
    const meeting = await this.deps.repository.getMeeting(meetingId);
    if (!meeting) {
      throw new ApplicationError(`meeting ${meetingId} not found`, "NOT_FOUND");
    }
    if (meeting.status === "recording" || meeting.status === "processing") {
      throw new ApplicationError(
        "cannot delete a meeting while it is recording or processing",
        "CONFLICT",
      );
    }

    await this.deps.audioStore.deleteMeetingAudio(meeting.id);
    await this.deps.repository.deleteMeeting(meeting.id);
  }
}
