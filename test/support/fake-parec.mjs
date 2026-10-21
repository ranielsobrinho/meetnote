// Fake parec: prints deterministic PCM (100 ms of a sine) to stdout repeatedly,
// then optionally exits with failure when FAKE_PAREC_FAIL=1 is set.
const fail = process.env.FAKE_PAREC_FAIL === "1";
const sampleRate = 16_000;
const burstMs = 100;
const n = Math.round((sampleRate * burstMs) / 1000);
const buf = Buffer.alloc(n * 2);
for (let i = 0; i < n; i++) {
  buf.writeInt16LE(
    Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)),
    i * 2,
  );
}

let burstCount = 0;
const maxBursts = fail ? 3 : 10;

function writeBurst() {
  if (burstCount >= maxBursts) return;
  process.stdout.write(buf);
  burstCount++;
  if (burstCount < maxBursts) {
    setTimeout(writeBurst, burstMs);
  } else if (fail) {
    setTimeout(() => process.exit(1), 10);
  }
}

writeBurst();
setInterval(() => {}, 1000);
