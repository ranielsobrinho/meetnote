import { Meeting } from "../../domain/entities/Meeting.js";
import { StartMeetingUseCase } from "./StartMeetingUseCase.js";
import { StopMeetingUseCase } from "./StopMeetingUseCase.js";

export interface ToggleResult {
  action: "started" | "stopped";
  meeting: Meeting;
}

export class ToggleMeetingUseCase {
  constructor(
    private readonly start: StartMeetingUseCase,
    private readonly stop: StopMeetingUseCase,
    private readonly isIdle: () => boolean,
  ) {}

  async execute(title?: string): Promise<ToggleResult> {
    if (this.isIdle()) {
      return { action: "started", meeting: await this.start.execute(title) };
    }
    return { action: "stopped", meeting: await this.stop.execute() };
  }
}
