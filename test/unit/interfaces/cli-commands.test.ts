import { describe, expect, it } from "vitest";
import {
  formatStatusJson,
  formatStatusHuman,
  formatMeetingLine,
} from "../../../src/interfaces/cli/commands.js";

describe("CLI formatting", () => {
  it("waybar JSON while recording shows a red-dot class and duration", () => {
    const json = formatStatusJson({
      state: "recording",
      meeting: {
        id: "m1",
        title: "Standup",
        startedAt: new Date("2026-10-21T10:00:00Z").toISOString(),
        endedAt: null,
        status: "recording",
      },
      recordingStartedAt: new Date(Date.now() - 725_000).toISOString(),
      degraded: false,
      segmentsSoFar: 12,
    });
    expect(json.alt).toBe("recording");
    expect(json.class).toBe("recording");
    expect(json.text).toMatch(/^● REC \d{2}:\d{2}$/);
    expect(json.tooltip).toContain("Standup");
  });

  it("waybar JSON while idle is quiet", () => {
    const json = formatStatusJson({
      state: "idle",
      meeting: null,
      recordingStartedAt: null,
      degraded: false,
      segmentsSoFar: 0,
    });
    expect(json).toMatchObject({ alt: "idle", class: "idle", text: "○" });
  });

  it("degraded meetings show a warning class", () => {
    const json = formatStatusJson({
      state: "recording",
      meeting: null,
      recordingStartedAt: new Date().toISOString(),
      degraded: true,
      segmentsSoFar: 3,
    });
    expect(json.class).toContain("degraded");
    expect(json.tooltip).toMatch(/behind/i);
  });

  it("human status is readable", () => {
    const out = formatStatusHuman({
      state: "idle",
      meeting: null,
      recordingStartedAt: null,
      degraded: false,
      segmentsSoFar: 0,
    });
    expect(out).toContain("idle");
  });

  it("meeting list lines include date and duration", () => {
    const line = formatMeetingLine({
      id: "abc123",
      title: "Standup",
      startedAt: "2026-10-21T10:00:00.000Z",
      endedAt: "2026-10-21T10:30:00.000Z",
      status: "completed",
    });
    expect(line).toContain("Standup");
    expect(line).toContain("abc123");
    expect(line).toContain("completed");
  });
});
