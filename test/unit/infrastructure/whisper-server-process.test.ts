import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WhisperServerProcess } from "../../../src/infrastructure/stt/WhisperServerProcess.js";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";

type SpawnFn = typeof import("node:child_process").spawn;

function stubSpawn(healthPort: number): { spawn: SpawnFn; calls: string[][] } {
  const calls: string[][] = [];
  const spawn = ((_cmd: string, args: string[]) => {
    calls.push(args);
    // mimic whisper-server: respond to nothing, just stay alive
    const listeners: Record<string, Array<(...a: unknown[]) => void>> = {
      stdout: [],
      stderr: [],
      exit: [],
      error: [],
    };
    const child = {
      stdout: {
        on: (ev: string, fn: (...a: unknown[]) => void) =>
          listeners.stdout!.push(fn),
      },
      stderr: { on: (_ev: string, _fn: unknown) => {} },
      on: (ev: string, fn: (...a: unknown[]) => void) =>
        listeners[ev]?.push(fn),
      kill: () => {
        listeners.exit?.forEach((fn) => fn(0, "SIGTERM"));
      },
      pid: 12345,
    };
    return child as unknown as ReturnType<SpawnFn>;
  }) as SpawnFn;
  return { spawn, calls };
}

function spawnWithError(errCode: string): {
  spawn: SpawnFn;
  errorEmitted: Promise<void>;
} {
  let resolveError: () => void;
  const errorEmitted = new Promise<void>((r) => {
    resolveError = r;
  });
  const spawn = ((_cmd: string, _args: string[]) => {
    const listeners: Record<string, Array<(...a: unknown[]) => void>> = {
      stdout: [],
      stderr: [],
      exit: [],
      error: [],
    };
    const child = {
      stdout: {
        on: (ev: string, fn: (...a: unknown[]) => void) =>
          listeners.stdout!.push(fn),
      },
      stderr: { on: (_ev: string, _fn: unknown) => {} },
      on: (ev: string, fn: (...a: unknown[]) => void) =>
        listeners[ev]?.push(fn),
      kill: () => {
        listeners.exit?.forEach((fn) => fn(0, "SIGTERM"));
      },
      pid: 12345,
    };
    // Emit error on next tick to simulate ENOENT
    setImmediate(() => {
      const err = new Error("spawn failed") as Error & { code: string };
      err.code = errCode;
      listeners.error?.forEach((fn) => fn(err));
      resolveError!();
    });
    return child as unknown as ReturnType<SpawnFn>;
  }) as SpawnFn;
  return { spawn, errorEmitted };
}

describe("WhisperServerProcess", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  it("transcribes via POST /inference and parses verbose_json segments", async () => {
    server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200).end("ok");
        return;
      }
      if (req.method === "POST" && req.url === "/inference") {
        let body = Buffer.alloc(0);
        req.on("data", (c) => (body = Buffer.concat([body, c])));
        req.on("end", () => {
          const ct = req.headers["content-type"] ?? "";
          expect(ct).toMatch(/^multipart\/form-data/);
          expect(ct).toMatch(/boundary=/);
          expect(body.toString("latin1")).toContain("response_format"); // multipart
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              text: " hello world",
              language: "en",
              segments: [
                {
                  text: " hello world",
                  start: 0.0,
                  end: 1.5,
                  no_speech_prob: 0.05,
                },
              ],
            }),
          );
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server!.address() as AddressInfo).port;

    const whisper = new WhisperServerProcess({
      binary: "whisper-server",
      modelPath: "/tmp/model.bin",
      host: "127.0.0.1",
      port,
      language: "en",
      healthPath: "/",
    });
    // Health endpoint already answers ⇒ no spawn needed in this test
    const result = await whisper.transcribe(
      WavCodec.encode(sinePcm({ seconds: 0.5 })),
    );
    expect(result.language).toBe("en");
    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]!.text).toBe("hello world");
    expect(result.parts[0]!.startMs).toBe(0);
    expect(result.parts[0]!.endMs).toBe(1_500);
    expect(result.parts[0]!.noSpeechProb).toBeCloseTo(0.05);
  });

  it("spawns the sidecar when health check fails, retries until healthy", async () => {
    const { spawn, calls } = stubSpawn(0);
    // health server that fails twice then succeeds
    let hits = 0;
    server = createServer((_req, res) => {
      hits++;
      if (hits < 3) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200).end("ok");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server!.address() as AddressInfo).port;

    const whisper = new WhisperServerProcess({
      binary: "whisper-server",
      modelPath: "/tmp/model.bin",
      host: "127.0.0.1",
      port,
      language: "en",
      spawnImpl: spawn,
      healthIntervalMs: 20,
      retryDelaysMs: [10, 10, 10],
    });
    await whisper.start();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]!.join(" ")).toContain("-m /tmp/model.bin");
    expect(calls[0]!.join(" ")).toContain(`--port ${port}`);
    expect(calls[0]).not.toContain("--no-gpu-fallback");
    await whisper.stop();
  });

  it("handles spawn error (ENOENT) without crashing and treats it like an exit", async () => {
    const { spawn, errorEmitted } = spawnWithError("ENOENT");
    // health server that fails once then succeeds (so start() spawns, then waitHealthy succeeds)
    let healthHits = 0;
    server = createServer((_req, res) => {
      healthHits++;
      if (healthHits === 1) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200).end("ok");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server!.address() as AddressInfo).port;

    const whisper = new WhisperServerProcess({
      binary: "whisper-server",
      modelPath: "/tmp/model.bin",
      host: "127.0.0.1",
      port,
      language: "en",
      spawnImpl: spawn,
      healthIntervalMs: 5,
      retryDelaysMs: [5, 5, 5],
    });

    // Trigger spawn by calling start()
    const startPromise = whisper.start().catch(() => {}); // ignore rejection

    // Wait for the spawn error to be emitted and handled
    await errorEmitted;
    // Give it a moment to process the error handler (clears child, schedules restart)
    await new Promise((r) => setTimeout(r, 50));

    // The error handler should have cleared this.child and scheduled restartWithBackoff
    // Verify no unhandled rejection by just stopping cleanly
    await whisper.stop();

    // Ensure start promise is settled
    await startPromise;
  }, 10_000);
});
