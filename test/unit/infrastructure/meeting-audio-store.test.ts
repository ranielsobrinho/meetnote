import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalMeetingAudioStore } from "../../../src/infrastructure/audio/LocalMeetingAudioStore.js";

let root: string | null = null;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

describe("LocalMeetingAudioStore", () => {
  it("removes only the requested meeting audio directory", async () => {
    root = await mkdtemp(join(tmpdir(), "meetnote-audio-store-"));
    const target = join(root, "m1");
    const other = join(root, "m2", "mic.wav");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "mic.wav"), "audio");
    await mkdir(join(root, "m2"), { recursive: true });
    await writeFile(other, "keep");

    await new LocalMeetingAudioStore(root).deleteMeetingAudio("m1");

    await expect(readFile(other, "utf8")).resolves.toBe("keep");
    await expect(readFile(join(target, "mic.wav"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects meeting IDs that could escape the data directory", async () => {
    root = await mkdtemp(join(tmpdir(), "meetnote-audio-store-"));

    await expect(
      new LocalMeetingAudioStore(root).deleteMeetingAudio("../outside"),
    ).rejects.toThrow("invalid meeting id");
  });
});
