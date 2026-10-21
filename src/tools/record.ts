/**
 * Phase 1 exit-criteria harness:
 *   npx tsx src/tools/record.ts [seconds]
 * Records mic + system audio to /tmp/meetnote-record/{mic,sys}.wav
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ParecCapture } from "../infrastructure/audio/ParecCapture.js";
import { StreamingWavWriter } from "../infrastructure/audio/StreamingWavWriter.js";

const seconds = Number(process.argv[2] ?? 10);
const outDir = "/tmp/meetnote-record";
mkdirSync(outDir, { recursive: true });

const micWav = new StreamingWavWriter(join(outDir, "mic.wav"));
const sysWav = new StreamingWavWriter(join(outDir, "sys.wav"));
await micWav.open();
await sysWav.open();

const capture = new ParecCapture({
  micDevice: "",
  monitorDevice: "",
  logger: undefined,
});
capture.onFrame((frame) => {
  void (frame.source === "mic" ? micWav : sysWav).write(frame.pcm);
});

await capture.start();
console.log(`recording for ${seconds}s → ${outDir}/{mic,sys}.wav`);
setTimeout(async () => {
  await capture.stop();
  await micWav.close();
  await sysWav.close();
  console.log("done — play them with: mpv mic.wav sys.wav");
  process.exit(0);
}, seconds * 1_000);
