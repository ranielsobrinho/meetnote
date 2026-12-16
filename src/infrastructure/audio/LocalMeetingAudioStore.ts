import { rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import type { MeetingAudioStorePort } from "../../domain/ports/MeetingAudioStorePort.js";

/** Removes only per-meeting audio directories below the configured data dir. */
export class LocalMeetingAudioStore implements MeetingAudioStorePort {
  private readonly root: string;

  constructor(dataDir: string) {
    this.root = resolve(dataDir);
  }

  async deleteMeetingAudio(meetingId: string): Promise<void> {
    if (!meetingId || basename(meetingId) !== meetingId) {
      throw new ApplicationError("invalid meeting id", "VALIDATION_ERROR");
    }
    const audioDir = resolve(this.root, meetingId);
    if (dirname(audioDir) !== this.root) {
      throw new ApplicationError(
        "invalid meeting audio path",
        "VALIDATION_ERROR",
      );
    }
    await rm(audioDir, { recursive: true, force: true });
  }
}
