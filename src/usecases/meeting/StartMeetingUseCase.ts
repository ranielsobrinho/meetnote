import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Meeting } from "../../domain/entities/Meeting.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { AudioCapturePort } from "../../domain/ports/AudioCapturePort.js";
import { EventEmitter } from "node:events";

export interface StartMeetingDeps {
  dataDir: string;
  repository: MeetingRepositoryPort;
  capture: AudioCapturePort;
  events: EventEmitter;
}

export class StartMeetingUseCase {
  constructor(private readonly deps: StartMeetingDeps) {}

  async execute(title?: string): Promise<Meeting> {
    const id = randomUUID();
    const audioDir = join(this.deps.dataDir, id);
    const startedAt = new Date();
    const finalTitle = title?.trim() || defaultTitle(startedAt);

    // Start capture FIRST so a failed capture leaves no meeting row (F3)
    await this.deps.capture.start();

    // Only create meeting row and audio dir after capture succeeds
    mkdirSync(audioDir, { recursive: true });
    const meeting = await this.deps.repository.createMeeting({
      id,
      title: finalTitle,
      startedAt,
      audioDir,
    });
    return meeting;
  }
}

function defaultTitle(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Meeting ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
