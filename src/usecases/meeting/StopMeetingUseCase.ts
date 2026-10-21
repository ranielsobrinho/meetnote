import { Meeting } from "../../domain/entities/Meeting.js";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { AudioCapturePort } from "../../domain/ports/AudioCapturePort.js";
import type { TranscriptionPipeline } from "../pipeline/TranscriptionPipeline.js";

export interface StopMeetingDeps {
  repository: MeetingRepositoryPort;
  capture: AudioCapturePort;
  getPipeline: () => TranscriptionPipeline | null;
  getActiveMeetingId: () => string | null;
}

export class StopMeetingUseCase {
  constructor(private readonly deps: StopMeetingDeps) {}

  async execute(): Promise<Meeting> {
    const meetingId = this.deps.getActiveMeetingId();
    if (!meetingId) throw new ApplicationError("daemon is idle", "CONFLICT");
    await this.deps.capture.stop();
    await this.deps.repository.setMeetingStatus(meetingId, "processing");
    const pipeline = this.deps.getPipeline();
    if (pipeline) await pipeline.drain();
    await this.deps.repository.setMeetingStatus(
      meetingId,
      "completed",
      new Date(),
    );
    const meeting = await this.deps.repository.getMeeting(meetingId);
    if (!meeting)
      throw new ApplicationError(`meeting ${meetingId} vanished`, "NOT_FOUND");
    return meeting;
  }
}
