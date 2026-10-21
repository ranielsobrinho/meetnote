import { describe, expect, it, vi } from "vitest";
import { ParecCapture } from "../../../src/infrastructure/audio/ParecCapture.js";
import { AudioFrame } from "../../../src/domain/ports/AudioCapturePort.js";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const fakeParec = fileURLToPath(
  new URL("../../support/fake-parec.mjs", import.meta.url),
);

describe("ParecCapture", () => {
  it("emits timestamped frames from both sources and stops cleanly", async () => {
    const capture = new ParecCapture({
      micDevice: "mic-dev",
      monitorDevice: "sink.monitor",
      spawnPath: process.execPath,
      spawnPrefixArgs: [fakeParec],
    });
    const frames: AudioFrame[] = [];
    capture.onFrame((f) => frames.push(f));
    await capture.start();
    await vi.waitFor(() => {
      const mic = frames.filter((f) => f.source === "mic");
      expect(mic.length).toBeGreaterThanOrEqual(2);
    });
    await capture.stop();

    const mic = frames.filter((f) => f.source === "mic");
    const sys = frames.filter((f) => f.source === "sys");
    expect(mic.length).toBeGreaterThan(0);
    expect(sys.length).toBeGreaterThan(0);
    for (const f of frames) {
      expect(f.pcm.length % 2).toBe(0);
      expect(f.startMs).toBeGreaterThanOrEqual(0);
    }
    // sample-counted timestamps: startMs ≈ seq * frame duration
    expect(mic[1]!.startMs).toBeGreaterThan(mic[0]!.startMs);
  });

  it("restarts a dead parec and keeps counting bytes (aligned clock)", async () => {
    process.env.FAKE_PAREC_FAIL = "1";
    try {
      const capture = new ParecCapture({
        micDevice: "mic-dev",
        monitorDevice: "sink.monitor",
        spawnPath: process.execPath,
        spawnPrefixArgs: [fakeParec],
        restartBackoffMs: [10, 20],
      });
      const frames: AudioFrame[] = [];
      capture.onFrame((f) => frames.push(f));
      await capture.start();
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(2), {
        timeout: 2000,
      });
      await capture.stop();
      // with fail=1 the child exits after each burst; supervisor must have respawned
      expect(frames.length).toBeGreaterThan(2);
      // timestamps are monotonic across restarts (bytes never reset — ADR-3)
      for (let i = 1; i < frames.length; i++) {
        expect(frames[i]!.startMs).toBeGreaterThanOrEqual(
          frames[i - 1]!.startMs,
        );
      }
    } finally {
      delete process.env.FAKE_PAREC_FAIL;
    }
  });
});
