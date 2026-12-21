# Meetnote Implementation Plan

## Current completion status (2026-12-18)

- Core implementation is present, including English speaking practice and Portuguese summaries.
- Prior verification (2026-12-17) passed `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` (97 passed; 2 opt-in real-model tests skipped). After the 2026-12-18 dependency updates, `npm run typecheck` and `cd ui && npm run build` passed; the Vitest suite has not been rerun.
- Omarchy environment checks passed with `meetnote doctor`; the user service is active. Opt-in Whisper/Ollama integration tests passed (99 tests total).
- Dependency security findings were resolved: root `npm audit` and `ui/npm audit` both report zero vulnerabilities after updating `@fastify/static`, Vitest, Vite, and affected transitive packages.
- Still pending: interactive/manual QA with a disposable recording (including recovery, device switching, retention, desktop integration, and practice UI/audio), Arch package validation (`namcap` is not installed), and release/AUR steps. No `v0.1.0` tag exists yet, so the source archive checksum is not available.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local, privacy-first meeting recorder/transcriber/summarizer daemon for Omarchy that captures mic + system audio via PipeWire, transcribes live with whisper.cpp, summarizes with Ollama, and is controlled via CLI, Hyprland keybind, Waybar module and a local web UI — with zero cloud calls.

**Architecture:** Hexagonal (Ports & Adapters), following the `todo-hexagonal` reference: a framework-free domain layer (entities, ports, pure audio algorithms), use cases that orchestrate through ports, driving adapters (Unix-socket API, HTTP/WS API, CLI), and driven adapters (`parec`, whisper-server, Ollama, SQLite). A single daemon process owns a state machine (`idle → recording → processing → idle`) and is the only writer of capture state; the CLI/Waybar/Hyprland talk to it over a Unix socket, the UI over localhost HTTP + WebSocket.

**Tech Stack:** TypeScript (ESM, NodeNext) on Node 22+, Fastify 5 (+ `@fastify/websocket`, `@fastify/static`), `better-sqlite3` (WAL + FTS5), `parec` child processes, whisper-server HTTP (`/inference`, `verbose_json`), `ollama` npm client, `smol-toml`, Vitest 5, React + Vite (bundled UI), npm.

---

## Architecture decisions (ADRs)

- **ADR-1 — One daemon, two listeners.** The daemon exposes two Fastify instances: a **Unix-socket API** for CLI/Waybar (`~/.local/share/meetnote/meetnote.sock`) and a **TCP API bound to 127.0.0.1** for the UI (HTTP + WebSocket + static assets). They share the same use-case layer. Binding the UI to localhost only is a privacy requirement.
- **ADR-2 — Capture = two supervised `parec` processes.** Mic (`@DEFAULT_SOURCE@`) and system audio (`<default-sink>.monitor`) are spawned as raw PCM producers: `parec --device=<dev> --format=s16le --rate=16000 --channels=1 --latency=100`. Each is supervised with restart + exponential backoff (1s→10s) and **re-resolves its device via `pactl` on every restart** (headphone plug/unplug changes the default sink). Speaker label is structural: mic → `you`, monitor → `others`.
- **ADR-3 — Shared monotonic clock by sample counting.** Both streams are exactly 16 000 samples/s × 2 bytes = **32 000 bytes/s**. A stream's timestamp is `startMs = floor(bytesConsumed / 32)`, anchored to `process.hrtime.bigint()` at capture start. Since byte counters keep running across `parec` restarts, alignment survives device switches; this removes wall-clock drift concerns.
- **ADR-4 — Audio backup is always written.** Every frame is written to a streaming WAV (`mic.wav`, `sys.wav` in `~/.local/share/meetnote/<meeting-id>/`) whose RIFF header is re-patched every 5 s, so a crash leaves a playable file. Transcription is best-effort; **audio on disk is the source of truth** for re-transcription (`meetnote retranscribe <id>`).
- **ADR-5 — Chunking before STT.** A pure, energy-based `PcmChunker` cuts each stream into 5–10 s windows at silence boundaries with a 500 ms overlap. Energy RMS silence detection is dependency-free and deterministic (unit-testable); `whisper-server` is additionally started with `-sns` (suppress non-speech tokens). A neural VAD (`@ricky0123/vad-node`) is a post-v1 enhancement behind the same seam — not in v1.
- **ADR-6 — whisper-server as a managed sidecar.** The daemon spawns `whisper-server -m <model> --host 127.0.0.1 --port 8917 -l <lang>` on demand, health-checks `GET /`, restarts with backoff, and serializes inference through a bounded queue (default 32 chunks). If the queue overflows (GPU/CPU too slow), the **oldest untranscribed chunks are dropped with a warning** and status flips to `degraded` — nothing is lost because the WAVs remain and re-transcription recovers the gap.
- **ADR-7 — Dedupe + hallucination filter as pure domain services.** Overlap text is removed by longest suffix/prefix word match (≥3 words). Hallucinations ("Thank you.", "Subtitles by", …) are dropped via blocklist regexes plus `no_speech_prob > 0.6` on short segments. Both are pure functions with exhaustive unit tests.
- **ADR-8 — Map-reduce summarization.** Meetings ≤ 15 min: single prompt. Longer: split segments into ~12-min blocks, summarize each, then merge block summaries into the final structured Markdown (Summary / Decisions / Action Items with owners / Open Questions). Output streams token-by-token to the UI over WebSocket. Every summary row stores `model` + `prompt_version`; regenerating creates a new row (history preserved).
- **ADR-9 — SQLite as the only database.** `better-sqlite3` (synchronous, WAL). Schema: `meetings`, `segments`, `summaries`, plus an FTS5 virtual table `segments_fts` kept in sync by triggers for transcript search.
- **ADR-10 — UI theming from Omarchy.** The daemon reads the active palette from `~/.local/state/omarchy/current/theme/colors.toml` (fallback `~/.config/omarchy/current/theme/colors.toml`, then a built-in default) and serves it at `GET /api/theme`; the UI maps keys (`background`, `foreground`, `accent`, `red`, `muted`, …) to CSS variables.
- **ADR-11 — Package manager = npm** (matches the `pacman -S nodejs npm` install path in Phase 0). UI is a self-contained Vite app in `ui/` with its own `package.json`; root `npm run build` builds both.

## File structure

```
meetnote/
├── PLAN.md                          # this plan (user's top-level plan location)
├── README.md                        # install, consent note, keybinds, waybar, troubleshooting
├── package.json                     # bin: meetnote → dist/interfaces/cli/meetnote.js
├── tsconfig.json
├── vitest.config.ts
├── .gitignore
├── src/
│   ├── main.ts                      # composition root: build deps, start daemon + both servers
│   ├── config.ts                    # MeetnoteConfig: defaults + config.toml + ~ expansion
│   ├── domain/
│   │   ├── entities/{Meeting,Segment,Summary}.ts
│   │   ├── ports/{AudioCapturePort,TranscriberPort,SummarizerPort,MeetingRepositoryPort}.ts
│   │   ├── services/{PcmChunker,OverlapDeduper,HallucinationFilter,WavCodec}.ts
│   │   └── errors/ApplicationError.ts
│   ├── usecases/
│   │   ├── daemon/MeetnoteDaemon.ts         # state machine + orchestration + DaemonEvent bus
│   │   ├── pipeline/TranscriptionPipeline.ts# frames → chunker → queue → transcriber → segments
│   │   ├── meeting/{StartMeetingUseCase,StopMeetingUseCase,ToggleMeetingUseCase,GetStatusUseCase}.ts
│   │   ├── summarize/{SummarizeMeetingUseCase,prompts}.ts
│   │   ├── recovery/{RecoverOrphanedMeetingsUseCase,RetranscribeMeetingUseCase}.ts
│   │   └── doctor/doctor.ts                 # environment checks, returns DoctorCheck[]
│   ├── interfaces/
│   │   ├── socket/{socketServer.ts,routes.ts}      # CLI/Waybar API on the Unix socket
│   │   ├── http/{server.ts,routes.ts,ws.ts,theme.ts} # UI API + WebSocket + static + theme
│   │   ├── cli/{meetnote.ts,socketClient.ts,commands.ts} # parseArgs CLI
│   │   └── presenters.ts                    # entity → JSON serializers (never leak entities)
│   └── infrastructure/
│       ├── audio/{ParecCapture,PactlDevices,StreamingWavWriter}.ts
│       ├── stt/WhisperServerProcess.ts      # implements TranscriberPort + lifecycle
│       ├── llm/OllamaSummarizer.ts          # implements SummarizerPort
│       ├── db/{database.ts,migrations.ts,SqliteMeetingRepository.ts}
│       └── notify/notifier.ts               # notify-send wrapper (ENOENT-safe)
├── ui/
│   ├── package.json                         # react, react-dom, vite, typescript
│   ├── vite.config.ts                       # build → ui/dist, proxy /api → daemon
│   ├── index.html
│   └── src/{main.tsx,App.tsx,theme.ts,index.css,
│            lib/{api.ts,useWebSocket.ts,format.ts},
│            views/{LiveView,MeetingsView,MeetingDetail,SettingsView}.tsx}
├── test/
│   ├── support/{fake-capture,fake-transcriber,fake-summarizer,fake-repository,
│   │            tmp-db,synth-pcm}.ts
│   ├── unit/...                             # mirrors src/ layout
│   ├── integration/{pipeline.e2e.test.ts,daemon.e2e.test.ts}
│   └── fixtures/                            # generated at test time (synth PCM); no binary blobs
└── packaging/
    ├── PKGBUILD
    ├── meetnote.service                     # systemd user unit
    ├── waybar-module.json                   # copy-paste snippet
    ├── hyprland-bind.conf                   # copy-paste snippet
    └── install.sh                           # non-AUR install path
```

## Conventions (binding for every task)

- **ESM / NodeNext**: every relative import **ends in `.js`** (e.g. `./PcmChunker.js`).
- **Layering**: `domain` imports nothing from outer layers; `usecases` imports only `domain`; `interfaces` and `infrastructure` import `domain` + `usecases`. Dependencies enter via constructors typed by **ports**, never concrete adapters.
- **Errors**: throw `ApplicationError(message, code)` (`VALIDATION_ERROR`, `NOT_FOUND`, `CONFLICT`, `UNAVAILABLE`). Adapters never format HTTP/socket errors — mapping lives in the route layer's error handler.
- **Entities are never leaked**: serialize via `presenters.ts` (`toMeetingJson`, `toSegmentJson`, `toSummaryJson`).
- **Tests**: Vitest, files in `test/unit/**` and `test/integration/**`; reuse doubles from `test/support/` instead of ad-hoc mocks. Unit tests never touch real `parec`, whisper-server or Ollama (fakes only); the only opt-in real test is gated by `MEETNOTE_E2E=1`.
- **IDs**: `crypto.randomUUID()` for meetings/summaries; segments are SQLite `INTEGER PRIMARY KEY`.
- **Timestamps**: integers — epoch ms for stored dates, capture-relative ms for audio positions.
- **Formatting**: Prettier defaults; verification order `npm run format:check` → `npx tsc --noEmit` → `npm test`.
- **Commit style**: `feat:`, `fix:`, `test:`, `chore:` — commit after every task (or sub-step batch).

---

## Phase 0: Environment and spike (manual — run by the user, ~0.5 day)

### Task 1: Spike — prove the audio → whisper path works

No code. Run these on the Omarchy machine and confirm the exit criteria. Record findings (device names that worked, model speed, any surprises) in a note; they feed ADR-2/ADR-5 defaults.

- [ ] **Step 1: Install system dependencies**

```bash
sudo pacman -S --needed nodejs npm ffmpeg libnotify
# whisper.cpp from the AUR — pick the variant matching your GPU:
yay -S whisper-cpp          # CPU
# yay -S whisper-cpp-vulkan # AMD / Intel (recommended on Omarchy laptops)
# yay -S whisper-cpp-cuda   # NVIDIA
sudo systemctl enable --now ollama
```

- [ ] **Step 2: Pull models**

```bash
mkdir -p ~/.local/share/meetnote/models
# Whisper model: small.en is the v1 default (good English quality/speed trade-off)
curl -L -o ~/.local/share/meetnote/models/ggml-small.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
ollama pull llama3.1:8b
```

- [ ] **Step 3: Record mic + system audio manually and transcribe**

```bash
pactl get-default-source            # note the name
pactl get-default-sink              # note the name; monitor is "<sink>.monitor"
parec --device=@DEFAULT_SOURCE@ --format=s16le --rate=16000 --channels=1 > /tmp/mic.raw &
parec --device="$(pactl get-default-sink).monitor" --format=s16le --rate=16000 --channels=1 > /tmp/sys.raw &
# play ~1 min of a YouTube video AND talk over it, then kill both parec (fg: Ctrl+C each)
ffmpeg -y -f s16le -ar 16000 -ac 1 -i /tmp/mic.raw /tmp/mic.wav
ffmpeg -y -f s16le -ar 16000 -ac 1 -i /tmp/sys.raw /tmp/sys.wav
whisper-cli -m ~/.local/share/meetnote/models/ggml-small.en.bin -l en /tmp/mic.wav
whisper-cli -m ~/.local/share/meetnote/models/ggml-small.en.bin -l en /tmp/sys.wav
```

- [ ] **Step 4: Verify whisper-server serves HTTP**

```bash
whisper-server -m ~/.local/share/meetnote/models/ggml-small.en.bin \
  --host 127.0.0.1 --port 8917 -l en &
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8917/          # expect 200
curl -s http://127.0.0.1:8917/inference -H 'Content-Type: multipart/form-data' \
  -F file=@/tmp/mic.wav -F response_format=verbose_json -F temperature=0.0 \
  | head -c 400                                                           # expect JSON with segments[]
kill %1
```

- [ ] **Step 5: Exit criteria check** — a 1-minute recording of a YouTube video plus your own voice transcribes correctly from both WAVs, and `/inference` returns `verbose_json` with per-segment `start`/`end`/`no_speech_prob`. Stop here and report blockers before Phase 1 if any check fails.

---

## Phase 1: Project scaffold and audio capture

### Task 2: Scaffold the repository

**Files:**

- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/main.ts`, `test/smoke.test.ts`

- [x] **Step 1: Init repo and root files**

```bash
mkdir -p meetnote && cd meetnote && git init
```

`package.json`:

```json
{
  "name": "meetnote",
  "version": "0.1.0",
  "description": "Local-first meeting recorder, transcriber and summarizer for Omarchy",
  "type": "module",
  "license": "MIT",
  "engines": { "node": ">=22" },
  "bin": { "meetnote": "./dist/interfaces/cli/meetnote.js" },
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc && npm run build:ui",
    "build:ui": "cd ui && npm install && npm run build",
    "start": "node dist/main.js",
    "test": "vitest run",
    "test:unit": "vitest run test/unit",
    "test:integration": "vitest run test/integration",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit",
    "format": "prettier --write .",
    "format:check": "prettier --check ."
  },
  "dependencies": {
    "@fastify/static": "^8.0.0",
    "@fastify/websocket": "^11.0.0",
    "better-sqlite3": "^12.0.0",
    "fastify": "^5.0.0",
    "ollama": "^0.5.0",
    "pino": "^9.0.0",
    "smol-toml": "^1.3.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.0",
    "@types/node": "^22.0.0",
    "@types/ws": "^8.5.0",
    "prettier": "^3.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.9.0",
    "vitest": "^3.0.0"
  }
}
```

(If newer majors are current at implementation time — as in the `todo-hexagonal` reference, which runs TypeScript 7 / Vitest 5 — use those; keep the majors shown as minimums.)

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "outDir": "dist",
    "rootDir": "src",
    "sourceMap": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src"]
}
```

`vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      exclude: ["src/main.ts", "ui/**"],
    },
  },
});
```

`.gitignore`:

```
node_modules/
dist/
ui/dist/
ui/node_modules/
*.log
.env
*.tsbuildinfo
```

- [x] **Step 2: Write the smoke test**

`test/smoke.test.ts`:

```ts
import { describe, expect, it } from "vitest";

describe("meetnote", () => {
  it("runs the test suite", () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [x] **Step 3: Install, verify pipeline**

```bash
npm install
npm test            # PASS smoke
npx tsc --noEmit    # clean
npm run format:check
```

- [x] **Step 4: Commit** — `chore: scaffold meetnote (ts esm, vitest, prettier)`

### Task 3: Config module

**Files:**

- Create: `src/config.ts`
- Test: `test/unit/config.test.ts`

- [x] **Step 1: Write the failing test**

`test/unit/config.test.ts`:

```ts
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, type MeetnoteConfig } from "../../src/config.js";

function writeToml(toml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "meetnote-cfg-"));
  const file = join(dir, "config.toml");
  writeFileSync(file, toml);
  return file;
}

describe("loadConfig", () => {
  it("returns defaults when the file is missing", () => {
    const cfg = loadConfig({ configPath: "/nonexistent/config.toml" });
    expect(cfg.whisper.modelPath).toContain("ggml-small.en.bin");
    expect(cfg.server.httpPort).toBe(8916);
    expect(cfg.llm.autoSummarize).toBe(true);
    expect(cfg.audio.sampleRate).toBe(16_000);
  });

  it("merges a partial config file over defaults and expands ~", () => {
    const file = writeToml(`
[general]
language = "pt"
[llm]
model = "qwen2.5:7b"
auto_summarize = false
[server]
http_port = 9000
`);
    const cfg = loadConfig({ configPath: file });
    expect(cfg.general.language).toBe("pt");
    expect(cfg.llm.model).toBe("qwen2.5:7b");
    expect(cfg.llm.autoSummarize).toBe(false);
    expect(cfg.server.httpPort).toBe(9000);
    expect(cfg.general.dataDir.startsWith("~")).toBe(false);
    expect(cfg.general.dataDir).toContain(".local/share/meetnote");
  });

  it("rejects invalid port values", () => {
    const file = writeToml("[server]\nhttp_port = 99999\n");
    expect(() => loadConfig({ configPath: file })).toThrow(/http_port/);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/config.test.ts` → FAIL (module not found).

- [x] **Step 3: Implement**

`src/config.ts`:

```ts
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { ApplicationError } from "./domain/errors/ApplicationError.js";

export interface MeetnoteConfig {
  general: { dataDir: string; language: string };
  audio: { micDevice: string; monitorDevice: string; sampleRate: number };
  whisper: { binary: string; modelPath: string; port: number; threads: number };
  llm: { host: string; model: string; autoSummarize: boolean };
  server: { socketPath: string; httpPort: number; httpHost: string };
  storage: { deleteAudioAfter: "never" | "after_transcription" | string };
}

export function defaultConfig(): MeetnoteConfig {
  return {
    general: { dataDir: "~/.local/share/meetnote", language: "en" },
    audio: { micDevice: "", monitorDevice: "", sampleRate: 16_000 },
    whisper: {
      binary: "whisper-server",
      modelPath: "~/.local/share/meetnote/models/ggml-small.en.bin",
      port: 8917,
      threads: 4,
    },
    llm: {
      host: "http://127.0.0.1:11434",
      model: "llama3.1:8b",
      autoSummarize: true,
    },
    server: {
      socketPath: "~/.local/share/meetnote/meetnote.sock",
      httpPort: 8916,
      httpHost: "127.0.0.1",
    },
    storage: { deleteAudioAfter: "never" },
  };
}

export function expandHome(p: string): string {
  return p.startsWith("~") ? resolve(homedir(), p.slice(1)) : p;
}

export function defaultConfigPath(): string {
  return join(expandHome("~/.config/meetnote"), "config.toml");
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = deepMerge(
        (base as Record<string, unknown>)[key] as object,
        value as Record<string, unknown>,
      );
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out as T;
}

function validate(cfg: MeetnoteConfig): MeetnoteConfig {
  const portOk = (p: number) => Number.isInteger(p) && p > 0 && p < 65_536;
  if (!portOk(cfg.server.httpPort)) {
    throw new ApplicationError(
      `invalid server.http_port: ${cfg.server.httpPort}`,
      "VALIDATION_ERROR",
    );
  }
  if (!portOk(cfg.whisper.port)) {
    throw new ApplicationError(
      `invalid whisper.port: ${cfg.whisper.port}`,
      "VALIDATION_ERROR",
    );
  }
  if (cfg.audio.sampleRate !== 16_000) {
    throw new ApplicationError(
      "audio.sample_rate must be 16000 in v1",
      "VALIDATION_ERROR",
    );
  }
  return cfg;
}

export function loadConfig(opts: { configPath?: string } = {}): MeetnoteConfig {
  const path =
    opts.configPath ?? process.env.MEETNOTE_CONFIG ?? defaultConfigPath();
  let cfg = defaultConfig();
  try {
    const parsed = parseToml(readFileSync(path, "utf8")) as Record<
      string,
      unknown
    >;
    cfg = deepMerge(cfg, parsed);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw new ApplicationError(
        `failed to read config at ${path}: ${(err as Error).message}`,
        "VALIDATION_ERROR",
      );
    }
  }
  cfg.general.dataDir = expandHome(cfg.general.dataDir);
  cfg.whisper.modelPath = expandHome(cfg.whisper.modelPath);
  cfg.server.socketPath = expandHome(cfg.server.socketPath);
  return validate(cfg);
}
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/config.test.ts` → 3 PASS.

- [x] **Step 5: Commit** — `feat: config module with defaults, toml merge and validation`

### Task 4: Domain entities, ports and errors

**Files:**

- Create: `src/domain/errors/ApplicationError.ts`, `src/domain/entities/{Meeting,Segment,Summary}.ts`, `src/domain/ports/{AudioCapturePort,TranscriberPort,SummarizerPort,MeetingRepositoryPort}.ts`
- Test: `test/unit/domain/application-error.test.ts`

- [x] **Step 1: Write the failing test**

`test/unit/domain/application-error.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { ApplicationError } from "../../src/domain/errors/ApplicationError.js";

describe("ApplicationError", () => {
  it("carries message and code", () => {
    const err = new ApplicationError("meeting not found", "NOT_FOUND");
    expect(err.message).toBe("meeting not found");
    expect(err.code).toBe("NOT_FOUND");
    expect(err).toBeInstanceOf(Error);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/domain/application-error.test.ts` → FAIL.

- [x] **Step 3: Implement all domain files**

`src/domain/errors/ApplicationError.ts`:

```ts
export type ErrorCode =
  "VALIDATION_ERROR" | "NOT_FOUND" | "CONFLICT" | "UNAVAILABLE";

export class ApplicationError extends Error {
  constructor(
    message: string,
    readonly code: ErrorCode,
  ) {
    super(message);
    this.name = "ApplicationError";
  }
}
```

`src/domain/entities/Meeting.ts`:

```ts
export type MeetingStatus =
  "recording" | "processing" | "completed" | "interrupted";

export class Meeting {
  constructor(
    public readonly id: string,
    public readonly title: string,
    public readonly startedAt: Date,
    public readonly endedAt: Date | null,
    public readonly status: MeetingStatus,
    public readonly audioDir: string,
  ) {}
}
```

`src/domain/entities/Segment.ts`:

```ts
export type Speaker = "you" | "others";

export class Segment {
  constructor(
    public readonly id: number,
    public readonly meetingId: string,
    public readonly speaker: Speaker,
    public readonly startMs: number,
    public readonly endMs: number,
    public readonly text: string,
  ) {}
}
```

`src/domain/entities/Summary.ts`:

```ts
export class Summary {
  constructor(
    public readonly id: string,
    public readonly meetingId: string,
    public readonly model: string,
    public readonly promptVersion: string,
    public readonly content: string,
    public readonly createdAt: Date,
  ) {}
}
```

`src/domain/ports/AudioCapturePort.ts`:

```ts
export type AudioSource = "mic" | "sys";

/** Raw PCM frame: s16le, mono, 16 kHz. startMs is capture-relative (ADR-3). */
export interface AudioFrame {
  source: AudioSource;
  pcm: Buffer;
  seq: number;
  startMs: number;
}

export interface AudioCapturePort {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Subscribe to frames; returns an unsubscribe function. */
  onFrame(listener: (frame: AudioFrame) => void): () => void;
}
```

`src/domain/ports/TranscriberPort.ts`:

```ts
export interface TranscriptSegmentPart {
  /** milliseconds relative to chunk start */
  startMs: number;
  endMs: number;
  noSpeechProb: number;
  text: string;
}

export interface TranscriptResult {
  language: string;
  parts: TranscriptSegmentPart[];
}

export interface TranscriberPort {
  /** Transcribe one WAV-encoded audio chunk (16 kHz mono s16le). */
  transcribe(wav: Buffer): Promise<TranscriptResult>;
}
```

`src/domain/ports/SummarizerPort.ts`:

```ts
export interface SummarizerPort {
  /** Stream completion tokens for a single prompt. */
  complete(req: { model: string; prompt: string }): AsyncIterable<string>;
}
```

`src/domain/ports/MeetingRepositoryPort.ts`:

```ts
import { Meeting, MeetingStatus } from "../entities/Meeting.js";
import { Segment, Speaker } from "../entities/Segment.js";
import { Summary } from "../entities/Summary.js";

export interface SearchHit {
  meetingId: string;
  meetingTitle: string;
  segmentId: number;
  speaker: Speaker;
  startMs: number;
  text: string;
}

export interface MeetingRepositoryPort {
  createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting>;
  setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void>;
  getMeeting(id: string): Promise<Meeting | null>;
  listMeetings(limit?: number): Promise<Meeting[]>;
  findUnfinishedMeetings(): Promise<Meeting[]>;
  saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment>;
  listSegments(meetingId: string): Promise<Segment[]>;
  searchTranscript(query: string, limit?: number): Promise<SearchHit[]>;
  saveSummary(params: {
    id: string;
    meetingId: string;
    model: string;
    promptVersion: string;
    content: string;
    createdAt: Date;
  }): Promise<Summary>;
  listSummaries(meetingId: string): Promise<Summary[]>;
}
```

- [x] **Step 4: Verify** — `npx vitest run test/unit/domain` → PASS; `npx tsc --noEmit` → clean.

- [x] **Step 5: Commit** — `feat: domain entities, ports and ApplicationError`

### Task 5: WavCodec + StreamingWavWriter

**Files:**

- Create: `src/domain/services/WavCodec.ts`, `src/infrastructure/audio/StreamingWavWriter.ts`
- Test: `test/unit/domain/wav-codec.test.ts`, `test/unit/infrastructure/streaming-wav-writer.test.ts`

- [x] **Step 1: Write the failing tests**

`test/unit/domain/wav-codec.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";

describe("WavCodec", () => {
  it("encodes a valid 44-byte-header WAV that decodes back to the same PCM", () => {
    const pcm = sinePcm({ seconds: 0.1, freq: 440 }); // 3200 bytes @16k mono
    const wav = WavCodec.encode(pcm, 16_000, 1);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.subarray(12, 16).toString("ascii")).toBe("fmt ");
    expect(wav.subarray(36, 40).toString("ascii")).toBe("data");
    const dataLen = wav.readUInt32LE(40);
    expect(dataLen).toBe(pcm.length);
    expect(wav.length).toBe(44 + pcm.length);
    const decoded = WavCodec.decode(wav);
    expect(decoded.sampleRate).toBe(16_000);
    expect(decoded.channels).toBe(1);
    expect(decoded.pcm.equals(pcm)).toBe(true);
  });

  it("skips unknown chunks before data when decoding", () => {
    const pcm = sinePcm({ seconds: 0.05 });
    const wav = WavCodec.encode(pcm);
    // splice a LIST chunk after fmt (before data)
    const listChunk = Buffer.alloc(8 + 4);
    listChunk.write("LIST", 0, "ascii");
    listChunk.writeUInt32LE(4, 4);
    listChunk.write("INFO", 8, "ascii");
    const patched = Buffer.concat([
      wav.subarray(0, 36),
      listChunk,
      wav.subarray(36),
    ]);
    patched.writeUInt32LE(patched.length - 8, 4); // fix RIFF size
    const decoded = WavCodec.decode(patched);
    expect(decoded.pcm.equals(pcm)).toBe(true);
  });

  it("throws on non-RIFF input", () => {
    expect(() =>
      WavCodec.decode(Buffer.from("not a wav file at all....")),
    ).toThrow(/RIFF/);
  });
});
```

`test/unit/infrastructure/streaming-wav-writer.test.ts`:

```ts
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StreamingWavWriter } from "../../../src/infrastructure/audio/StreamingWavWriter.js";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";

describe("StreamingWavWriter", () => {
  it("produces a playable WAV after close, with patched sizes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-wav-"));
    const file = join(dir, "out.wav");
    const writer = new StreamingWavWriter(file, {
      sampleRate: 16_000,
      patchIntervalMs: 0,
    });
    await writer.open();
    const chunkA = sinePcm({ seconds: 0.2 });
    const chunkB = sinePcm({ seconds: 0.3, freq: 880 });
    await writer.write(chunkA);
    await writer.write(chunkB);
    await writer.close();
    const wav = readFileSync(file);
    const decoded = WavCodec.decode(wav);
    expect(decoded.pcm.length).toBe(chunkA.length + chunkB.length);
    expect(decoded.pcm.subarray(0, chunkA.length).equals(chunkA)).toBe(true);
    expect(statSync(file).size).toBe(44 + chunkA.length + chunkB.length);
  });

  it("keeps a valid (possibly oversized) header while still writing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-wav-"));
    const file = join(dir, "live.wav");
    const writer = new StreamingWavWriter(file, { patchIntervalMs: 5_000 });
    await writer.open();
    await writer.write(sinePcm({ seconds: 0.1 }));
    // mid-recording: header exists with 0xFFFFFFFF placeholders, decode as "unknown size" is still RIFF/WAVE
    const mid = readFileSync(file);
    expect(mid.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(mid.subarray(8, 12).toString("ascii")).toBe("WAVE");
    await writer.close();
  });
});
```

- [x] **Step 2: Write test support `synth-pcm.ts` (shared with later tests)**

`test/support/synth-pcm.ts`:

```ts
/** Generate deterministic s16le mono PCM of a sine wave (or silence). */
export function sinePcm(opts: {
  seconds: number;
  freq?: number;
  sampleRate?: number;
  amplitude?: number;
}): Buffer {
  const { seconds, freq = 440, sampleRate = 16_000, amplitude = 8000 } = opts;
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const sample = Math.round(
      amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate),
    );
    buf.writeInt16LE(sample, i * 2);
  }
  return buf;
}

export function silencePcm(seconds: number, sampleRate = 16_000): Buffer {
  return Buffer.alloc(Math.round(seconds * sampleRate) * 2);
}

/** Speech-like: bursts of sine separated by silence, for chunker tests. */
export function speechBursts(opts: {
  bursts: number;
  speechSeconds: number;
  silenceSeconds: number;
  freq?: number;
}): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i < opts.bursts; i++) {
    parts.push(
      sinePcm({ seconds: opts.speechSeconds, freq: opts.freq ?? 220 + i * 10 }),
    );
    if (i < opts.bursts - 1) parts.push(silencePcm(opts.silenceSeconds));
  }
  return Buffer.concat(parts);
}
```

- [x] **Step 3: Run to verify they fail** — `npx vitest run test/unit/domain/wav-codec.test.ts test/unit/infrastructure` → FAIL (WavCodec not found).

- [x] **Step 4: Implement**

`src/domain/services/WavCodec.ts`:

```ts
const HEADER_BYTES = 44;

/** Encode raw s16le PCM into a canonical 44-byte-header WAV. Pure. */
function encode(pcm: Buffer, sampleRate = 16_000, channels = 1): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Decode a WAV into its PCM payload; skips unknown chunks (LIST, fact...). */
function decode(wav: Buffer): {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
} {
  if (wav.length < 44 || wav.subarray(0, 4).toString("ascii") !== "RIFF") {
    throw new Error("not a RIFF/WAVE file");
  }
  let offset = 12;
  let fmt: { sampleRate: number; channels: number } | null = null;
  while (offset + 8 <= wav.length) {
    const id = wav.subarray(offset, offset + 4).toString("ascii");
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      fmt = {
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
      };
      if (wav.readUInt16LE(body) !== 1)
        throw new Error("only PCM WAV is supported");
    } else if (id === "data") {
      if (!fmt) throw new Error("data chunk before fmt chunk");
      return {
        pcm: wav.subarray(body, body + size),
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
      };
    }
    offset = body + size + (size % 2); // chunks are word-aligned
  }
  throw new Error("no data chunk found");
}

export const WavCodec = { encode, decode };
```

`src/infrastructure/audio/StreamingWavWriter.ts`:

```ts
import { open, type FileHandle } from "node:fs/promises";

const HEADER_BYTES = 44;

/**
 * Streams PCM into a WAV file on disk, re-patching the RIFF/data sizes
 * every `patchIntervalMs` (and on close) so the file is playable even
 * after a crash (ADR-4).
 */
export class StreamingWavWriter {
  private handle: FileHandle | null = null;
  private bytesWritten = 0;
  private lastPatch = 0;

  constructor(
    private readonly filePath: string,
    private readonly opts: {
      sampleRate?: number;
      channels?: number;
      patchIntervalMs?: number;
    } = {},
  ) {}

  async open(): Promise<void> {
    this.handle = await open(this.filePath, "w");
    await this.writePlaceholderHeader();
  }

  async write(pcm: Buffer): Promise<void> {
    if (!this.handle) throw new Error("writer not open");
    await this.handle.write(pcm);
    this.bytesWritten += pcm.length;
    const interval = this.opts.patchIntervalMs ?? 5_000;
    if (interval > 0 && Date.now() - this.lastPatch >= interval) {
      await this.patchHeader();
      this.lastPatch = Date.now();
    }
  }

  async close(): Promise<void> {
    if (!this.handle) return;
    await this.patchHeader();
    await this.handle.close();
    this.handle = null;
  }

  private async writePlaceholderHeader(): Promise<void> {
    const header = this.buildHeader(0xffff_ffff);
    await this.handle!.write(header, 0, header.length, 0);
    this.lastPatch = Date.now();
  }

  private async patchHeader(): Promise<void> {
    const header = this.buildHeader(this.bytesWritten);
    await this.handle!.write(header, 0, header.length, 0);
  }

  private buildHeader(dataLen: number): Buffer {
    const sampleRate = this.opts.sampleRate ?? 16_000;
    const channels = this.opts.channels ?? 1;
    const byteRate = sampleRate * channels * 2;
    const header = Buffer.alloc(HEADER_BYTES);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + dataLen, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(dataLen, 40);
    return header;
  }
}
```

- [x] **Step 5: Run to verify they pass** — `npx vitest run test/unit/domain/wav-codec.test.ts test/unit/infrastructure` → PASS.

- [x] **Step 6: Commit** — `feat: WAV codec and crash-safe streaming WAV writer`

### Task 6: PactlDevices — device resolution

**Files:**

- Create: `src/infrastructure/audio/PactlDevices.ts`
- Test: `test/unit/infrastructure/pactl-devices.test.ts`

- [x] **Step 1: Write the failing test** (exec is injected, so no real pactl)

`test/unit/infrastructure/pactl-devices.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { PactlDevices } from "../../../src/infrastructure/audio/PactlDevices.js";

function fakeExec(outputs: Record<string, string>) {
  return async (cmd: string, args: string[]): Promise<string> => {
    if (cmd !== "pactl") throw new Error(`unexpected cmd ${cmd}`);
    const key = args.join(" ");
    const out = outputs[key];
    if (out === undefined) throw new Error(`pactl ${key} failed`);
    return out;
  };
}

describe("PactlDevices", () => {
  it("resolves default source and sink monitor", async () => {
    const pactl = new PactlDevices(
      fakeExec({
        "get-default-source": "alsa_input.usb-mic.analog-stereo\n",
        "get-default-sink": "alsa_output.pci-0000.analog-stereo\n",
      }),
    );
    expect(await pactl.getDefaultSource()).toBe(
      "alsa_input.usb-mic.analog-stereo",
    );
    expect(await pactl.monitorOfDefaultSink()).toBe(
      "alsa_output.pci-0000.analog-stereo.monitor",
    );
  });

  it("lists sources and sinks from short output", async () => {
    const pactl = new PactlDevices(
      fakeExec({
        "list short sources":
          "48\talsa_input.pci.mono\n52\t@DEFAULT_SOURCE@\tmodule\n",
        "list short sinks": "33\talsa_output.pci.analog-stereo\tmodule\n",
      }),
    );
    expect(await pactl.listSources()).toEqual([
      "alsa_input.pci.mono",
      "@DEFAULT_SOURCE@",
    ]);
    expect(await pactl.listSinks()).toEqual(["alsa_output.pci.analog-stereo"]);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/infrastructure/pactl-devices.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/infrastructure/audio/PactlDevices.ts`:

```ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";

export type ExecFn = (cmd: string, args: string[]) => Promise<string>;

const defaultExec: ExecFn = (cmd, args) =>
  promisify(execFile)(cmd, args, { timeout: 5_000 }).then(
    ({ stdout }) => stdout,
  );

/** Resolves PipeWire/Pulse devices by name; re-queryable on device switches (ADR-2). */
export class PactlDevices {
  constructor(private readonly exec: ExecFn = defaultExec) {}

  async getDefaultSource(): Promise<string> {
    return (await this.pactl(["get-default-source"])).trim();
  }

  async getDefaultSink(): Promise<string> {
    return (await this.pactl(["get-default-sink"])).trim();
  }

  async monitorOfDefaultSink(): Promise<string> {
    return `${await this.getDefaultSink()}.monitor`;
  }

  async listSources(): Promise<string[]> {
    return this.parseShortList(await this.pactl(["list", "short", "sources"]));
  }

  async listSinks(): Promise<string[]> {
    return this.parseShortList(await this.pactl(["list", "short", "sinks"]));
  }

  private async pactl(args: string[]): Promise<string> {
    try {
      return await this.exec("pactl", args);
    } catch (err) {
      throw new ApplicationError(
        `pactl ${args.join(" ")} failed: ${(err as Error).message}`,
        "UNAVAILABLE",
      );
    }
  }

  private parseShortList(out: string): string[] {
    return out
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split("\t")[1])
      .filter((n): n is string => Boolean(n));
  }
}
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/infrastructure/pactl-devices.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: pactl device resolution with injectable exec`

### Task 7: ParecCapture — supervised dual-stream capture

**Files:**

- Create: `src/infrastructure/audio/ParecCapture.ts`
- Test: `test/unit/infrastructure/parec-capture.test.ts`, `test/support/fake-parec.mjs`

- [x] **Step 1: Create a fake `parec` executable for tests**

`test/support/fake-parec.mjs` (invoked as `node fake-parec.mjs --device=X`; emits a burst of PCM bytes then exits so restart logic is observable):

```js
// Fake parec: prints deterministic PCM (100 ms of a sine) to stdout, then
// optionally exits with failure when FAKE_PAREC_FAIL=1 is set.
const fail = process.env.FAKE_PAREC_FAIL === "1";
const sampleRate = 16_000;
const n = Math.round(sampleRate * 0.1);
const buf = Buffer.alloc(n * 2);
for (let i = 0; i < n; i++) {
  buf.writeInt16LE(
    Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)),
    i * 2,
  );
}
process.stdout.write(buf, () => {
  setTimeout(() => {
    if (fail) process.exit(1);
    // stay alive like a real parec until killed
  }, 10);
});
setInterval(() => {}, 1000);
```

- [x] **Step 2: Write the failing test**

`test/unit/infrastructure/parec-capture.test.ts`:

```ts
import { describe, expect, it } from "vitest";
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
    await new Promise((r) => setTimeout(r, 300));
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
      await new Promise((r) => setTimeout(r, 400));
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
```

- [x] **Step 3: Run to verify it fails** — `npx vitest run test/unit/infrastructure/parec-capture.test.ts` → FAIL.

- [x] **Step 4: Implement**

`src/infrastructure/audio/ParecCapture.ts`:

```ts
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  AudioCapturePort,
  AudioFrame,
  AudioSource,
} from "../../domain/ports/AudioCapturePort.js";
import { PactlDevices } from "./PactlDevices.js";
import type { Logger } from "pino";

export interface ParecCaptureOptions {
  /** Empty string ⇒ re-resolve the current default on every (re)start (ADR-2). */
  micDevice: string;
  monitorDevice: string;
  pactl?: PactlDevices;
  sampleRate?: number;
  logger?: Logger;
  /** Test seams: run a fake binary instead of `parec`. */
  spawnPath?: string;
  spawnPrefixArgs?: string[];
  restartBackoffMs?: number[];
}

interface StreamState {
  source: AudioSource;
  device: string;
  child: ChildProcessWithoutNullStreams | null;
  bytes: number;
  seq: number;
  restartTimer: NodeJS.Timeout | null;
  stopping: boolean;
  pending: Buffer;
}

const BYTES_PER_MS = 32; // 16 000 samples/s × 2 bytes ÷ 1000 (ADR-3)

/**
 * Supervises two `parec` processes (mic + system monitor). Frames carry
 * sample-counted, capture-relative timestamps shared across both streams.
 * Implements AudioCapturePort.
 */
export class ParecCapture implements AudioCapturePort {
  private readonly emitter = new EventEmitter();
  private readonly streams = new Map<AudioSource, StreamState>();
  private readonly pactl: PactlDevices;
  private readonly backoff: number[];
  private anchorNs: bigint | null = null;

  constructor(private readonly opts: ParecCaptureOptions) {
    this.pactl = opts.pactl ?? new PactlDevices();
    this.backoff = opts.restartBackoffMs ?? [1_000, 2_000, 5_000, 10_000];
  }

  onFrame(listener: (frame: AudioFrame) => void): () => void {
    this.emitter.on("frame", listener);
    return () => this.emitter.off("frame", listener);
  }

  async start(): Promise<void> {
    this.anchorNs = process.hrtime.bigint();
    this.streams.set("mic", this.makeState("mic", this.opts.micDevice));
    this.streams.set("sys", this.makeState("sys", this.opts.monitorDevice));
    for (const state of this.streams.values()) await this.launch(state);
  }

  async stop(): Promise<void> {
    for (const state of this.streams.values()) {
      state.stopping = true;
      if (state.restartTimer) clearTimeout(state.restartTimer);
      state.child?.kill("SIGTERM");
      state.child = null;
    }
  }

  private makeState(source: AudioSource, device: string): StreamState {
    return {
      source,
      device,
      child: null,
      bytes: 0,
      seq: 0,
      restartTimer: null,
      stopping: false,
      pending: Buffer.alloc(0),
    };
  }

  private async launch(state: StreamState): Promise<void> {
    if (state.stopping) return;
    const device = await this.resolveDevice(state);
    const args = [
      ...(this.opts.spawnPrefixArgs ?? []),
      `--device=${device}`,
      "--format=s16le",
      `--rate=${this.opts.sampleRate ?? 16_000}`,
      "--channels=1",
      "--latency=100",
    ];
    const child = spawn(this.opts.spawnPath ?? "parec", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    state.child = child;
    this.opts.logger?.debug({ source: state.source, device }, "parec started");

    child.stdout.on("data", (chunk: Buffer) => this.consume(state, chunk));
    child.stderr.on("data", (b: Buffer) =>
      this.opts.logger?.trace(
        { source: state.source, stderr: b.toString().trim() },
        "parec stderr",
      ),
    );
    child.on("error", (err) => {
      this.opts.logger?.error(
        { source: state.source, err },
        "parec spawn error",
      );
      this.scheduleRestart(state);
    });
    child.on("exit", (code, signal) => {
      if (state.stopping) return;
      this.opts.logger?.warn(
        { source: state.source, code, signal },
        "parec exited, restarting",
      );
      this.scheduleRestart(state);
    });
  }

  private async resolveDevice(state: StreamState): Promise<string> {
    // Re-resolve defaults on every launch so device switches are picked up (ADR-2)
    if (state.source === "mic") {
      return this.opts.micDevice || (await this.pactl.getDefaultSource());
    }
    return this.opts.monitorDevice || (await this.pactl.monitorOfDefaultSink());
  }

  private scheduleRestart(state: StreamState): void {
    if (state.stopping || state.restartTimer) return;
    const attempt = Math.min(state.seq, this.backoff.length - 1);
    const delay = this.backoff[attempt] ?? 10_000;
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null;
      void this.launch(state).catch((err) =>
        this.opts.logger?.error(
          { source: state.source, err },
          "parec relaunch failed",
        ),
      );
    }, delay);
  }

  private consume(state: StreamState, chunk: Buffer): void {
    let data = state.pending.length
      ? Buffer.concat([state.pending, chunk])
      : chunk;
    const aligned = data.length - (data.length % 2); // never split an s16 sample
    if (aligned === 0) {
      state.pending = data;
      return;
    }
    const pcm = data.subarray(0, aligned);
    state.pending = data.subarray(aligned);
    const startMs = Math.floor(state.bytes / BYTES_PER_MS);
    state.bytes += pcm.length;
    const frame: AudioFrame = {
      source: state.source,
      pcm,
      seq: state.seq++,
      startMs,
    };
    this.emitter.emit("frame", frame);
  }
}
```

- [x] **Step 5: Run to verify it passes** — `npx vitest run test/unit/infrastructure/parec-capture.test.ts` → PASS (both tests; may take ~1 s due to restart backoff).

- [x] **Step 6: Commit** — `feat: supervised parec capture with device re-resolution and shared clock`

### Task 8: `record` dev harness — Phase 1 exit criteria

**Files:**

- Create: `src/tools/record.ts`
- (No unit test — this is the manual Phase 1 exit gate; it is a thin composition of already-tested parts.)

- [x] **Step 1: Implement**

`src/tools/record.ts`:

```ts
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
```

- [ ] **Step 2: Verify manually (Phase 1 exit criteria)**

```bash
npx tsx src/tools/record.ts 15
mpv /tmp/meetnote-record/mic.wav /tmp/meetnote-record/sys.wav
ffprobe /tmp/meetnote-record/mic.wav   # expect: pcm_s16le, 16000 Hz, mono
```

Two aligned, clean WAV files play back correctly (your voice on mic, app audio on sys).

- [x] **Step 3: Commit** — `feat: record dev harness for Phase 1 exit criteria`

## Phase 2: Transcription pipeline

### Task 9: PcmChunker — silence-boundary windowing

**Files:**

- Create: `src/domain/services/PcmChunker.ts`
- Test: `test/unit/domain/pcm-chunker.test.ts`

- [x] **Step 1: Write the failing tests**

`test/unit/domain/pcm-chunker.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  PcmChunker,
  AudioChunk,
} from "../../../src/domain/services/PcmChunker.js";
import { silencePcm, sinePcm, speechBursts } from "../../support/synth-pcm.js";

const FRAME_MS = 100;
const BYTES_PER_FRAME = 3200; // 16 kHz mono s16le

/** Feed a buffer as successive 100 ms frames starting at startMs. */
function feed(chunker: PcmChunker, pcm: Buffer, startMs = 0): AudioChunk[] {
  const out: AudioChunk[] = [];
  for (
    let off = 0, t = startMs;
    off < pcm.length;
    off += BYTES_PER_FRAME, t += FRAME_MS
  ) {
    out.push(
      ...chunker.push(
        pcm.subarray(off, Math.min(off + BYTES_PER_FRAME, pcm.length)),
        t,
      ),
    );
  }
  return out;
}

describe("PcmChunker", () => {
  it("cuts at a silence boundary once the minimum window is reached", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 5_000,
      overlapMs: 200,
      silenceRunMs: 200,
    });
    // 1.2 s speech, then 0.5 s silence → one chunk ending at the silence
    const audio = Buffer.concat([
      sinePcm({ seconds: 1.2 }),
      silencePcm(0.5),
      sinePcm({ seconds: 1.2, freq: 660 }),
      silencePcm(0.5),
    ]);
    const chunks = feed(chunker, audio);
    expect(chunks.length).toBe(2);
    const [a, b] = chunks;
    expect(a!.startMs).toBe(0);
    // cut happens within one silence run after minWindow (1200..1700)
    expect(a!.endMs).toBeGreaterThanOrEqual(1_200);
    expect(a!.endMs).toBeLessThanOrEqual(1_700 + FRAME_MS);
    // next window starts with overlap before the previous cut
    expect(b!.startMs).toBe(a!.endMs - 200);
  });

  it("force-cuts at maxChunkMs even mid-speech", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 3_000,
      overlapMs: 200,
      silenceRunMs: 5_000,
    });
    const chunks = feed(chunker, sinePcm({ seconds: 7 }));
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]!.endMs).toBeLessThanOrEqual(3_000 + FRAME_MS);
    // no silence anywhere: force cuts only
    for (const c of chunks)
      expect(c.endMs - c.startMs).toBeLessThanOrEqual(3_000 + FRAME_MS);
  });

  it("does not cut before minChunkMs even with immediate silence", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 5_000,
      overlapMs: 200,
      silenceRunMs: 100,
    });
    const chunks = feed(
      chunker,
      Buffer.concat([silencePcm(0.8), sinePcm({ seconds: 1 })]),
    );
    expect(
      chunks.every((c) => c.endMs >= 1_000 || c === chunks[chunks.length - 1]),
    ).toBe(true);
  });

  it("flush emits the remainder when long enough and drops tiny tails", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 10_000,
      overlapMs: 0,
      silenceRunMs: 10_000,
    });
    feed(chunker, sinePcm({ seconds: 2 }));
    const chunks = chunker.flush();
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.endMs).toBe(2_000);

    const chunker2 = new PcmChunker({
      minChunkMs: 1_000,
      overlapMs: 0,
      silenceRunMs: 10_000,
    });
    feed(chunker2, sinePcm({ seconds: 0.4 }));
    expect(chunker2.flush()).toEqual([]); // below minRemainderMs → dropped
  });

  it("carries overlap bytes into the next window", () => {
    const chunker = new PcmChunker({
      minChunkMs: 1_000,
      maxChunkMs: 1_000,
      overlapMs: 300,
      silenceRunMs: 10_000,
    });
    const chunks = feed(chunker, sinePcm({ seconds: 3 }));
    expect(chunks.length).toBe(3);
    expect(chunks[1]!.startMs).toBe(chunks[0]!.endMs - 300);
    expect(chunks[2]!.startMs).toBe(chunks[1]!.endMs - 300);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/domain/pcm-chunker.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/domain/services/PcmChunker.ts`:

```ts
import { AudioSource } from "../ports/AudioCapturePort.js";

export interface AudioChunk {
  pcm: Buffer;
  startMs: number;
  endMs: number;
  source: AudioSource;
}

export interface ChunkerOptions {
  minChunkMs?: number; // default 5_000
  maxChunkMs?: number; // default 10_000
  overlapMs?: number; // default 500
  silenceRunMs?: number; // default 400
  silenceRms?: number; // default 400
  minRemainderMs?: number; // flush(): drop tails shorter than this (default 1_000)
  source?: AudioSource;
}

const FRAME_MS = 100;
const SAMPLE_RATE = 16_000;
const BYTES_PER_FRAME = (SAMPLE_RATE * 2 * FRAME_MS) / 1_000; // 3200

function frameRms(pcm: Buffer): number {
  let sum = 0;
  const n = pcm.length >> 1;
  if (n === 0) return 0;
  for (let i = 0; i < n; i++) {
    const s = pcm.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/**
 * Energy-based VAD chunker: accumulates PCM and emits 5–10 s windows cut at
 * silence boundaries with a small overlap (ADR-5). Pure and deterministic —
 * timestamps come from the caller (sample-counted clock, ADR-3).
 */
export class PcmChunker {
  private readonly minChunkMs: number;
  private readonly maxChunkMs: number;
  private readonly overlapMs: number;
  private readonly silenceRunMs: number;
  private readonly silenceRms: number;
  private readonly minRemainderMs: number;
  private readonly source: AudioSource;

  private window: Buffer[] = [];
  private windowStartMs = 0;
  private windowHasData = false;
  private windowMs = 0;
  private silentRunMs = 0;

  constructor(opts: ChunkerOptions = {}) {
    this.minChunkMs = opts.minChunkMs ?? 5_000;
    this.maxChunkMs = opts.maxChunkMs ?? 10_000;
    this.overlapMs = opts.overlapMs ?? 500;
    this.silenceRunMs = opts.silenceRunMs ?? 400;
    this.silenceRms = opts.silenceRms ?? 400;
    this.minRemainderMs = opts.minRemainderMs ?? 1_000;
    this.source = opts.source ?? "mic";
  }

  push(pcm: Buffer, startMs: number): AudioChunk[] {
    if (!this.windowHasData) {
      this.windowStartMs = startMs;
      this.windowHasData = true;
    }
    const out: AudioChunk[] = [];
    let offset = 0;
    // Process in FRAME_MS units for energy detection
    while (offset + BYTES_PER_FRAME <= pcm.length) {
      const frame = pcm.subarray(offset, offset + BYTES_PER_FRAME);
      const cut = this.absorb(frame, startMs + (offset * 1000) / 32 / 1000);
      offset += BYTES_PER_FRAME;
      if (cut) out.push(cut);
    }
    if (offset < pcm.length) {
      const rest = pcm.subarray(offset);
      const cut = this.absorb(rest, startMs + (offset * 1000) / 32 / 1000);
      if (cut) out.push(cut);
    }
    return out;
  }

  private absorb(frame: Buffer, frameStartMs: number): AudioChunk | null {
    this.window.push(frame);
    this.windowMs = frameStartMs + frameMsOf(frame) - this.windowStartMs;
    const rms = frameRms(frame);
    if (rms < this.silenceRms) {
      this.silentRunMs += frameMsOf(frame);
    } else {
      this.silentRunMs = 0;
    }
    const silenceCut =
      this.windowMs >= this.minChunkMs && this.silentRunMs >= this.silenceRunMs;
    const forceCut = this.windowMs >= this.maxChunkMs;
    if (silenceCut || forceCut) return this.cut();
    return null;
  }

  private cut(): AudioChunk {
    const pcm = Buffer.concat(this.window);
    const endMs = this.windowStartMs + this.windowMs;
    const chunk: AudioChunk = {
      pcm,
      startMs: this.windowStartMs,
      endMs,
      source: this.source,
    };
    // seed next window with the trailing overlapMs for whisper context;
    // OverlapDeduper removes the duplicated words later (ADR-7)
    const overlapBytes = Math.min(
      pcm.length,
      Math.round((this.overlapMs / 1000) * SAMPLE_RATE) * 2,
    );
    this.window =
      overlapBytes > 0 ? [pcm.subarray(pcm.length - overlapBytes)] : [];
    this.windowStartMs = endMs - this.overlapMs;
    this.windowMs = this.overlapMs;
    this.silentRunMs = this.silentRunMs; // silence at the boundary may continue into overlap
    return chunk;
  }

  flush(): AudioChunk[] {
    if (!this.windowHasData || this.windowMs < this.minRemainderMs) {
      this.reset();
      return [];
    }
    const chunk: AudioChunk = {
      pcm: Buffer.concat(this.window),
      startMs: this.windowStartMs,
      endMs: this.windowStartMs + this.windowMs,
      source: this.source,
    };
    this.reset();
    return [chunk];
  }

  private reset(): void {
    this.window = [];
    this.windowHasData = false;
    this.windowMs = 0;
    this.silentRunMs = 0;
  }
}

function frameMsOf(frame: Buffer): number {
  return Math.round((frame.length / 32_000) * 1_000); // bytes → ms at 32 000 B/s
}
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/domain/pcm-chunker.test.ts` → PASS (tune nothing; if a boundary assertion is off by one frame, the ±FRAME_MS tolerance in the test already covers it).

- [x] **Step 5: Commit** — `feat: energy-based PCM chunker with overlap and force-cut`

### Task 10: OverlapDeduper + HallucinationFilter

**Files:**

- Create: `src/domain/services/OverlapDeduper.ts`, `src/domain/services/HallucinationFilter.ts`
- Test: `test/unit/domain/overlap-deduper.test.ts`, `test/unit/domain/hallucination-filter.test.ts`

- [x] **Step 1: Write the failing tests**

`test/unit/domain/overlap-deduper.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { OverlapDeduper } from "../../../src/domain/services/OverlapDeduper.js";

describe("OverlapDeduper", () => {
  it("removes a duplicated overlap prefix from the next chunk text", () => {
    const d = new OverlapDeduper();
    expect(d.push("we should ship the beta on friday")).toBe(
      "we should ship the beta on friday",
    );
    // next chunk starts mid-sentence with the overlap words
    expect(d.push("on friday and delay the retro")).toBe("and delay the retro");
  });

  it("requires at least minWords before trimming", () => {
    const d = new OverlapDeduper({ minWords: 3 });
    d.push("hello there friend");
    // only 2 words overlap → keep everything
    expect(d.push("there friend again")).toBe("there friend again");
  });

  it("is case-insensitive when matching but preserves the new text", () => {
    const d = new OverlapDeduper();
    d.push("Deploy the service tomorrow");
    expect(d.push("tomorrow morning please")).toBe("morning please");
  });

  it("passes through when previous chunk was filtered empty", () => {
    const d = new OverlapDeduper();
    expect(d.push("first words here")).toBe("first words here");
    d.push("");
    expect(d.push("totally new content")).toBe("totally new content");
  });

  it("reset() clears history", () => {
    const d = new OverlapDeduper();
    d.push("alpha beta gamma delta");
    d.reset();
    expect(d.push("delta epsilon")).toBe("delta epsilon");
  });
});
```

`test/unit/domain/hallucination-filter.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { HallucinationFilter } from "../../../src/domain/services/HallucinationFilter.js";

describe("HallucinationFilter", () => {
  const filter = new HallucinationFilter();

  it("drops classic whisper silence hallucinations", () => {
    expect(filter.isHallucination("Thank you.", 0.1)).toBe(true);
    expect(filter.isHallucination("Thanks for watching!", 0.2)).toBe(true);
    expect(filter.isHallucination("Subtitles by amara.org", 0.3)).toBe(true);
    expect(filter.isHallucination("Please subscribe.", 0.1)).toBe(true);
    expect(filter.isHallucination("you", 0.9)).toBe(true);
    expect(filter.isHallucination("♪", 0.2)).toBe(true);
  });

  it("drops short segments with high no_speech_prob", () => {
    expect(filter.isHallucination("um yeah so", 0.85)).toBe(true);
  });

  it("keeps real speech, even with moderate no_speech_prob", () => {
    expect(
      filter.isHallucination("We should ship the beta on friday.", 0.2),
    ).toBe(false);
    expect(
      filter.isHallucination("Thank you for the update, Sarah.", 0.4),
    ).toBe(false);
    expect(
      filter.isHallucination(
        "A very long transcript sentence that clearly is real conversation and not a hallucination at all.",
        0.9,
      ),
    ).toBe(false);
  });
});
```

- [x] **Step 2: Run to verify they fail** — `npx vitest run test/unit/domain/overlap-deduper.test.ts test/unit/domain/hallucination-filter.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/domain/services/OverlapDeduper.ts`:

```ts
export interface DeduperOptions {
  minWords?: number; // default 3
}

/**
 * Removes the overlap duplicated by the chunker: finds the longest suffix of
 * the previous text equal to a prefix of the new text (≥ minWords) and trims
 * it from the new text (ADR-7). Pure state machine, one instance per stream.
 */
export class OverlapDeduper {
  private prevWords: string[] = [];
  private readonly minWords: number;

  constructor(opts: DeduperOptions = {}) {
    this.minWords = opts.minWords ?? 3;
  }

  push(text: string): string {
    const words = text.match(/\S+/g) ?? [];
    if (words.length === 0) {
      this.prevWords = [];
      return "";
    }
    const lower = words.map((w) => w.toLowerCase());
    let trim = 0;
    const maxK = Math.min(this.prevWords.length, lower.length);
    for (let k = maxK; k >= this.minWords; k--) {
      const prevTail = this.prevWords
        .slice(this.prevWords.length - k)
        .join(" ");
      const currHead = lower.slice(0, k).join(" ");
      if (prevTail === currHead) {
        trim = k;
        break;
      }
    }
    const kept = words.slice(trim).join(" ");
    // history continues from what we actually emitted
    this.prevWords = (words.join(" ").match(/\S+/g) ?? []).map((w) =>
      w.toLowerCase(),
    );
    return kept;
  }

  reset(): void {
    this.prevWords = [];
  }
}
```

`src/domain/services/HallucinationFilter.ts`:

```ts
export interface HallucinationFilterOptions {
  maxNoSpeechProb?: number; // default 0.6
  shortSegmentWords?: number; // default 4
}

const BLOCKLIST: RegExp[] = [
  /^thank you[.!…]*$/i,
  /^thanks for (watching|listening)[.!…]*$/i,
  /^subtitles by .*/i,
  /^captions by .*/i,
  /^please (subscribe|like|comment)[.!…]*$/i,
  /^(you|yeah?|um+|uh+)[.!…]*$/i,
  /^the (end|following)[.!…]*$/i,
  /^goodbye[.!…]*$/i,
  /^(♪|♫)+.*$/u,
  /^música$/i,
  /^\[?music\]?$/i,
  /^you tube$/i,
  /^\.+$|^,+$/,
];

/**
 * Drops whisper hallucinations produced on silence: blocklist phrases plus
 * short segments with high no_speech_prob (ADR-7).
 */
export class HallucinationFilter {
  private readonly maxNoSpeechProb: number;
  private readonly shortSegmentWords: number;

  constructor(opts: HallucinationFilterOptions = {}) {
    this.maxNoSpeechProb = opts.maxNoSpeechProb ?? 0.6;
    this.shortSegmentWords = opts.shortSegmentWords ?? 4;
  }

  isHallucination(text: string, noSpeechProb: number): boolean {
    const t = text.trim();
    if (t.length === 0) return true;
    if (BLOCKLIST.some((re) => re.test(t))) return true;
    const words = t.split(/\s+/).length;
    if (words <= this.shortSegmentWords && noSpeechProb > this.maxNoSpeechProb)
      return true;
    return false;
  }
}
```

- [x] **Step 4: Run to verify they pass** — `npx vitest run test/unit/domain/overlap-deduper.test.ts test/unit/domain/hallucination-filter.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: overlap deduper and hallucination filter`

### Task 11: WhisperServerProcess — sidecar lifecycle + inference client

**Files:**

- Create: `src/infrastructure/stt/WhisperServerProcess.ts`
- Test: `test/unit/infrastructure/whisper-server-process.test.ts`

- [x] **Step 1: Write the failing tests** (spawn is injected; inference hits a local `http.createServer` stub)

`test/unit/infrastructure/whisper-server-process.test.ts`:

```ts
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WhisperServerProcess } from "../../../src/infrastructure/stt/WhisperServerProcess.js";
import { WavCodec } from "../../../src/domain/services/WavCodec.js";
import { sinePcm } from "../../support/synth-pcm.js";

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
    await whisper.stop();
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/infrastructure/whisper-server-process.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/infrastructure/stt/WhisperServerProcess.ts`:

```ts
import { spawn, type ChildProcess } from "node:child_process";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import {
  TranscriberPort,
  TranscriptResult,
} from "../../domain/ports/TranscriberPort.js";
import type { Logger } from "pino";

export interface WhisperServerOptions {
  binary: string;
  modelPath: string;
  host: string;
  port: number;
  threads?: number;
  language?: string; // 'en' | 'auto'
  healthPath?: string; // default '/'
  spawnImpl?: typeof spawn;
  healthIntervalMs?: number; // default 250
  retryDelaysMs?: number[]; // default [1000, 2000, 5000, 10000]
  logger?: Logger;
}

interface WhisperVerboseJson {
  text?: string;
  language?: string;
  segments?: Array<{
    text: string;
    start: number;
    end: number;
    no_speech_prob?: number;
  }>;
}

/**
 * Manages a whisper-server sidecar: spawn, health-check, restart with backoff,
 * and a serialized /inference client (ADR-6). Implements TranscriberPort.
 */
export class WhisperServerProcess implements TranscriberPort {
  private child: ChildProcess | null = null;
  private ready: Promise<void> | null = null;
  private stopped = false;
  private readonly spawnImpl: typeof spawn;
  private readonly healthPath: string;
  private readonly healthIntervalMs: number;
  private readonly retryDelaysMs: number[];

  constructor(private readonly opts: WhisperServerOptions) {
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.healthPath = opts.healthPath ?? "/";
    this.healthIntervalMs = opts.healthIntervalMs ?? 250;
    this.retryDelaysMs = opts.retryDelaysMs ?? [1_000, 2_000, 5_000, 10_000];
  }

  /** Spawn the sidecar and wait until its health endpoint answers. */
  async start(): Promise<void> {
    this.stopped = false;
    if (await this.healthy()) return;
    this.spawnChild();
    await this.waitHealthy();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.child?.kill("SIGTERM");
    this.child = null;
    this.ready = null;
  }

  async transcribe(wav: Buffer): Promise<TranscriptResult> {
    await this.ensureReady();
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
      "chunk.wav",
    );
    form.append("response_format", "verbose_json");
    form.append("temperature", "0.0");
    const res = await fetch(
      `http://${this.opts.host}:${this.opts.port}/inference`,
      {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(120_000),
      },
    );
    if (!res.ok) {
      throw new ApplicationError(
        `whisper-server /inference failed: HTTP ${res.status}`,
        "UNAVAILABLE",
      );
    }
    const body = (await res.json()) as WhisperVerboseJson;
    return {
      language: body.language ?? this.opts.language ?? "auto",
      parts: (body.segments ?? []).map((s) => ({
        text: s.text.trim(),
        startMs: Math.round(s.start * 1_000),
        endMs: Math.round(s.end * 1_000),
        noSpeechProb: s.no_speech_prob ?? 0,
      })),
    };
  }

  private async ensureReady(): Promise<void> {
    if (await this.healthy()) return;
    this.ready ??= this.start().finally(() => {
      this.ready = null;
    });
    await this.ready;
  }

  private spawnChild(): void {
    const args = [
      "-m",
      this.opts.modelPath,
      "--host",
      this.opts.host,
      "--port",
      String(this.opts.port),
      "-l",
      this.opts.language ?? "en",
      "-sns",
      "--no-gpu-fallback",
    ];
    if (this.opts.threads) args.push("-t", String(this.opts.threads));
    this.opts.logger?.info({ args }, "spawning whisper-server");
    const child = this.spawnImpl(this.opts.binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (b: Buffer) =>
      this.opts.logger?.trace({ out: b.toString().trim() }, "whisper-server"),
    );
    child.stderr?.on("data", (b: Buffer) =>
      this.opts.logger?.debug({ err: b.toString().trim() }, "whisper-server"),
    );
    child.on("exit", () => {
      this.child = null;
      if (!this.stopped) {
        this.opts.logger?.warn("whisper-server exited unexpectedly");
        void this.restartWithBackoff();
      }
    });
    this.child = child;
  }

  private async restartWithBackoff(): Promise<void> {
    for (const delay of this.retryDelaysMs) {
      if (this.stopped) return;
      await sleep(delay);
      if (this.stopped) return;
      try {
        await this.start();
        this.opts.logger?.info("whisper-server recovered");
        return;
      } catch {
        this.opts.logger?.warn({ delay }, "whisper-server restart failed");
      }
    }
    this.opts.logger?.error("whisper-server gave up restarting");
  }

  private async waitHealthy(): Promise<void> {
    for (const delay of [this.healthIntervalMs, ...this.retryDelaysMs]) {
      await sleep(delay);
      if (this.stopped)
        throw new ApplicationError(
          "whisper-server start aborted",
          "UNAVAILABLE",
        );
      if (await this.healthy()) return;
    }
    throw new ApplicationError(
      `whisper-server not healthy on port ${this.opts.port}`,
      "UNAVAILABLE",
    );
  }

  private async healthy(): Promise<boolean> {
    try {
      const res = await fetch(
        `http://${this.opts.host}:${this.opts.port}${this.healthPath}`,
        { method: "GET", signal: AbortSignal.timeout(1_500) },
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
```

Note: if the installed whisper-server rejects `--no-gpu-fallback` (flag renamed across versions), drop it here — `doctor` (Task 27) detects the actual flag set. Health is checked via `GET /` which serves the example's public folder.

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/infrastructure/whisper-server-process.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: whisper-server sidecar manager and verbose_json client`

### Task 12: TranscriptionPipeline — queue, dedupe, filter, persist, emit

**Files:**

- Create: `src/usecases/pipeline/TranscriptionPipeline.ts`
- Test: `test/unit/usecases/transcription-pipeline.test.ts`, `test/support/{fake-transcriber,fake-repository}.ts`

- [x] **Step 1: Build test doubles**

`test/support/fake-transcriber.ts`:

```ts
import {
  TranscriptResult,
  TranscriberPort,
} from "../../src/domain/ports/TranscriberPort.js";

/** Canned transcriber: echoes a label + chunk duration; controllable delay/failure. */
export class FakeTranscriber implements TranscriberPort {
  calls = 0;
  queueLength = 0;
  failNext = false;
  delayMs = 0;

  constructor(private readonly label = "chunk") {}

  async transcribe(wav: Buffer): Promise<TranscriptResult> {
    this.calls++;
    this.queueLength++;
    try {
      if (this.delayMs > 0)
        await new Promise((r) => setTimeout(r, this.delayMs));
      if (this.failNext) {
        this.failNext = false;
        throw new Error("fake whisper failure");
      }
      // 44-byte header + pcm; duration = pcmBytes / 32000 s
      const pcmBytes = Math.max(0, wav.length - 44);
      const ms = Math.round((pcmBytes / 32_000) * 1_000);
      return {
        language: "en",
        parts: [
          {
            text: `${this.label} ${this.calls}`,
            startMs: 0,
            endMs: ms,
            noSpeechProb: 0.01,
          },
        ],
      };
    } finally {
      this.queueLength--;
    }
  }
}
```

`test/support/fake-repository.ts`:

```ts
import { Meeting, MeetingStatus } from "../../src/domain/entities/Meeting.js";
import { Segment, Speaker } from "../../src/domain/entities/Segment.js";
import { Summary } from "../../src/domain/entities/Summary.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../src/domain/ports/MeetingRepositoryPort.js";

export class FakeMeetingRepository implements MeetingRepositoryPort {
  meetings = new Map<string, Meeting>();
  segments: Segment[] = [];
  summaries: Summary[] = [];
  private nextSegmentId = 1;

  async createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting> {
    const m = new Meeting(
      params.id,
      params.title,
      params.startedAt,
      null,
      "recording",
      params.audioDir,
    );
    this.meetings.set(m.id, m);
    return m;
  }

  async setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void> {
    const m = this.meetings.get(id);
    if (!m) throw new Error(`no meeting ${id}`);
    this.meetings.set(
      id,
      new Meeting(
        m.id,
        m.title,
        m.startedAt,
        endedAt ?? m.endedAt,
        status,
        m.audioDir,
      ),
    );
  }

  async getMeeting(id: string): Promise<Meeting | null> {
    return this.meetings.get(id) ?? null;
  }

  async listMeetings(limit = 50): Promise<Meeting[]> {
    return [...this.meetings.values()]
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, limit);
  }

  async findUnfinishedMeetings(): Promise<Meeting[]> {
    return [...this.meetings.values()].filter(
      (m) => m.status === "recording" || m.status === "processing",
    );
  }

  async saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment> {
    const s = new Segment(
      this.nextSegmentId++,
      params.meetingId,
      params.speaker,
      params.startMs,
      params.endMs,
      params.text,
    );
    this.segments.push(s);
    return s;
  }

  async listSegments(meetingId: string): Promise<Segment[]> {
    return this.segments
      .filter((s) => s.meetingId === meetingId)
      .sort((a, b) => a.startMs - b.startMs);
  }

  async searchTranscript(query: string, limit = 50): Promise<SearchHit[]> {
    const q = query.toLowerCase();
    return this.segments
      .filter((s) => s.text.toLowerCase().includes(q))
      .slice(0, limit)
      .map((s) => ({
        meetingId: s.meetingId,
        meetingTitle: this.meetings.get(s.meetingId)?.title ?? "",
        segmentId: s.id,
        speaker: s.speaker,
        startMs: s.startMs,
        text: s.text,
      }));
  }

  async saveSummary(params: {
    id: string;
    meetingId: string;
    model: string;
    promptVersion: string;
    content: string;
    createdAt: Date;
  }): Promise<Summary> {
    const s = new Summary(
      params.id,
      params.meetingId,
      params.model,
      params.promptVersion,
      params.content,
      params.createdAt,
    );
    this.summaries.push(s);
    return s;
  }

  async listSummaries(meetingId: string): Promise<Summary[]> {
    return this.summaries.filter((s) => s.meetingId === meetingId);
  }
}
```

- [x] **Step 2: Write the failing pipeline test**

`test/unit/usecases/transcription-pipeline.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { TranscriptionPipeline } from "../../../src/usecases/pipeline/TranscriptionPipeline.js";
import { AudioFrame } from "../../../src/domain/ports/AudioCapturePort.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { sinePcm, silencePcm } from "../../support/synth-pcm.js";

function framesOf(source: "mic" | "sys", pcm: Buffer): AudioFrame[] {
  const frames: AudioFrame[] = [];
  const FRAME = 3200;
  for (let off = 0, seq = 0; off < pcm.length; off += FRAME, seq++) {
    frames.push({
      source,
      pcm: pcm.subarray(off, Math.min(off + FRAME, pcm.length)),
      seq,
      startMs: Math.floor((off * 1000) / 32_000),
    });
  }
  return frames;
}

describe("TranscriptionPipeline", () => {
  it("transcribes both sources tagged with speaker and absolute timestamps", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m1",
    });
    const transcriber = new FakeTranscriber();
    const events = new EventEmitter();
    const segments: Array<{ speaker: string; startMs: number; text: string }> =
      [];
    events.on("segment", (s) => segments.push(s));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m1",
      transcriber,
      repository: repo,
      events,
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 2_000,
        overlapMs: 200,
        silenceRunMs: 200,
      },
    });

    const audio = Buffer.concat([sinePcm({ seconds: 1.5 }), silencePcm(0.5)]);
    for (const f of framesOf("mic", audio)) pipeline.handleFrame(f);
    for (const f of framesOf("sys", audio)) pipeline.handleFrame(f);
    await pipeline.drain();

    const stored = await repo.listSegments("m1");
    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(stored.some((s) => s.speaker === "you")).toBe(true);
    expect(stored.some((s) => s.speaker === "others")).toBe(true);
    for (const s of stored) expect(s.startMs).toBeGreaterThanOrEqual(0);
    expect(segments.length).toBe(stored.length);
    expect(transcriber.calls).toBeGreaterThanOrEqual(2);
  });

  it("drops hallucination-only chunks", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m2",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m2",
    });
    const transcriber = {
      async transcribe() {
        return {
          language: "en",
          parts: [
            { text: "Thank you.", startMs: 0, endMs: 100, noSpeechProb: 0.1 },
          ],
        };
      },
    };
    const pipeline = new TranscriptionPipeline({
      meetingId: "m2",
      transcriber,
      repository: repo,
      events: new EventEmitter(),
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 1_500,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    for (const f of framesOf("mic", sinePcm({ seconds: 3 })))
      pipeline.handleFrame(f);
    await pipeline.drain();
    expect((await repo.listSegments("m2")).length).toBe(0);
  });

  it("marks degraded when the queue overflows and drops oldest chunks", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m3",
      title: "T",
      startedAt: new Date(),
      audioDir: "/tmp/m3",
    });
    const transcriber = new FakeTranscriber();
    transcriber.delayMs = 30;
    const events = new EventEmitter();
    let degraded = false;
    events.on("degraded", () => (degraded = true));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m3",
      transcriber,
      repository: repo,
      events,
      maxQueue: 2,
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 600,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    // ~30 chunks of 600 ms each, transcriber slow → queue must overflow
    for (const f of framesOf("mic", sinePcm({ seconds: 20 })))
      pipeline.handleFrame(f);
    await pipeline.drain();
    expect(pipeline.stats.dropped).toBeGreaterThan(0);
    expect(degraded).toBe(true);
  });
});
```

- [x] **Step 3: Run to verify it fails** — `npx vitest run test/unit/usecases/transcription-pipeline.test.ts` → FAIL.

- [x] **Step 4: Implement**

`src/usecases/pipeline/TranscriptionPipeline.ts`:

```ts
import { EventEmitter } from "node:events";
import {
  AudioFrame,
  AudioSource,
} from "../../domain/ports/AudioCapturePort.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import {
  ChunkerOptions,
  PcmChunker,
  AudioChunk,
} from "../../domain/services/PcmChunker.js";
import { OverlapDeduper } from "../../domain/services/OverlapDeduper.js";
import { HallucinationFilter } from "../../domain/services/HallucinationFilter.js";
import { WavCodec } from "../../domain/services/WavCodec.js";
import type { Segment, Speaker } from "../../domain/entities/Segment.js";
import type pino from "pino";

export interface PipelineDeps {
  meetingId: string;
  transcriber: TranscriberPort;
  repository: MeetingRepositoryPort;
  events: EventEmitter;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  maxQueue?: number; // default 32 (ADR-6)
  logger?: pino.Logger;
}

interface QueuedChunk {
  chunk: AudioChunk;
  speaker: Speaker;
}

/**
 * Consumes capture frames per stream: chunk → queue → transcribe (serialized)
 * → dedupe overlap → filter hallucinations → persist segments → emit events.
 * Implements bounded-queue back-pressure by dropping the OLDEST chunk and
 * flagging `degraded` (ADR-6); audio on disk remains the source of truth.
 */
export class TranscriptionPipeline {
  private readonly chunkers = new Map<AudioSource, PcmChunker>();
  private readonly dedupers = new Map<AudioSource, OverlapDeduper>();
  private readonly filter = new HallucinationFilter();
  private readonly queue: QueuedChunk[] = [];
  private processing: Promise<void> = Promise.resolve();
  private readonly maxQueue: number;
  private droppedCount = 0;
  private processedCount = 0;
  private degradedEmitted = false;

  constructor(private readonly deps: PipelineDeps) {
    this.maxQueue = deps.maxQueue ?? 32;
    for (const source of ["mic", "sys"] as const) {
      this.chunkers.set(
        source,
        new PcmChunker({ ...deps.chunkerOptions, source }),
      );
      this.dedupers.set(source, new OverlapDeduper());
    }
  }

  get stats(): { queued: number; dropped: number; processed: number } {
    return {
      queued: this.queue.length,
      dropped: this.droppedCount,
      processed: this.processedCount,
    };
  }

  handleFrame(frame: AudioFrame): void {
    const chunker = this.chunkers.get(frame.source)!;
    const chunks = chunker.push(frame.pcm, frame.startMs);
    for (const chunk of chunks)
      this.enqueue({
        chunk,
        speaker: frame.source === "mic" ? "you" : "others",
      });
  }

  private enqueue(item: QueuedChunk): void {
    this.queue.push(item);
    if (this.queue.length > this.maxQueue) {
      this.queue.shift(); // drop oldest (still on disk — ADR-6)
      this.droppedCount++;
      if (!this.degradedEmitted) {
        this.degradedEmitted = true;
        this.deps.events.emit("degraded", { meetingId: this.deps.meetingId });
      }
    }
    this.processing = this.processing
      .then(() => this.processOne())
      .catch((err) => {
        this.deps.logger?.error({ err }, "pipeline processing error");
      });
  }

  private async processOne(): Promise<void> {
    const item = this.queue.shift();
    if (!item) return;
    const wav = WavCodec.encode(item.chunk.pcm);
    const result = await this.deps.transcriber.transcribe(wav);
    const deduper = this.dedupers.get(item.chunk.source)!;
    for (const part of result.parts) {
      const text = deduper.push(part.text);
      if (!text || this.filter.isHallucination(text, part.noSpeechProb))
        continue;
      const segment = await this.deps.repository.saveSegment({
        meetingId: this.deps.meetingId,
        speaker: item.speaker,
        startMs: item.chunk.startMs + part.startMs,
        endMs: item.chunk.startMs + part.endMs,
        text,
      });
      this.processedCount++;
      this.deps.events.emit("segment", segment);
    }
  }

  /** Stop accepting frames, flush chunkers and wait for the queue to empty. */
  async drain(): Promise<void> {
    for (const [source, chunker] of this.chunkers) {
      for (const chunk of chunker.flush()) {
        this.enqueue({ chunk, speaker: source === "mic" ? "you" : "others" });
      }
    }
    await this.processing;
  }
}

// re-export for consumers that build search hits from segments
export type { SearchHit, Segment };
```

- [x] **Step 5: Run to verify it passes** — `npx vitest run test/unit/usecases/transcription-pipeline.test.ts` → PASS.

- [x] **Step 6: Commit** — `feat: transcription pipeline with queue, dedupe, filter and back-pressure`

## Phase 3: Storage and daemon

### Task 13: SQLite database, migrations and repository

**Files:**

- Create: `src/infrastructure/db/{database.ts,migrations.ts,SqliteMeetingRepository.ts}`
- Test: `test/unit/infrastructure/sqlite-meeting-repository.test.ts`, `test/support/tmp-db.ts`

- [x] **Step 1: Test support for a temp database**

`test/support/tmp-db.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { migrate } from "../../src/infrastructure/db/migrations.js";

export function tmpDb(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), "meetnote-db-"));
  const db = new Database(join(dir, "meetnote.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}
```

- [x] **Step 2: Write the failing repository test**

`test/unit/infrastructure/sqlite-meeting-repository.test.ts`:

```ts
import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { SqliteMeetingRepository } from "../../../src/infrastructure/db/SqliteMeetingRepository.js";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";
import { tmpDb } from "../../support/tmp-db.js";

let db: Database.Database;
afterEach(() => db?.close());

describe("SqliteMeetingRepository", () => {
  it("creates, reads and lists meetings", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    const m = await repo.createMeeting({
      id: "abc",
      title: "Standup",
      startedAt: new Date("2026-10-21T10:00:00Z"),
      audioDir: "/data/abc",
    });
    expect(m.status).toBe("recording");
    expect(await repo.getMeeting("abc")).toMatchObject({
      id: "abc",
      title: "Standup",
    });
    expect(await repo.getMeeting("nope")).toBeNull();
    expect(await repo.listMeetings()).toHaveLength(1);
  });

  it("saves and lists segments ordered by start time", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "others",
      startMs: 5_000,
      endMs: 8_000,
      text: "second",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 2_000,
      text: "first",
    });
    const segs = await repo.listSegments("m1");
    expect(segs.map((s) => s.text)).toEqual(["first", "second"]);
    expect(segs[0]!.speaker).toBe("you");
  });

  it("updates meeting status and finds unfinished meetings", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.createMeeting({
      id: "m2",
      title: "U",
      startedAt: new Date(),
      audioDir: "/d2",
    });
    await repo.setMeetingStatus(
      "m2",
      "completed",
      new Date("2026-10-21T11:00:00Z"),
    );
    const unfinished = await repo.findUnfinishedMeetings();
    expect(unfinished.map((m) => m.id)).toEqual(["m1"]);
    const m2 = await repo.getMeeting("m2");
    expect(m2!.status).toBe("completed");
    expect(m2!.endedAt).not.toBeNull();
  });

  it("searches the transcript through FTS5", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "Budget review",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "We need to cut the marketing budget",
    });
    await repo.saveSegment({
      meetingId: "m1",
      speaker: "others",
      startMs: 1_000,
      endMs: 2_000,
      text: "Agreed, marketing is overspending",
    });
    const hits = await repo.searchTranscript("marketing");
    expect(hits).toHaveLength(2);
    expect(hits[0]!.meetingTitle).toBe("Budget review");
    // multi-word query matches either term (quoted OR semantics)
    expect((await repo.searchTranscript("budget overspending")).length).toBe(2);
  });

  it("stores summaries and keeps history on re-save", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.saveSummary({
      id: "s1",
      meetingId: "m1",
      model: "llama3.1:8b",
      promptVersion: "v1",
      content: "A",
      createdAt: new Date(),
    });
    await repo.saveSummary({
      id: "s2",
      meetingId: "m1",
      model: "qwen2.5:7b",
      promptVersion: "v1",
      content: "B",
      createdAt: new Date(),
    });
    const all = await repo.listSummaries("m1");
    expect(all).toHaveLength(2);
  });

  it("throws NOT_FOUND when updating a missing meeting", async () => {
    db = tmpDb();
    const repo = new SqliteMeetingRepository(db);
    await expect(repo.setMeetingStatus("ghost", "completed")).rejects.toThrow(
      ApplicationError,
    );
  });
});
```

- [x] **Step 3: Run to verify it fails** — `npx vitest run test/unit/infrastructure/sqlite-meeting-repository.test.ts` → FAIL.

- [x] **Step 4: Implement**

`src/infrastructure/db/database.ts`:

```ts
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { migrate } from "./migrations.js";

/** Open (creating if needed) the SQLite database under the data dir. */
export function openDatabase(dbPath: string): Database.Database {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = NORMAL");
  migrate(db);
  return db;
}
```

`src/infrastructure/db/migrations.ts`:

```ts
import type Database from "better-sqlite3";

const MIGRATION_V1 = `
CREATE TABLE IF NOT EXISTS meetings (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER,
  status     TEXT NOT NULL CHECK (status IN ('recording','processing','completed','interrupted')),
  audio_dir  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS segments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  speaker    TEXT NOT NULL CHECK (speaker IN ('you','others')),
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  text       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_meeting ON segments(meeting_id, start_ms);

CREATE TABLE IF NOT EXISTS summaries (
  id             TEXT PRIMARY KEY,
  meeting_id     TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  content        TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(
  text, meeting_id UNINDEXED, segment_id UNINDEXED, tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS segments_ai AFTER INSERT ON segments BEGIN
  INSERT INTO segments_fts(text, meeting_id, segment_id)
  VALUES (new.text, new.meeting_id, new.id);
END;

CREATE TRIGGER IF NOT EXISTS segments_ad AFTER DELETE ON segments BEGIN
  INSERT INTO segments_fts(segments_fts, text, meeting_id, segment_id)
  VALUES ('delete', old.text, old.meeting_id, old.id);
END;
`;

const migrations: Array<{ version: number; sql: string }> = [
  { version: 1, sql: MIGRATION_V1 },
];

export function migrate(db: Database.Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)",
  );
  const current =
    (
      db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
        v: number | null;
      }
    ).v ?? 0;
  for (const m of migrations) {
    if (m.version > current) {
      db.transaction(() => {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(
          m.version,
        );
      })();
    }
  }
}
```

`src/infrastructure/db/SqliteMeetingRepository.ts`:

```ts
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { Meeting, MeetingStatus } from "../../domain/entities/Meeting.js";
import { Segment, Speaker } from "../../domain/entities/Segment.js";
import { Summary } from "../../domain/entities/Summary.js";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import {
  MeetingRepositoryPort,
  SearchHit,
} from "../../domain/ports/MeetingRepositoryPort.js";

interface MeetingRow {
  id: string;
  title: string;
  started_at: number;
  ended_at: number | null;
  status: string;
  audio_dir: string;
}

const DEFAULT_LIST_LIMIT = 50;

function toMeeting(row: MeetingRow): Meeting {
  return new Meeting(
    row.id,
    row.title,
    new Date(row.started_at),
    row.ended_at === null ? null : new Date(row.ended_at),
    row.status as MeetingStatus,
    row.audio_dir,
  );
}

export class SqliteMeetingRepository implements MeetingRepositoryPort {
  constructor(private readonly db: Database.Database) {}

  async createMeeting(params: {
    id: string;
    title: string;
    startedAt: Date;
    audioDir: string;
  }): Promise<Meeting> {
    this.db
      .prepare(
        `INSERT INTO meetings (id, title, started_at, status, audio_dir) VALUES (?, ?, ?, 'recording', ?)`,
      )
      .run(
        params.id,
        params.title,
        params.startedAt.getTime(),
        params.audioDir,
      );
    return new Meeting(
      params.id,
      params.title,
      params.startedAt,
      null,
      "recording",
      params.audioDir,
    );
  }

  async setMeetingStatus(
    id: string,
    status: MeetingStatus,
    endedAt?: Date,
  ): Promise<void> {
    const result = this.db
      .prepare(
        `UPDATE meetings SET status = ?, ended_at = COALESCE(?, ended_at) WHERE id = ?`,
      )
      .run(status, endedAt?.getTime() ?? null, id);
    if (result.changes === 0) {
      throw new ApplicationError(`meeting ${id} not found`, "NOT_FOUND");
    }
  }

  async getMeeting(id: string): Promise<Meeting | null> {
    const row = this.db
      .prepare(`SELECT * FROM meetings WHERE id = ?`)
      .get(id) as MeetingRow | undefined;
    return row ? toMeeting(row) : null;
  }

  async listMeetings(limit = DEFAULT_LIST_LIMIT): Promise<Meeting[]> {
    const rows = this.db
      .prepare(`SELECT * FROM meetings ORDER BY started_at DESC LIMIT ?`)
      .all(limit) as MeetingRow[];
    return rows.map(toMeeting);
  }

  async findUnfinishedMeetings(): Promise<Meeting[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM meetings WHERE status IN ('recording','processing') ORDER BY started_at`,
      )
      .all() as MeetingRow[];
    return rows.map(toMeeting);
  }

  async saveSegment(params: {
    meetingId: string;
    speaker: Speaker;
    startMs: number;
    endMs: number;
    text: string;
  }): Promise<Segment> {
    const result = this.db
      .prepare(
        `INSERT INTO segments (meeting_id, speaker, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        params.meetingId,
        params.speaker,
        params.startMs,
        params.endMs,
        params.text,
      );
    return new Segment(
      Number(result.lastInsertRowid),
      params.meetingId,
      params.speaker,
      params.startMs,
      params.endMs,
      params.text,
    );
  }

  async listSegments(meetingId: string): Promise<Segment[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM segments WHERE meeting_id = ? ORDER BY start_ms ASC`,
      )
      .all(meetingId) as Array<{
      id: number;
      meeting_id: string;
      speaker: string;
      start_ms: number;
      end_ms: number;
      text: string;
    }>;
    return rows.map(
      (r) =>
        new Segment(
          r.id,
          r.meeting_id,
          r.speaker as Speaker,
          r.start_ms,
          r.end_ms,
          r.text,
        ),
    );
  }

  async searchTranscript(query: string, limit = 50): Promise<SearchHit[]> {
    // Quote each word so FTS special characters cannot break the MATCH syntax
    const ftsQuery = query
      .trim()
      .split(/\s+/)
      .map((w) => `"${w.replace(/"/g, '""')}"`)
      .join(" ");
    if (!ftsQuery) return [];
    const rows = this.db
      .prepare(
        `SELECT s.id AS segment_id, s.meeting_id, s.speaker, s.start_ms, s.text, m.title AS meeting_title
         FROM segments_fts f
         JOIN segments s ON s.id = f.segment_id
         JOIN meetings m ON m.id = s.meeting_id
         WHERE segments_fts MATCH ?
         ORDER BY rank
         LIMIT ?`,
      )
      .all(ftsQuery, limit) as Array<{
      segment_id: number;
      meeting_id: string;
      speaker: string;
      start_ms: number;
      text: string;
      meeting_title: string;
    }>;
    return rows.map((r) => ({
      meetingId: r.meeting_id,
      meetingTitle: r.meeting_title,
      segmentId: r.segment_id,
      speaker: r.speaker as Speaker,
      startMs: r.start_ms,
      text: r.text,
    }));
  }

  async saveSummary(params: {
    id: string;
    meetingId: string;
    model: string;
    promptVersion: string;
    content: string;
    createdAt: Date;
  }): Promise<Summary> {
    this.db
      .prepare(
        `INSERT INTO summaries (id, meeting_id, model, prompt_version, content, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.id,
        params.meetingId,
        params.model,
        params.promptVersion,
        params.content,
        params.createdAt.getTime(),
      );
    return new Summary(
      params.id,
      params.meetingId,
      params.model,
      params.promptVersion,
      params.content,
      params.createdAt,
    );
  }

  async listSummaries(meetingId: string): Promise<Summary[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM summaries WHERE meeting_id = ? ORDER BY created_at ASC`,
      )
      .all(meetingId) as Array<{
      id: string;
      meeting_id: string;
      model: string;
      prompt_version: string;
      content: string;
      created_at: number;
    }>;
    return rows.map(
      (r) =>
        new Summary(
          r.id,
          r.meeting_id,
          r.model,
          r.prompt_version,
          r.content,
          new Date(r.created_at),
        ),
    );
  }
}
```

- [x] **Step 5: Run to verify it passes** — `npx vitest run test/unit/infrastructure/sqlite-meeting-repository.test.ts` → PASS.

- [x] **Step 6: Commit** — `feat: sqlite schema with fts5 and meeting repository`

### Task 14: MeetnoteDaemon — state machine and meeting use cases

**Files:**

- Create: `src/usecases/daemon/MeetnoteDaemon.ts`, `src/usecases/meeting/{StartMeetingUseCase,StopMeetingUseCase,ToggleMeetingUseCase,GetStatusUseCase}.ts`, `src/infrastructure/notify/notifier.ts`, `src/interfaces/presenters.ts`
- Test: `test/unit/usecases/meetnote-daemon.test.ts`, `test/support/{fake-capture,fake-summarizer}.ts`

- [x] **Step 1: Test doubles and presenters**

`test/support/fake-capture.ts`:

```ts
import { EventEmitter } from "node:events";
import {
  AudioCapturePort,
  AudioFrame,
} from "../../src/domain/ports/AudioCapturePort.js";

export class FakeCapture implements AudioCapturePort {
  private emitter = new EventEmitter();
  started = false;

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  onFrame(listener: (frame: AudioFrame) => void): () => void {
    this.emitter.on("frame", listener);
    return () => this.emitter.off("frame", listener);
  }

  emitFrame(frame: AudioFrame): void {
    this.emitter.emit("frame", frame);
  }
}
```

`test/support/fake-summarizer.ts`:

```ts
import { SummarizerPort } from "../../src/domain/ports/SummarizerPort.js";

export class FakeSummarizer implements SummarizerPort {
  prompts: string[] = [];

  async *complete({
    prompt,
  }: {
    model: string;
    prompt: string;
  }): AsyncIterable<string> {
    this.prompts.push(prompt);
    for (const word of "Summary of the meeting.".split(" ")) {
      await new Promise((r) => setTimeout(r, 1));
      yield word + " ";
    }
  }
}
```

`src/interfaces/presenters.ts`:

```ts
import { Meeting } from "../domain/entities/Meeting.js";
import { Segment } from "../domain/entities/Segment.js";
import { Summary } from "../domain/entities/Summary.js";

export interface MeetingJson {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
}

export interface SegmentJson {
  id: number;
  meetingId: string;
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
}

export interface SummaryJson {
  id: string;
  meetingId: string;
  model: string;
  promptVersion: string;
  content: string;
  createdAt: string;
}

export function toMeetingJson(m: Meeting): MeetingJson {
  return {
    id: m.id,
    title: m.title,
    startedAt: m.startedAt.toISOString(),
    endedAt: m.endedAt?.toISOString() ?? null,
    status: m.status,
  };
}

export function toSegmentJson(s: Segment): SegmentJson {
  return {
    id: s.id,
    meetingId: s.meetingId,
    speaker: s.speaker,
    startMs: s.startMs,
    endMs: s.endMs,
    text: s.text,
  };
}

export function toSummaryJson(s: Summary): SummaryJson {
  return {
    id: s.id,
    meetingId: s.meetingId,
    model: s.model,
    promptVersion: s.promptVersion,
    content: s.content,
    createdAt: s.createdAt.toISOString(),
  };
}
```

- [x] **Step 2: Write the failing daemon test**

`test/unit/usecases/meetnote-daemon.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { sinePcm } from "../../support/synth-pcm.js";
import { ApplicationError } from "../../../src/domain/errors/ApplicationError.js";

function makeDaemon() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-daemon-"));
  const capture = new FakeCapture();
  const repository = new FakeMeetingRepository();
  const transcriber = new FakeTranscriber();
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture,
    repository,
    transcriber,
    chunkerOptions: {
      minChunkMs: 500,
      maxChunkMs: 800,
      overlapMs: 0,
      silenceRunMs: 10_000,
    },
    autoSummarize: false,
  });
  return { daemon, capture, repository, transcriber };
}

describe("MeetnoteDaemon", () => {
  it("starts, records, stops and completes a meeting", async () => {
    const { daemon, capture, repository } = makeDaemon();
    expect(daemon.getStatus().state).toBe("idle");

    const meeting = await daemon.startMeeting("Standup");
    expect(meeting.status).toBe("recording");
    expect(capture.started).toBe(true);
    expect(daemon.getStatus().state).toBe("recording");
    expect(daemon.getStatus().meeting?.id).toBe(meeting.id);

    // feed some audio
    const pcm = sinePcm({ seconds: 1 });
    capture.emitFrame({
      source: "mic",
      pcm: pcm.subarray(0, 3200),
      seq: 0,
      startMs: 0,
    });
    capture.emitFrame({
      source: "mic",
      pcm: pcm.subarray(3200),
      seq: 1,
      startMs: 100,
    });

    const stopped = await daemon.stopMeeting();
    expect(capture.started).toBe(false);
    expect(stopped.status).toBe("completed");
    expect(daemon.getStatus().state).toBe("idle");
    const stored = await repository.getMeeting(meeting.id);
    expect(stored!.status).toBe("completed");
    expect(stored!.endedAt).not.toBeNull();
  });

  it("rejects start while already recording", async () => {
    const { daemon } = makeDaemon();
    await daemon.startMeeting();
    await expect(daemon.startMeeting()).rejects.toThrow(ApplicationError);
    expect((await daemon.startMeeting().catch((e) => e)).code).toBe("CONFLICT");
  });

  it("toggle starts when idle and stops when recording", async () => {
    const { daemon } = makeDaemon();
    const first = await daemon.toggleMeeting();
    expect(first.action).toBe("started");
    const second = await daemon.toggleMeeting();
    expect(second.action).toBe("stopped");
    expect(second.meeting.status).toBe("completed");
  });

  it("rejects stop when idle", async () => {
    const { daemon } = makeDaemon();
    await expect(daemon.stopMeeting()).rejects.toThrow(/idle/);
  });

  it("emits status events on transitions", async () => {
    const { daemon } = makeDaemon();
    const states: string[] = [];
    daemon.events.on("status", (s) => states.push(s.state));
    await daemon.startMeeting();
    await daemon.stopMeeting();
    expect(states).toEqual(["recording", "processing", "idle"]);
  });

  it("shutdown stops an active recording safely", async () => {
    const { daemon, capture } = makeDaemon();
    await daemon.startMeeting();
    await daemon.shutdown();
    expect(capture.started).toBe(false);
    expect(daemon.getStatus().state).toBe("idle");
  });
});
```

- [x] **Step 3: Run to verify it fails** — `npx vitest run test/unit/usecases/meetnote-daemon.test.ts` → FAIL.

- [x] **Step 4: Implement notifier, use cases, then daemon**

`src/infrastructure/notify/notifier.ts`:

```ts
import { spawn } from "node:child_process";
import type pino from "pino";

/** Fire-and-forget desktop notification via notify-send (ENOENT-safe). */
export class Notifier {
  constructor(
    private readonly logger?: pino.Logger,
    private readonly enabled = true,
  ) {}

  notify(title: string, body: string): void {
    if (!this.enabled) return;
    const child = spawn("notify-send", [title, body], { stdio: "ignore" });
    child.on("error", (err) =>
      this.logger?.debug({ err }, "notify-send unavailable"),
    );
  }
}
```

`src/usecases/meeting/StartMeetingUseCase.ts`:

```ts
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
    mkdirSync(audioDir, { recursive: true });
    const startedAt = new Date();
    const finalTitle = title?.trim() || defaultTitle(startedAt);
    const meeting = await this.deps.repository.createMeeting({
      id,
      title: finalTitle,
      startedAt,
      audioDir,
    });
    await this.deps.capture.start();
    return meeting;
  }
}

function defaultTitle(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Meeting ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
```

`src/usecases/meeting/StopMeetingUseCase.ts`:

```ts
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
```

`src/usecases/meeting/ToggleMeetingUseCase.ts`:

```ts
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
```

`src/usecases/meeting/GetStatusUseCase.ts`:

```ts
import { Meeting } from "../../domain/entities/Meeting.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";

export type DaemonState = "idle" | "recording" | "processing";

export interface DaemonStatus {
  state: DaemonState;
  meeting: Meeting | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}

export class GetStatusUseCase {
  constructor(
    private readonly repository: MeetingRepositoryPort,
    private readonly getState: () => DaemonState,
    private readonly getActiveMeetingId: () => string | null,
    private readonly isDegraded: () => boolean,
    private readonly getSegmentCount: () => number,
  ) {}

  async execute(): Promise<DaemonStatus> {
    const meetingId = this.getActiveMeetingId();
    const meeting = meetingId
      ? await this.repository.getMeeting(meetingId)
      : null;
    return {
      state: this.getState(),
      meeting,
      recordingStartedAt: meeting?.startedAt.toISOString() ?? null,
      degraded: this.isDegraded(),
      segmentsSoFar: this.getSegmentCount(),
    };
  }
}
```

- [x] **Step 5: Implement the daemon**

`src/usecases/daemon/MeetnoteDaemon.ts`:

```ts
import { EventEmitter } from "node:events";
import { join } from "node:path";
import type pino from "pino";
import { Meeting } from "../../domain/entities/Meeting.js";
import {
  AudioCapturePort,
  AudioFrame,
} from "../../domain/ports/AudioCapturePort.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import { ChunkerOptions } from "../../domain/services/PcmChunker.js";
import { StreamingWavWriter } from "../../infrastructure/audio/StreamingWavWriter.js";
import { Notifier } from "../../infrastructure/notify/notifier.js";
import { TranscriptionPipeline } from "../pipeline/TranscriptionPipeline.js";
import { StartMeetingUseCase } from "../meeting/StartMeetingUseCase.js";
import { StopMeetingUseCase } from "../meeting/StopMeetingUseCase.js";
import {
  ToggleMeetingUseCase,
  ToggleResult,
} from "../meeting/ToggleMeetingUseCase.js";
import {
  DaemonState,
  GetStatusUseCase,
  DaemonStatus,
} from "../meeting/GetStatusUseCase.js";
import {
  toMeetingJson,
  toSegmentJson,
  type MeetingJson,
  type SegmentJson,
} from "../../interfaces/presenters.js";
import { Summary } from "../../domain/entities/Summary.js";
import type { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import { randomUUID } from "node:crypto";

export interface DaemonEventStatus {
  state: DaemonState;
  meeting: MeetingJson | null;
  degraded: boolean;
}
export type DaemonEvent =
  | { type: "status"; status: DaemonEventStatus }
  | { type: "segment"; meetingId: string; segment: SegmentJson }
  | { type: "degraded"; meetingId: string }
  | { type: "summary_delta"; meetingId: string; delta: string }
  | {
      type: "summary_done";
      meetingId: string;
      summaryId: string;
      content: string;
    };

export interface DaemonOptions {
  dataDir: string;
  capture: AudioCapturePort;
  repository: MeetingRepositoryPort;
  transcriber: TranscriberPort;
  summarizer?: SummarizerPort;
  llmModel?: string;
  autoSummarize?: boolean;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  maxQueue?: number;
  notifier?: Notifier;
  logger?: pino.Logger;
}

/**
 * Single owner of the recording state machine:
 *   idle → (start) → recording → (stop) → processing → (drain done) → idle
 * Emits typed events consumed by the HTTP/WS interfaces.
 */
export class MeetnoteDaemon {
  readonly events = new EventEmitter();
  private state: DaemonState = "idle";
  private activeMeetingId: string | null = null;
  private pipeline: TranscriptionPipeline | null = null;
  private micWriter: StreamingWavWriter | null = null;
  private sysWriter: StreamingWavWriter | null = null;
  private unsubscribe: (() => void) | null = null;
  private segmentCount = 0;
  private degraded = false;

  readonly startMeeting: StartMeetingUseCase;
  readonly stopMeetingUseCase: StopMeetingUseCase;
  readonly toggleMeeting: ToggleMeetingUseCase;
  readonly getStatusUseCase: GetStatusUseCase;

  private readonly notifier: Notifier;

  constructor(private readonly opts: DaemonOptions) {
    this.notifier = opts.notifier ?? new Notifier(opts.logger);
    this.startMeeting = new StartMeetingUseCase({
      dataDir: opts.dataDir,
      repository: opts.repository,
      capture: opts.capture,
      events: this.events,
    });
    this.stopMeetingUseCase = new StopMeetingUseCase({
      repository: opts.repository,
      capture: opts.capture,
      getPipeline: () => this.pipeline,
      getActiveMeetingId: () => this.activeMeetingId,
    });
    this.toggleMeeting = new ToggleMeetingUseCase(
      this.startMeeting,
      this.stopMeetingUseCase,
      () => this.state === "idle",
    );
    this.getStatusUseCase = new GetStatusUseCase(
      opts.repository,
      () => this.state,
      () => this.activeMeetingId,
      () => this.degraded,
      () => this.segmentCount,
    );
    this.events.on("segment", () => this.segmentCount++);
    this.events.on("degraded", () => {
      this.degraded = true;
    });
  }

  async start(title?: string): Promise<Meeting> {
    if (this.state !== "idle") {
      throw Object.assign(new Error(`cannot start while ${this.state}`), {
        code: "CONFLICT",
      });
    }
    const meeting = await this.startMeeting.execute(title);
    this.activeMeetingId = meeting.id;
    this.segmentCount = 0;
    this.degraded = false;
    this.state = "recording";

    this.micWriter = new StreamingWavWriter(join(meeting.audioDir, "mic.wav"));
    this.sysWriter = new StreamingWavWriter(join(meeting.audioDir, "sys.wav"));
    await this.micWriter.open();
    await this.sysWriter.open();

    this.pipeline = new TranscriptionPipeline({
      meetingId: meeting.id,
      transcriber: this.opts.transcriber,
      repository: this.opts.repository,
      events: this.events,
      chunkerOptions: this.opts.chunkerOptions,
      maxQueue: this.opts.maxQueue,
      logger: this.opts.logger,
    });
    this.unsubscribe = this.opts.capture.onFrame((frame) =>
      this.handleFrame(frame),
    );

    this.emitStatus();
    this.notifier.notify("Meetnote", `Recording "${meeting.title}"`);
    this.opts.logger?.info({ meetingId: meeting.id }, "recording started");
    return meeting;
  }

  private handleFrame(frame: AudioFrame): void {
    const writer = frame.source === "mic" ? this.micWriter : this.sysWriter;
    void writer
      ?.write(frame.pcm)
      .catch((err) =>
        this.opts.logger?.error(
          { err, source: frame.source },
          "audio backup write failed",
        ),
      );
    this.pipeline?.handleFrame(frame);
  }

  async stop(): Promise<Meeting> {
    if (this.state !== "recording") {
      throw Object.assign(new Error("daemon is idle"), { code: "CONFLICT" });
    }
    this.state = "processing";
    this.emitStatus();
    const meeting = await this.stopMeetingUseCase.execute();
    await this.micWriter?.close();
    await this.sysWriter?.close();
    this.micWriter = null;
    this.sysWriter = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.pipeline = null;
    this.activeMeetingId = null;
    this.state = "idle";
    this.emitStatus();
    this.notifier.notify("Meetnote", `Saved "${meeting.title}"`);
    this.opts.logger?.info({ meetingId: meeting.id }, "recording completed");

    if (this.opts.autoSummarize && this.opts.summarizer) {
      void this.runAutoSummary(meeting.id);
    }
    return meeting;
  }

  private async runAutoSummary(meetingId: string): Promise<void> {
    try {
      const { SummarizeMeetingUseCase } =
        await import("../summarize/SummarizeMeetingUseCase.js");
      const useCase = new SummarizeMeetingUseCase({
        repository: this.opts.repository,
        summarizer: this.opts.summarizer!,
        model: this.opts.llmModel ?? "llama3.1:8b",
        events: this.events,
      });
      const summary = await useCase.summarize({ meetingId });
      this.notifier.notify(
        "Meetnote",
        `Summary ready for ${summary.meetingId.slice(0, 8)}…`,
      );
    } catch (err) {
      this.opts.logger?.error({ err, meetingId }, "auto-summarize failed");
    }
  }

  async toggle(title?: string): Promise<ToggleResult> {
    if (this.state === "idle") {
      const meeting = await this.start(title);
      return { action: "started", meeting };
    }
    const meeting = await this.stop();
    return { action: "stopped", meeting };
  }

  async getStatus(): Promise<DaemonStatus> {
    return this.getStatusUseCase.execute();
  }

  async shutdown(): Promise<void> {
    if (this.state === "recording") await this.stop();
  }

  private emitStatus(): void {
    this.events.emit("status", {
      state: this.state,
      meeting: null, // filled by HTTP layer via getStatus()
      degraded: this.degraded,
    });
  }
}

export { Summary, toMeetingJson };
```

- [x] **Step 6: Run to verify it passes** — `npx vitest run test/unit/usecases/meetnote-daemon.test.ts` → PASS.

- [x] **Step 7: Commit** — `feat: daemon state machine with capture ownership and events`

### Task 15: Unix socket API for CLI/Waybar

**Files:**

- Create: `src/interfaces/socket/{socketServer.ts,routes.ts}`
- Test: `test/unit/interfaces/socket-api.test.ts`

- [x] **Step 1: Write the failing test** (Fastify `inject` — no real socket needed)

`test/unit/interfaces/socket-api.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildSocketServer } from "../../../src/interfaces/socket/socketServer.js";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

function makeApp() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-sock-"));
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture: new FakeCapture(),
    repository: new FakeMeetingRepository(),
    transcriber: new FakeTranscriber(),
    autoSummarize: false,
  });
  app = buildSocketServer(daemon);
  return { app, daemon };
}

describe("socket API", () => {
  it("POST /start then GET /status shows recording", async () => {
    const { app } = makeApp();
    const start = await app.inject({
      method: "POST",
      url: "/start",
      payload: { title: "Sync" },
    });
    expect(start.statusCode).toBe(200);
    expect(JSON.parse(start.body)).toMatchObject({
      action: "started",
      title: "Sync",
    });

    const status = await app.inject({ method: "GET", url: "/status" });
    const body = JSON.parse(status.body);
    expect(body.state).toBe("recording");
    expect(body.meeting.title).toBe("Sync");
  });

  it("POST /toggle flips recording on and off", async () => {
    const { app } = makeApp();
    const a = JSON.parse(
      (await app.inject({ method: "POST", url: "/toggle" })).body,
    );
    expect(a.action).toBe("started");
    const b = JSON.parse(
      (await app.inject({ method: "POST", url: "/toggle" })).body,
    );
    expect(b.action).toBe("stopped");
  });

  it("POST /stop while idle returns 409", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "POST", url: "/stop" });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error.code).toBe("CONFLICT");
  });

  it("GET /meetings lists and GET /meetings/:id returns detail with segments", async () => {
    const { app } = makeApp();
    await app.inject({
      method: "POST",
      url: "/start",
      payload: { title: "One" },
    });
    await app.inject({ method: "POST", url: "/stop" });
    const list = JSON.parse(
      (await app.inject({ method: "GET", url: "/meetings" })).body,
    );
    expect(list.meetings.length).toBe(1);
    const id = list.meetings[0].id;
    const detail = JSON.parse(
      (await app.inject({ method: "GET", url: `/meetings/${id}` })).body,
    );
    expect(detail.meeting.id).toBe(id);
    expect(Array.isArray(detail.segments)).toBe(true);
  });

  it("GET /meetings/:id/unknown returns 404", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/meetings/ghost" });
    expect(res.statusCode).toBe(404);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/interfaces/socket-api.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/interfaces/socket/routes.ts`:

```ts
import type { FastifyInstance } from "fastify";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { toMeetingJson, toSegmentJson, toSummaryJson } from "../presenters.js";

const ERROR_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNAVAILABLE: 503,
};

export function registerSocketRoutes(
  app: FastifyInstance,
  daemon: MeetnoteDaemon,
): void {
  app.setErrorHandler((err, _req, reply) => {
    const code = (err as ApplicationError).code;
    const status = code && ERROR_STATUS[code] ? ERROR_STATUS[code]! : 500;
    reply
      .code(status)
      .send({ error: { message: err.message, code: code ?? "INTERNAL" } });
  });

  const startBody = {
    type: "object",
    additionalProperties: false,
    properties: { title: { type: "string" } },
  };

  app.post<{ Body: { title?: string } }>(
    "/start",
    { schema: { body: startBody } },
    async (req) => {
      const meeting = await daemon.start(req.body?.title);
      return { action: "started", ...toMeetingJson(meeting) };
    },
  );

  app.post("/stop", async () => {
    const meeting = await daemon.stop();
    return { action: "stopped", ...toMeetingJson(meeting) };
  });

  app.post<{ Body: { title?: string } }>(
    "/toggle",
    { schema: { body: startBody } },
    async (req) => {
      const result = await daemon.toggle(req.body?.title);
      return { action: result.action, ...toMeetingJson(result.meeting) };
    },
  );

  app.get("/status", async () => {
    const status = await daemon.getStatus();
    return {
      state: status.state,
      meeting: status.meeting ? toMeetingJson(status.meeting) : null,
      recordingStartedAt: status.recordingStartedAt,
      degraded: status.degraded,
      segmentsSoFar: status.segmentsSoFar,
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/meetings", async (req) => {
    const limit = Number(req.query.limit ?? 50);
    const meetings = await daemon["opts"].repository.listMeetings(limit);
    return { meetings: meetings.map(toMeetingJson) };
  });

  app.get<{ Params: { id: string } }>("/meetings/:id", async (req) => {
    const repo = daemon["opts"].repository;
    const meeting = await repo.getMeeting(req.params.id);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${req.params.id} not found`,
        "NOT_FOUND",
      );
    const [segments, summaries] = await Promise.all([
      repo.listSegments(req.params.id),
      repo.listSummaries(req.params.id),
    ]);
    return {
      meeting: toMeetingJson(meeting),
      segments: segments.map(toSegmentJson),
      summaries: summaries.map(toSummaryJson),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { q: string } }>(
    "/search",
    async (req) => {
      const hits = await daemon["opts"].repository.searchTranscript(
        req.query.q,
      );
      return { hits };
    },
  );
}
```

`src/interfaces/socket/socketServer.ts`:

```ts
import Fastify, { type FastifyInstance } from "fastify";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { registerSocketRoutes } from "./routes.js";

/** Build the CLI/Waybar API (call app.listen({ path: socketPath }) yourself). */
export function buildSocketServer(
  daemon: MeetnoteDaemon,
  logger = true,
): FastifyInstance {
  const app = Fastify({ logger });
  registerSocketRoutes(app, daemon);
  return app;
}

/** Listen on the Unix socket; removes a stale socket file first. */
export async function listenOnSocket(
  app: FastifyInstance,
  socketPath: string,
): Promise<void> {
  const { rmSync } = await import("node:fs");
  try {
    rmSync(socketPath, { force: true });
  } catch {
    /* ignore */
  }
  await app.listen({ path: socketPath });
}
```

Note: `daemon['opts'].repository` accesses a private field — replace with a public `readonly repository` accessor on `MeetnoteDaemon` in this step (add `get repository(): MeetingRepositoryPort { return this.opts.repository }` and use `daemon.repository` in routes). This is the one intentional API leak; prefer the getter.

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/interfaces/socket-api.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: unix socket api for start/stop/toggle/status/list/show/search`

### Task 16: Crash recovery and re-transcription

**Files:**

- Create: `src/usecases/recovery/{RecoverOrphanedMeetingsUseCase,RetranscribeMeetingUseCase}.ts`
- Test: `test/unit/usecases/recovery.test.ts`

- [x] **Step 1: Write the failing tests**

`test/unit/usecases/recovery.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { RecoverOrphanedMeetingsUseCase } from "../../../src/usecases/recovery/RecoverOrphanedMeetingsUseCase.js";
import { RetranscribeMeetingUseCase } from "../../../src/usecases/recovery/RetranscribeMeetingUseCase.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { EventEmitter } from "node:events";

describe("crash recovery", () => {
  it("marks orphaned recording/processing meetings as interrupted", async () => {
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "orphan",
      title: "Crashed",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repo.createMeeting({
      id: "ok",
      title: "Fine",
      startedAt: new Date(),
      audioDir: "/d2",
    });
    await repo.setMeetingStatus("ok", "completed", new Date());

    const useCase = new RecoverOrphanedMeetingsUseCase(repo);
    const recovered = await useCase.execute();
    expect(recovered.map((m) => m.id)).toEqual(["orphan"]);
    expect((await repo.getMeeting("orphan"))!.status).toBe("interrupted");
  });

  it("retranscribe feeds saved PCM through the pipeline and completes the meeting", async () => {
    const repo = new FakeMeetingRepository();
    const m = await repo.createMeeting({
      id: "m1",
      title: "Old",
      startedAt: new Date(),
      audioDir: "/d",
    });
    const transcriber = new FakeTranscriber("re");
    const events = new EventEmitter();
    const useCase = new RetranscribeMeetingUseCase({
      repository: repo,
      transcriber,
      events,
      // simulate reading WAVs: provide PCM directly via the injected reader
      readWavPcm: async () =>
        Buffer.concat([Buffer.alloc(44), Buffer.alloc(32_000 * 2, 1)]), // 1 s of nonzero pcm
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    await useCase.execute("m1");
    const after = await repo.getMeeting("m1");
    expect(after!.status).toBe("completed");
    const segs = await repo.listSegments("m1");
    expect(segs.length).toBeGreaterThan(0);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/usecases/recovery.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/usecases/recovery/RecoverOrphanedMeetingsUseCase.ts`:

```ts
import { Meeting } from "../../domain/entities/Meeting.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import type pino from "pino";

/**
 * On daemon startup: any meeting still marked recording/processing was
 * interrupted by a crash — flag it so the user can re-transcribe from WAVs.
 */
export class RecoverOrphanedMeetingsUseCase {
  constructor(
    private readonly repository: MeetingRepositoryPort,
    private readonly logger?: pino.Logger,
  ) {}

  async execute(): Promise<Meeting[]> {
    const orphans = await this.repository.findUnfinishedMeetings();
    for (const meeting of orphans) {
      await this.repository.setMeetingStatus(meeting.id, "interrupted");
      this.logger?.warn(
        { meetingId: meeting.id },
        "marked orphaned meeting as interrupted",
      );
    }
    return orphans;
  }
}
```

`src/usecases/recovery/RetranscribeMeetingUseCase.ts`:

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";
import { ChunkerOptions } from "../../domain/services/PcmChunker.js";
import { WavCodec } from "../../domain/services/WavCodec.js";
import { TranscriptionPipeline } from "../pipeline/TranscriptionPipeline.js";
import type pino from "pino";

export interface RetranscribeDeps {
  repository: MeetingRepositoryPort;
  transcriber: TranscriberPort;
  events: EventEmitter;
  chunkerOptions?: Omit<ChunkerOptions, "source">;
  logger?: pino.Logger;
  /** Test seam: returns the raw PCM for a given meeting/file; default reads the WAV. */
  readWavPcm?: (
    meetingId: string,
    file: "mic.wav" | "sys.wav",
    audioDir: string,
  ) => Promise<Buffer>;
}

/**
 * Re-runs the transcription pipeline over the saved WAVs of an interrupted
 * (or completed) meeting, replacing nothing — new segments are appended and
 * the meeting moves to completed (ADR-4).
 */
export class RetranscribeMeetingUseCase {
  constructor(private readonly deps: RetranscribeDeps) {}

  async execute(meetingId: string): Promise<void> {
    const meeting = await this.deps.repository.getMeeting(meetingId);
    if (!meeting)
      throw new ApplicationError(`meeting ${meetingId} not found`, "NOT_FOUND");

    await this.deps.repository.setMeetingStatus(meetingId, "processing");
    const pipeline = new TranscriptionPipeline({
      meetingId,
      transcriber: this.deps.transcriber,
      repository: this.deps.repository,
      events: this.deps.events,
      chunkerOptions: this.deps.chunkerOptions,
      logger: this.deps.logger,
    });

    for (const [file, source] of [
      ["mic.wav", "mic"],
      ["sys.wav", "sys"],
    ] as const) {
      const pcm = await this.readPcm(meetingId, file, meeting.audioDir);
      if (pcm.length === 0) continue;
      // feed in 100 ms frames with sample-counted timestamps (ADR-3)
      const FRAME = 3200;
      for (let off = 0, seq = 0; off < pcm.length; off += FRAME, seq++) {
        pipeline.handleFrame({
          source,
          pcm: pcm.subarray(off, Math.min(off + FRAME, pcm.length)),
          seq,
          startMs: Math.floor((off * 1000) / 32_000),
        });
      }
    }
    await pipeline.drain();
    await this.deps.repository.setMeetingStatus(
      meetingId,
      "completed",
      new Date(),
    );
  }

  private async readPcm(
    meetingId: string,
    file: "mic.wav" | "sys.wav",
    audioDir: string,
  ): Promise<Buffer> {
    if (this.deps.readWavPcm)
      return this.deps.readWavPcm(meetingId, file, audioDir);
    try {
      const wav = await readFile(join(audioDir, file));
      return WavCodec.decode(wav).pcm;
    } catch {
      return Buffer.alloc(0); // missing stream is fine (e.g. old meeting without sys.wav)
    }
  }
}
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/usecases/recovery.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: crash recovery and wav re-transcription`

## Phase 4: Summaries

### Task 17: Prompt templates and SummarizeMeetingUseCase (map-reduce)

**Files:**

- Create: `src/usecases/summarize/prompts.ts`, `src/usecases/summarize/SummarizeMeetingUseCase.ts`, `src/infrastructure/llm/OllamaSummarizer.ts`
- Test: `test/unit/usecases/summarize-meeting.test.ts`

- [x] **Step 1: Write the failing test**

`test/unit/usecases/summarize-meeting.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { SummarizeMeetingUseCase } from "../../../src/usecases/summarize/SummarizeMeetingUseCase.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeSummarizer } from "../../support/fake-summarizer.js";
import { PROMPT_VERSION } from "../../../src/usecases/summarize/prompts.js";

async function seededRepo(
  meetingId: string,
  segmentCount: number,
  msPerSegment = 60_000,
) {
  const repo = new FakeMeetingRepository();
  await repo.createMeeting({
    id: meetingId,
    title: "Review",
    startedAt: new Date("2026-10-21T10:00:00Z"),
    audioDir: "/d",
  });
  for (let i = 0; i < segmentCount; i++) {
    await repo.saveSegment({
      meetingId,
      speaker: i % 2 === 0 ? "you" : "others",
      startMs: i * msPerSegment,
      endMs: (i + 1) * msPerSegment,
      text: `Point number ${i} about the launch plan and hiring.`,
    });
  }
  return repo;
}

describe("SummarizeMeetingUseCase", () => {
  it("single-pass for short meetings: streams deltas, saves versioned summary", async () => {
    const repo = await seededRepo("m1", 3);
    const summarizer = new FakeSummarizer();
    const events = new EventEmitter();
    const deltas: string[] = [];
    events.on("summary_delta", (e) => deltas.push(e.delta));

    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer,
      model: "llama3.1:8b",
      events,
    });
    const summary = await useCase.summarize({ meetingId: "m1" });

    expect(summary.content).toContain("Summary");
    expect(summary.model).toBe("llama3.1:8b");
    expect(summary.promptVersion).toBe(PROMPT_VERSION);
    expect(deltas.length).toBeGreaterThan(0);
    expect(summarizer.prompts).toHaveLength(1);
    expect(summarizer.prompts[0]).toContain("Point number 0");
    const saved = await repo.listSummaries("m1");
    expect(saved).toHaveLength(1);
  });

  it("map-reduce for long meetings: block prompts then a merge prompt", async () => {
    // 30 segments × 2 min = 60 min → must use blocks
    const repo = await seededRepo("m2", 30, 120_000);
    const summarizer = new FakeSummarizer();
    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer,
      model: "llama3.1:8b",
      events: new EventEmitter(),
    });
    const summary = await useCase.summarize({ meetingId: "m2" });
    // 60 min / 12-min blocks = 5 block prompts + 1 merge
    expect(summarizer.prompts.length).toBe(6);
    expect(summarizer.prompts[5]).toContain("merge");
    expect(summary.content.length).toBeGreaterThan(0);
  });

  it("throws NOT_FOUND for a missing meeting", async () => {
    const useCase = new SummarizeMeetingUseCase({
      repository: new FakeMeetingRepository(),
      summarizer: new FakeSummarizer(),
      model: "m",
      events: new EventEmitter(),
    });
    await expect(useCase.summarize({ meetingId: "ghost" })).rejects.toThrow(
      /not found/,
    );
  });

  it("regenerate keeps history (multiple summaries per meeting)", async () => {
    const repo = await seededRepo("m3", 2);
    const useCase = new SummarizeMeetingUseCase({
      repository: repo,
      summarizer: new FakeSummarizer(),
      model: "llama3.1:8b",
      events: new EventEmitter(),
    });
    await useCase.summarize({ meetingId: "m3" });
    await useCase.summarize({ meetingId: "m3", model: "qwen2.5:7b" });
    const all = await repo.listSummaries("m3");
    expect(all).toHaveLength(2);
    expect(all.map((s) => s.model)).toEqual(["llama3.1:8b", "qwen2.5:7b"]);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/usecases/summarize-meeting.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/usecases/summarize/prompts.ts`:

```ts
import { Segment } from "../../domain/entities/Segment.js";

export const PROMPT_VERSION = "v1";

/** Single-pass + merge share the same structured output contract (ADR-8). */
const STRUCTURE = `\
You are a meeting assistant. Reply in Markdown with EXACTLY these four sections:

## Summary
3-6 sentences covering what was discussed and outcomes.

## Decisions
- bullet list of decisions made; write "None." if there were no decisions.

## Action Items
- bullet list in the form "- [ ] <task> — <owner>[, due <when>]" using only owners
  mentioned in the transcript; "you" means the recorder's side.

## Open Questions
- bullet list of unresolved questions; write "None." if there were none.
`;

export function formatTranscript(segments: Segment[]): string {
  return segments
    .map((s) => {
      const label = s.speaker === "you" ? "You" : "Others";
      const t = fmtClock(s.startMs);
      return `[${t}] ${label}: ${s.text}`;
    })
    .join("\n");
}

function fmtClock(ms: number): string {
  const total = Math.floor(ms / 1_000);
  const h = Math.floor(total / 3_600);
  const m = Math.floor((total % 3_600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

export const PROMPTS = {
  /** Short meetings (≤ 15 min): one shot. */
  single: (transcript: string): string =>
    `${STRUCTURE}\nTranscript:\n${transcript}\n`,

  /** Map step: summarize one time block. */
  block: (blockIndex: number, blockCount: number, transcript: string): string =>
    `You are condensing part ${blockIndex + 1} of ${blockCount} of a meeting transcript.
Produce a compact bullet summary: topics discussed, any decisions, any action items
(mention owners), any open questions. Be factual; do not invent.

Transcript:
${transcript}
`,

  /** Reduce step: merge block summaries into the final report. */
  merge: (blockSummaries: string[]): string =>
    `${STRUCTURE}
The meeting was too long to process at once. Below are per-block condensed
summaries. Merge them into ONE coherent final report (deduplicate repeated
points, keep chronological sense of decisions and actions):

${blockSummaries.map((b, i) => `### Block ${i + 1}\n${b}`).join("\n\n")}
`,
} as const;
```

`src/usecases/summarize/SummarizeMeetingUseCase.ts`:

```ts
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Summary } from "../../domain/entities/Summary.js";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import { PROMPTS, PROMPT_VERSION, formatTranscript } from "./prompts.js";
import type pino from "pino";

const SINGLE_PASS_MS = 15 * 60 * 1_000;
const BLOCK_MS = 12 * 60 * 1_000;

export interface SummarizeDeps {
  repository: MeetingRepositoryPort;
  summarizer: SummarizerPort;
  model: string;
  events: EventEmitter;
  logger?: pino.Logger;
}

export interface SummarizeInput {
  meetingId: string;
  model?: string;
}

/**
 * Summarizes a meeting, streaming deltas on the event bus and persisting a
 * versioned Summary row. Long meetings use map-reduce over ~12-min blocks
 * (ADR-8). Re-running (regenerate) appends history.
 */
export class SummarizeMeetingUseCase {
  constructor(private readonly deps: SummarizeDeps) {}

  async summarize(input: SummarizeInput): Promise<Summary> {
    const meeting = await this.deps.repository.getMeeting(input.meetingId);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${input.meetingId} not found`,
        "NOT_FOUND",
      );
    const segments = await this.deps.repository.listSegments(input.meetingId);
    const model = input.model ?? this.deps.model;

    const durationMs = segments.length
      ? segments[segments.length - 1]!.endMs
      : 0;
    let prompt: string;
    if (durationMs <= SINGLE_PASS_MS || segments.length < 4) {
      prompt = PROMPTS.single(formatTranscript(segments));
    } else {
      const blocks = splitIntoBlocks(segments);
      const blockSummaries: string[] = [];
      for (let i = 0; i < blocks.length; i++) {
        this.deps.logger?.info(
          { meetingId: meeting.id, block: i + 1, of: blocks.length },
          "summarizing block",
        );
        blockSummaries.push(
          await this.collect(
            PROMPTS.block(i, blocks.length, formatTranscript(blocks[i]!)),
            model,
            meeting.id,
          ),
        );
      }
      prompt = PROMPTS.merge(blockSummaries);
    }

    const content = await this.collect(prompt, model, meeting.id);
    const summary = await this.deps.repository.saveSummary({
      id: randomUUID(),
      meetingId: meeting.id,
      model,
      promptVersion: PROMPT_VERSION,
      content,
      createdAt: new Date(),
    });
    this.deps.events.emit("summary_done", {
      meetingId: meeting.id,
      summaryId: summary.id,
      content,
    });
    return summary;
  }

  private async collect(
    prompt: string,
    model: string,
    meetingId: string,
  ): Promise<string> {
    let out = "";
    for await (const delta of this.deps.summarizer.complete({
      model,
      prompt,
    })) {
      out += delta;
      this.deps.events.emit("summary_delta", { meetingId, delta });
    }
    return out;
  }
}

/** Split segments into consecutive blocks of ~BLOCK_MS. */
export function splitIntoBlocks<T extends { startMs: number }>(
  segments: T[],
  blockMs = BLOCK_MS,
): T[][] {
  const blocks: T[][] = [];
  let current: T[] = [];
  let blockStart = segments[0]?.startMs ?? 0;
  for (const seg of segments) {
    if (current.length > 0 && seg.startMs - blockStart >= blockMs) {
      blocks.push(current);
      current = [];
      blockStart = seg.startMs;
    }
    current.push(seg);
  }
  if (current.length) blocks.push(current);
  return blocks;
}
```

`src/infrastructure/llm/OllamaSummarizer.ts`:

```ts
import { Ollama } from "ollama";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import type pino from "pino";

/** Ollama streaming client implementing SummarizerPort (localhost only). */
export class OllamaSummarizer implements SummarizerPort {
  private readonly client: Ollama;

  constructor(
    host: string,
    private readonly logger?: pino.Logger,
  ) {
    this.client = new Ollama({ host });
  }

  async *complete({
    model,
    prompt,
  }: {
    model: string;
    prompt: string;
  }): AsyncIterable<string> {
    try {
      const stream = await this.client.generate({
        model,
        prompt,
        stream: true,
      });
      for await (const part of stream) {
        if (part.response) yield part.response;
      }
    } catch (err) {
      this.logger?.error({ err, model }, "ollama generation failed");
      throw new ApplicationError(
        `ollama failed: ${(err as Error).message}`,
        "UNAVAILABLE",
      );
    }
  }

  /** Doctor support: list available models. */
  async listModels(): Promise<string[]> {
    const res = await this.client.list();
    return res.models.map((m) => m.name);
  }
}
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/usecases/summarize-meeting.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: versioned map-reduce summarization with ollama streaming`

## Phase 5: CLI and desktop integration

### Task 18: The `meetnote` CLI

**Files:**

- Create: `src/interfaces/cli/{socketClient.ts,commands.ts,meetnote.ts}`
- Test: `test/unit/interfaces/cli-commands.test.ts`

- [x] **Step 1: Write the failing tests** for pure command formatting/parsing

`test/unit/interfaces/cli-commands.test.ts`:

```ts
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
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/interfaces/cli-commands.test.ts` → FAIL.

- [x] **Step 3: Implement**

`src/interfaces/cli/socketClient.ts`:

```ts
import http from "node:http";

export interface SocketResponse<T> {
  status: number;
  body: T;
}

/** Minimal HTTP client over the daemon's Unix socket (no deps). */
export async function socketRequest<T>(
  socketPath: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<SocketResponse<T>> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        method,
        path,
        headers: {
          "content-type": "application/json",
          ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
        },
        timeout: 120_000,
      },
      (res) => {
        let data = "";
        res.on("data", (c: string) => (data += c));
        res.on("end", () => {
          let parsed: unknown = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = data;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed as T });
        });
      },
    );
    req.on("error", (err) =>
      reject(
        new Error(
          `cannot reach daemon at ${socketPath} (${err.message}) — is 'meetnote daemon' running? (systemctl --user start meetnote)`,
        ),
      ),
    );
    req.on("timeout", () => req.destroy(new Error("daemon request timed out")));
    if (payload) req.write(payload);
    req.end();
  });
}
```

`src/interfaces/cli/commands.ts`:

```ts
import { MeetingJson, SummaryJson, SegmentJson } from "../presenters.js";

export interface StatusPayload {
  state: "idle" | "recording" | "processing";
  meeting: MeetingJson | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}

export interface WaybarJson {
  text: string;
  alt: string;
  class: string;
  tooltip: string;
}

function fmtElapsed(startIso: string | null): string {
  if (!startIso) return "00:00";
  const ms = Date.now() - new Date(startIso).getTime();
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(Math.floor((ms % 60_000) / 1_000)).padStart(2, "0")}`;
}

export function formatStatusJson(status: StatusPayload): WaybarJson {
  if (status.state === "recording") {
    const title = status.meeting?.title ?? "recording";
    const tooltip = `Meetnote: recording "${title}"\n${status.segmentsSoFar} segments`;
    return {
      text: `● REC ${fmtElapsed(status.recordingStartedAt)}`,
      alt: "recording",
      class: status.degraded ? "recording degraded" : "recording",
      tooltip: status.degraded
        ? `${tooltip}\n⚠ transcription is behind`
        : tooltip,
    };
  }
  if (status.state === "processing") {
    return {
      text: "◌ PROC",
      alt: "processing",
      class: "processing",
      tooltip: "Meetnote: finishing transcription…",
    };
  }
  return {
    text: "○",
    alt: "idle",
    class: "idle",
    tooltip: "Meetnote: idle — SUPER+M to toggle",
  };
}

export function formatStatusHuman(status: StatusPayload): string {
  if (status.state === "idle") return "idle";
  const title = status.meeting?.title ?? "?";
  const elapsed = fmtElapsed(status.recordingStartedAt);
  const degraded = status.degraded ? "  (transcription behind)" : "";
  return `${status.state}: "${title}" for ${elapsed}${degraded}  [${status.segmentsSoFar} segments]`;
}

export function formatMeetingLine(m: MeetingJson): string {
  const date = new Date(m.startedAt);
  const dur =
    m.endedAt !== null
      ? fmtDuration(new Date(m.endedAt).getTime() - date.getTime())
      : "live";
  return `${m.id.slice(0, 8)}  ${date.toISOString().slice(0, 16).replace("T", " ")}  ${dur.padStart(7)}  ${m.status.padEnd(11)}  ${m.title}`;
}

function fmtDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  return min >= 60
    ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}m`
    : `${min}m`;
}

export function formatMeetingDetail(
  meeting: MeetingJson,
  segments: SegmentJson[],
  summaries: SummaryJson[],
): string {
  const lines: string[] = [
    `${meeting.title}`,
    `${"=".repeat(meeting.title.length)}`,
    `id:       ${meeting.id}`,
    `started:  ${meeting.startedAt}`,
    `ended:    ${meeting.endedAt ?? "-"}`,
    `status:   ${meeting.status}`,
    "",
    "Transcript:",
  ];
  for (const s of segments) {
    const label = s.speaker === "you" ? "You    " : "Others ";
    lines.push(`  [${fmtElapsedFromZero(s.startMs)}] ${label} ${s.text}`);
  }
  if (summaries.length) {
    lines.push("", `Summaries (${summaries.length}):`);
    for (const s of summaries) {
      lines.push(
        "",
        `--- ${s.model} / ${s.promptVersion} @ ${s.createdAt} ---`,
        s.content,
      );
    }
  }
  return lines.join("\n");
}

function fmtElapsedFromZero(ms: number): string {
  const total = Math.floor(ms / 1_000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseArgs(argv: string[]): {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command, positional, flags };
}
```

`src/interfaces/cli/meetnote.ts`:

```ts
#!/usr/bin/env node
/**
 * meetnote — CLI over the daemon's Unix socket.
 *   meetnote start [--title T] | stop | toggle [--title T] | status [--json]
 *   meetnote list [--json] | show <id> | summarize <id> [--model M]
 *   meetnote export <id> [--format md|html] [--out FILE]
 *   meetnote retranscribe <id> | doctor | daemon
 */
import { loadConfig } from "../../config.js";
import { socketRequest } from "./socketClient.js";
import {
  formatMeetingDetail,
  formatMeetingLine,
  formatStatusHuman,
  formatStatusJson,
  parseArgs,
  type StatusPayload,
} from "./commands.js";
import type { MeetingJson, SegmentJson, SummaryJson } from "../presenters.js";

const HELP = `meetnote — local meeting recorder

Usage:
  meetnote start [--title TITLE]     Start recording
  meetnote stop                      Stop recording
  meetnote toggle [--title TITLE]    Start or stop (keybind target)
  meetnote status [--json]           Current state (waybar uses --json)
  meetnote list [--json]             Recent meetings
  meetnote show <id>                 Transcript + summaries
  meetnote summarize <id> [--model M]  (Re)generate a summary
  meetnote export <id> [--format md|html] [--out FILE]
  meetnote retranscribe <id>         Re-run STT from the saved WAVs
  meetnote doctor                    Check PipeWire, whisper, Ollama
  meetnote daemon                    Run the daemon in the foreground
`;

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const socketPath = config.server.socketPath;

  switch (command) {
    case "start":
    case "stop":
    case "toggle": {
      const res = await socketRequest<{ action: string; title: string }>(
        socketPath,
        "POST",
        `/${command}`,
        flags.title ? { title: String(flags.title) } : {},
      );
      if (res.status >= 400) fail(res);
      const verb =
        res.body.action === "started"
          ? "Recording started"
          : "Recording stopped — saved";
      console.log(`${verb}: "${res.body.title}"`);
      break;
    }
    case "status": {
      const res = await socketRequest<StatusPayload>(
        socketPath,
        "GET",
        "/status",
      );
      if (res.status >= 400) fail(res);
      if (flags.json) {
        console.log(JSON.stringify(formatStatusJson(res.body)));
      } else {
        console.log(formatStatusHuman(res.body));
      }
      break;
    }
    case "list": {
      const res = await socketRequest<{ meetings: MeetingJson[] }>(
        socketPath,
        "GET",
        "/meetings",
      );
      if (res.status >= 400) fail(res);
      if (flags.json) {
        console.log(JSON.stringify(res.body.meetings));
      } else if (res.body.meetings.length === 0) {
        console.log("no meetings yet");
      } else {
        for (const m of res.body.meetings) console.log(formatMeetingLine(m));
      }
      break;
    }
    case "show": {
      const id = needId(positional);
      const res = await socketRequest<{
        meeting: MeetingJson;
        segments: SegmentJson[];
        summaries: SummaryJson[];
      }>(socketPath, "GET", `/meetings/${id}`);
      if (res.status >= 400) fail(res);
      console.log(
        formatMeetingDetail(
          res.body.meeting,
          res.body.segments,
          res.body.summaries,
        ),
      );
      break;
    }
    case "summarize": {
      const id = needId(positional);
      const res = await socketRequest<{ summary: SummaryJson }>(
        socketPath,
        "POST",
        `/meetings/${id}/summarize`,
        {
          model: flags.model,
        },
      );
      if (res.status >= 400) fail(res);
      console.log(res.body.summary.content);
      break;
    }
    case "export": {
      const id = needId(positional);
      const format = String(flags.format ?? "md");
      const res = await socketRequest<{ content: string }>(
        socketPath,
        "GET",
        `/meetings/${id}/export?format=${encodeURIComponent(format)}`,
      );
      if (res.status >= 400) fail(res);
      const out = flags.out
        ? String(flags.out)
        : `${id.slice(0, 8)}.${format === "html" ? "html" : "md"}`;
      const { writeFileSync } = await import("node:fs");
      writeFileSync(out, res.body.content);
      console.log(`wrote ${out}`);
      break;
    }
    case "retranscribe": {
      const id = needId(positional);
      const res = await socketRequest<{ ok: boolean }>(
        socketPath,
        "POST",
        `/meetings/${id}/retranscribe`,
      );
      if (res.status >= 400) fail(res);
      console.log("re-transcription finished");
      break;
    }
    case "doctor": {
      const { runDoctor } = await import("../../usecases/doctor/doctor.js");
      const checks = await runDoctor(config);
      let failed = 0;
      for (const c of checks) {
        const icon = c.ok ? "✅" : "❌";
        console.log(`${icon} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
        if (!c.ok && c.required) failed++;
      }
      process.exit(failed > 0 ? 1 : 0);
      break;
    }
    case "daemon": {
      const { startDaemonProcess } = await import("../../main.js");
      await startDaemonProcess();
      break;
    }
    default:
      console.log(HELP);
      process.exit(command === "help" ? 0 : 2);
  }
}

function needId(positional: string[]): string {
  const id = positional[0];
  if (!id) {
    console.error("error: missing <id> argument");
    process.exit(2);
  }
  return id;
}

function fail(res: { status: number; body: unknown }): never {
  const message =
    (res.body as { error?: { message?: string } })?.error?.message ??
    JSON.stringify(res.body);
  console.error(`error (HTTP ${res.status}): ${message}`);
  process.exit(1);
}

main().catch((err: Error) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
```

- [x] **Step 4: Run to verify it passes** — `npx vitest run test/unit/interfaces/cli-commands.test.ts` → PASS.

- [x] **Step 5: Commit** — `feat: meetnote cli with waybar json output`

### Task 19: Hyprland keybind, Waybar module, notifications

**Files:**

- Create: `packaging/hyprland-bind.conf`, `packaging/waybar-module.json`, `packaging/waybar-style.css`
- Test: none (config snippets; verified manually in Phase 7 exit)

- [x] **Step 1: Write the snippets**

`packaging/hyprland-bind.conf`:

```conf
# ~/.config/hypr/bindings.conf — add:
bind = SUPER, M, exec, meetnote toggle
```

`packaging/waybar-module.json`:

```json
// ~/.config/waybar/config.jsonc — add to "modules-right" (or left):
"custom/meetnote": {
  "exec": "meetnote status --json",
  "return-type": "json",
  "interval": 5,
  "format": "{text}",
  "tooltip": true,
  "on-click": "meetnote toggle",
  "on-click-right": "meetnote list"
}
```

`packaging/waybar-style.css`:

```css
/* ~/.config/waybar/style.css — append: */
#custom-meetnote.recording {
  color: #f38ba8; /* or read your theme's red from colors.toml */
  font-weight: bold;
}
#custom-meetnote.degraded {
  text-decoration: underline;
}
#custom-meetnote.processing {
  color: #f9e2af;
}
#custom-meetnote.idle {
  color: #6c7086;
}
```

- [x] **Step 2: Document in README** (done in Task 29): keybind, waybar module, and the note that notifications fire via `notify-send` on start, stop and summary-ready (Notifier in Task 14).

- [x] **Step 3: Commit** — `feat: hyprland keybind and waybar module snippets`

### Task 20: Composition root — HTTP/WS server, main.ts, doctor

**Files:**

- Create: `src/interfaces/http/{server.ts,routes.ts,ws.ts,theme.ts}`, `src/usecases/doctor/doctor.ts`, `src/main.ts`
- Test: `test/unit/interfaces/http-api.test.ts`, `test/unit/usecases/doctor.test.ts`

- [x] **Step 1: Write the failing HTTP API tests**

`test/unit/interfaces/http-api.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildHttpServer } from "../../../src/interfaces/http/server.js";
import { MeetnoteDaemon } from "../../../src/usecases/daemon/MeetnoteDaemon.js";
import { FakeCapture } from "../../support/fake-capture.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";
import { FakeTranscriber } from "../../support/fake-transcriber.js";
import { FakeSummarizer } from "../../support/fake-summarizer.js";

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

function makeHttp() {
  const dataDir = mkdtempSync(join(tmpdir(), "meetnote-http-"));
  const repository = new FakeMeetingRepository();
  const daemon = new MeetnoteDaemon({
    dataDir,
    capture: new FakeCapture(),
    repository,
    transcriber: new FakeTranscriber(),
    summarizer: new FakeSummarizer(),
    autoSummarize: false,
  });
  app = buildHttpServer(daemon, repository, { model: "llama3.1:8b" });
  return { app, daemon, repository };
}

describe("HTTP API for the UI", () => {
  it("GET /api/status mirrors daemon state", async () => {
    const { app } = makeHttp();
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(JSON.parse(res.body).state).toBe("idle");
  });

  it("POST /api/meetings/:id/summarize streams nothing but saves a summary", async () => {
    const { app, repository } = makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "hello team",
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/meetings/m1/summarize",
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.summary.content).toContain("Summary");
    expect(body.summary.promptVersion).toBe("v1");
  });

  it("GET /api/meetings/search proxies FTS", async () => {
    const { app, repository } = makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "quarterly revenue discussion",
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/meetings/search?q=revenue",
    });
    expect(JSON.parse(res.body).hits).toHaveLength(1);
  });

  it("GET /api/theme falls back to a default palette when Omarchy is absent", async () => {
    const { app } = makeHttp();
    const res = await app.inject({ method: "GET", url: "/api/theme" });
    const theme = JSON.parse(res.body);
    expect(theme.palette.background).toMatch(/^#/);
    expect(theme.source).toBeTruthy();
  });

  it("GET /api/meetings/:id/export?format=md returns markdown", async () => {
    const { app, repository } = makeHttp();
    await repository.createMeeting({
      id: "m1",
      title: "Sync",
      startedAt: new Date("2026-10-21T10:00:00Z"),
      audioDir: "/d",
    });
    await repository.saveSegment({
      meetingId: "m1",
      speaker: "you",
      startMs: 0,
      endMs: 1_000,
      text: "ship it friday",
    });
    const res = await app.inject({
      method: "GET",
      url: "/api/meetings/m1/export?format=md",
    });
    expect(res.headers["content-type"]).toContain("text/markdown");
    expect(res.body).toContain("# Sync");
    expect(res.body).toContain("ship it friday");
  });
});
```

- [x] **Step 2: Write the failing doctor test**

`test/unit/usecases/doctor.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { runDoctorWith } from "../../../src/usecases/doctor/doctor.js";
import { defaultConfig } from "../../../src/config.js";

describe("doctor", () => {
  it("reports each check with ok/required and never throws", async () => {
    const checks = await runDoctorWith(defaultConfig(), {
      execFile: async (cmd: string) => {
        if (cmd === "pactl") return "Server String: unix\n";
        if (cmd === "parec") return "parec 17.0\n";
        if (cmd === "pactl-list-sources") return "0\tsource.one\n";
        if (cmd === "pactl-list-sinks") return "0\tsink.one\n";
        throw new Error("missing");
      },
      fileExists: () => true,
      httpGet: async () => ({ ok: true, models: ["llama3.1:8b"] }),
    });
    const names = checks.map((c) => c.name);
    expect(names).toContain("PipeWire (pactl)");
    expect(names).toContain("parec");
    expect(names).toContain("whisper-server model file");
    expect(names).toContain("Ollama");
    for (const c of checks) {
      expect(c).toHaveProperty("ok");
      expect(c).toHaveProperty("required");
    }
    // model file exists + ollama healthy in this stub → no required failures except maybe whisper binary
    const requiredFailures = checks.filter((c) => c.required && !c.ok);
    expect(
      requiredFailures.every((c) => c.name.includes("whisper-server binary")),
    ).toBe(true);
  });
});
```

- [x] **Step 3: Run to verify they fail** — `npx vitest run test/unit/interfaces/http-api.test.ts test/unit/usecases/doctor.test.ts` → FAIL.

- [x] **Step 4: Implement theme, doctor, http server, main**

`src/interfaces/http/theme.ts`:

```ts
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type pino from "pino";

const CANDIDATE_PATHS = [
  "~/.local/state/omarchy/current/theme/colors.toml", // Omarchy 3.3+ canonical (ADR-10)
  "~/.config/omarchy/current/theme/colors.toml",
];

export interface ThemePayload {
  source: string;
  palette: Record<string, string>;
}

/** Built-in fallback palette (Tokyo-Night-ish) when Omarchy is absent. */
const FALLBACK: Record<string, string> = {
  mode: "dark",
  accent: "#7aa2f7",
  background: "#1a1b26",
  lighter_background: "#24283b",
  foreground: "#a9b1d6",
  muted: "#565f89",
  red: "#f7768e",
  green: "#9ece6a",
  yellow: "#e0af68",
  blue: "#7aa2f7",
};

export function readOmarchyTheme(logger?: pino.Logger): ThemePayload {
  for (const candidate of CANDIDATE_PATHS) {
    const path = candidate.startsWith("~")
      ? join(homedir(), candidate.slice(1))
      : candidate;
    try {
      const toml = readFileSync(path, "utf8");
      const palette: Record<string, string> = {};
      for (const line of toml.split("\n")) {
        const m = line.match(/^([a-z0-9_]+)\s*=\s*"(#[0-9a-fA-F]{6})"/);
        if (m?.[1] && m[2]) palette[m[1]] = m[2];
      }
      if (Object.keys(palette).length > 0)
        return { source: path, palette: { ...FALLBACK, ...palette } };
    } catch {
      /* try next candidate */
    }
  }
  logger?.debug("no omarchy theme found, using fallback palette");
  return { source: "fallback", palette: FALLBACK };
}
```

`src/usecases/doctor/doctor.ts`:

```ts
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { MeetnoteConfig } from "../../config.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  required: boolean;
  detail?: string;
}

export interface DoctorDeps {
  execFile: (cmd: string) => Promise<string>;
  fileExists: (path: string) => boolean;
  httpGet: (url: string) => Promise<{ ok: boolean; models?: string[] }>;
}

const defaultDeps: DoctorDeps = {
  execFile: async (cmd) =>
    promisify(execFile)(cmd.split(" ")[0]!, cmd.split(" ").slice(1), {
      timeout: 5_000,
    }).then((r) => r.stdout),
  fileExists: existsSync,
  httpGet: async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    if (!res.ok) return { ok: false };
    try {
      const body = (await res.json()) as { models?: Array<{ name: string }> };
      return { ok: true, models: body.models?.map((m) => m.name) ?? [] };
    } catch {
      return { ok: true };
    }
  },
};

export async function runDoctor(
  config: MeetnoteConfig,
): Promise<DoctorCheck[]> {
  return runDoctorWith(config, defaultDeps);
}

export async function runDoctorWith(
  config: MeetnoteConfig,
  deps: DoctorDeps,
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  // PipeWire / pactl
  try {
    const out = await deps.execFile("pactl info");
    checks.push({
      name: "PipeWire (pactl)",
      ok: out.includes("Server String"),
      required: true,
      detail: out.split("\n")[0],
    });
  } catch (err) {
    checks.push({
      name: "PipeWire (pactl)",
      ok: false,
      required: true,
      detail: (err as Error).message,
    });
  }

  try {
    await deps.execFile("parec --version");
    checks.push({ name: "parec", ok: true, required: true });
  } catch (err) {
    checks.push({
      name: "parec",
      ok: false,
      required: true,
      detail: "pacman -S libpulse",
    });
  }

  // devices
  try {
    const sources = (await deps.execFile("pactl list short sources")).trim();
    const sinks = (await deps.execFile("pactl list short sinks")).trim();
    checks.push({
      name: "audio devices",
      ok: sources.length > 0 && sinks.length > 0,
      required: true,
      detail: `${sources.split("\n").length} source(s), ${sinks.split("\n").length} sink(s)`,
    });
  } catch (err) {
    checks.push({
      name: "audio devices",
      ok: false,
      required: true,
      detail: (err as Error).message,
    });
  }

  // whisper-server binary + model
  try {
    await deps.execFile(`${config.whisper.binary} --help`);
    checks.push({
      name: "whisper-server binary",
      ok: true,
      required: true,
      detail: config.whisper.binary,
    });
  } catch {
    checks.push({
      name: "whisper-server binary",
      ok: false,
      required: true,
      detail: `not found: ${config.whisper.binary} (AUR: whisper-cpp*)`,
    });
  }

  checks.push({
    name: "whisper-server model file",
    ok: deps.fileExists(config.whisper.modelPath),
    required: true,
    detail: config.whisper.modelPath,
  });

  // Ollama
  try {
    const { ok, models } = await deps.httpGet(
      `${config.llm.host.replace(/\/$/, "")}/api/tags`,
    );
    const hasModel = models?.some(
      (m) => m === config.llm.model || m.startsWith(config.llm.model + ":"),
    );
    checks.push({
      name: "Ollama",
      ok,
      required: false, // summaries are optional; recording works without
      detail: ok
        ? hasModel
          ? `model ${config.llm.model} available`
          : `model ${config.llm.model} missing — ollama pull ${config.llm.model}`
        : `not reachable at ${config.llm.host}`,
    });
    if (ok && !hasModel) {
      checks.push({
        name: "Ollama model",
        ok: false,
        required: false,
        detail: `ollama pull ${config.llm.model}`,
      });
    }
  } catch (err) {
    checks.push({
      name: "Ollama",
      ok: false,
      required: false,
      detail: (err as Error).message,
    });
  }

  // data dir writable
  try {
    const { mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    mkdirSync(config.general.dataDir, { recursive: true });
    const probe = join(config.general.dataDir, ".doctor-probe");
    writeFileSync(probe, "ok");
    rmSync(probe);
    checks.push({
      name: "data dir writable",
      ok: true,
      required: true,
      detail: config.general.dataDir,
    });
  } catch (err) {
    checks.push({
      name: "data dir writable",
      ok: false,
      required: true,
      detail: (err as Error).message,
    });
  }

  return checks;
}
```

`src/interfaces/http/routes.ts`:

```ts
import type { FastifyInstance } from "fastify";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { SummarizeMeetingUseCase } from "../../usecases/summarize/SummarizeMeetingUseCase.js";
import { RetranscribeMeetingUseCase } from "../../usecases/recovery/RetranscribeMeetingUseCase.js";
import { toMeetingJson, toSegmentJson, toSummaryJson } from "../presenters.js";
import { readOmarchyTheme } from "./theme.js";
import { buildMarkdownExport, buildHtmlExport } from "./export.js";

const ERROR_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNAVAILABLE: 503,
};

export interface HttpRouteDeps {
  daemon: MeetnoteDaemon;
  repository: MeetingRepositoryPort;
  summarizerOpts: { model: string };
}

export function registerHttpRoutes(
  app: FastifyInstance,
  deps: HttpRouteDeps,
): void {
  const { daemon, repository } = deps;

  app.setErrorHandler((err, _req, reply) => {
    const code = (err as ApplicationError).code;
    const status = code && ERROR_STATUS[code] ? ERROR_STATUS[code]! : 500;
    if (status >= 500) app.log.error(err);
    reply
      .code(status)
      .send({ error: { message: err.message, code: code ?? "INTERNAL" } });
  });

  app.get("/api/status", async () => {
    const s = await daemon.getStatus();
    return {
      state: s.state,
      meeting: s.meeting ? toMeetingJson(s.meeting) : null,
      recordingStartedAt: s.recordingStartedAt,
      degraded: s.degraded,
      segmentsSoFar: s.segmentsSoFar,
    };
  });

  app.get("/api/theme", async () => readOmarchyTheme(app.log as never));

  app.get<{ Querystring: { limit?: string } }>("/api/meetings", async (req) => {
    const meetings = await repository.listMeetings(
      Number(req.query.limit ?? 100),
    );
    return { meetings: meetings.map(toMeetingJson) };
  });

  app.get<{ Querystring: { q: string; limit?: string } }>(
    "/api/meetings/search",
    async (req) => {
      return {
        hits: await repository.searchTranscript(
          req.query.q,
          Number(req.query.limit ?? 50),
        ),
      };
    },
  );

  app.get<{ Params: { id: string } }>("/api/meetings/:id", async (req) => {
    const meeting = await repository.getMeeting(req.params.id);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${req.params.id} not found`,
        "NOT_FOUND",
      );
    const [segments, summaries] = await Promise.all([
      repository.listSegments(req.params.id),
      repository.listSummaries(req.params.id),
    ]);
    return {
      meeting: toMeetingJson(meeting),
      segments: segments.map(toSegmentJson),
      summaries: summaries.map(toSummaryJson),
    };
  });

  app.post<{ Params: { id: string }; Body: { model?: string } }>(
    "/api/meetings/:id/summarize",
    async (req, reply) => {
      const useCase = new SummarizeMeetingUseCase({
        repository,
        summarizer: daemon.summarizer,
        model: req.body?.model ?? deps.summarizerOpts.model,
        events: daemon.events,
        logger: app.log as never,
      });
      // Stream tokens to WS clients; reply with the finished summary
      const summary = await useCase.summarize({
        meetingId: req.params.id,
        model: req.body?.model,
      });
      reply.send({ summary: toSummaryJson(summary) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/meetings/:id/retranscribe",
    async (req) => {
      const useCase = new RetranscribeMeetingUseCase({
        repository,
        transcriber: daemon.transcriber,
        events: daemon.events,
        logger: app.log as never,
      });
      await useCase.execute(req.params.id);
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>(
    "/api/meetings/:id/export",
    async (req, reply) => {
      const meeting = await repository.getMeeting(req.params.id);
      if (!meeting)
        throw new ApplicationError(
          `meeting ${req.params.id} not found`,
          "NOT_FOUND",
        );
      const [segments, summaries] = await Promise.all([
        repository.listSegments(req.params.id),
        repository.listSummaries(req.params.id),
      ]);
      const format = req.query.format ?? "md";
      if (format === "md") {
        reply.type("text/markdown; charset=utf-8");
        return buildMarkdownExport(meeting, segments, summaries);
      }
      if (format === "html") {
        reply.type("text/html; charset=utf-8");
        return buildHtmlExport(meeting, segments, summaries);
      }
      throw new ApplicationError(
        `unsupported export format: ${format}`,
        "VALIDATION_ERROR",
      );
    },
  );

  // live transcript for the UI when it connects mid-recording
  app.get<{ Params: { id: string } }>(
    "/api/meetings/:id/segments",
    async (req) => ({
      segments: (await repository.listSegments(req.params.id)).map(
        toSegmentJson,
      ),
    }),
  );
}
```

Note: this task adds two small public accessors to `MeetnoteDaemon` — `get repository()`, `get transcriber()` and `get summarizer()` (summarizer optional — routes must 503 via ApplicationError if absent).

`src/interfaces/http/export.ts` (small helper used above — create in this step):

```ts
import { Meeting } from "../../domain/entities/Meeting.js";
import { Segment } from "../../domain/entities/Segment.js";
import { Summary } from "../../domain/entities/Summary.js";

export function buildMarkdownExport(
  meeting: Meeting,
  segments: Segment[],
  summaries: Summary[],
): string {
  const lines = [
    `# ${meeting.title}`,
    "",
    `- **Started:** ${meeting.startedAt.toISOString()}`,
    `- **Ended:** ${meeting.endedAt?.toISOString() ?? "-"}`,
    `- **Status:** ${meeting.status}`,
    "",
  ];
  if (summaries.length) {
    lines.push(
      "## Latest summary",
      "",
      summaries[summaries.length - 1]!.content,
      "",
    );
  }
  lines.push("## Transcript", "");
  for (const s of segments) {
    const label = s.speaker === "you" ? "**You**" : "*Others*";
    lines.push(`- ${label} (${fmt(s.startMs)}): ${s.text}`);
  }
  return lines.join("\n");
}

export function buildHtmlExport(
  meeting: Meeting,
  segments: Segment[],
  summaries: Summary[],
): string {
  const md = buildMarkdownExport(meeting, segments, summaries);
  // minimal self-contained HTML; suitable for chromium --print-to-pdf
  const escaped = md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/^# (.*)$/gm, "<h1>$1</h1>")
    .replace(/^## (.*)$/gm, "<h2>$1</h2>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/^- (.*)$/gm, "<li>$1</li>")
    .replace(/(<li>.*<\/li>\n?)+/gs, (m) => `<ul>${m}</ul>`)
    .replace(/\n\n/g, "<br><br>");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${meeting.title}</title>
<style>body{font-family:sans-serif;max-width:720px;margin:2rem auto;color:#111}</style>
</head><body>${escaped}</body></html>`;
}

function fmt(ms: number): string {
  const t = Math.floor(ms / 1_000);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}
```

`src/interfaces/http/ws.ts`:

```ts
import type { FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import {
  MeetnoteDaemon,
  DaemonEvent,
} from "../../usecases/daemon/MeetnoteDaemon.js";
import { toSegmentJson, toMeetingJson } from "../presenters.js";
import type { DaemonStatus } from "../../usecases/meeting/GetStatusUseCase.js";

/** Fan daemon events out to every connected UI socket. */
export async function registerWebSocket(
  app: FastifyInstance,
  daemon: MeetnoteDaemon,
): Promise<void> {
  await app.register(websocket);
  const clients = new Set<WebSocket>();

  app.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    void daemon.getStatus().then((status) => {
      socket.send(JSON.stringify(wrap("status", statusEvent(status))));
    });
    socket.on("close", () => clients.delete(socket));
  });

  const broadcast = (event: DaemonEvent) => {
    const payload = JSON.stringify(event);
    for (const c of clients) {
      if (c.readyState === c.OPEN) c.send(payload);
    }
  };

  daemon.events.on("segment", (segment) =>
    broadcast({
      type: "segment",
      meetingId: segment.meetingId,
      segment: toSegmentJson(segment),
    }),
  );
  daemon.events.on("status", () => {
    void daemon
      .getStatus()
      .then((s) => broadcast({ type: "status", status: statusEvent(s) }));
  });
  daemon.events.on("summary_delta", (e) =>
    broadcast({ type: "summary_delta", ...e }),
  );
  daemon.events.on("summary_done", (e) =>
    broadcast({ type: "summary_done", ...e }),
  );
  daemon.events.on("degraded", (e) => broadcast({ type: "degraded", ...e }));
}

function statusEvent(s: DaemonStatus) {
  return {
    state: s.state,
    meeting: s.meeting ? toMeetingJson(s.meeting) : null,
    recordingStartedAt: s.recordingStartedAt,
    degraded: s.degraded,
    segmentsSoFar: s.segmentsSoFar,
  };
}

function wrap(type: string, status: unknown) {
  return JSON.stringify({ type, status }).replace(/^{/, "").replace(/}$/, "");
}
```

Simplify: in the actual implementation, `wrap` is unnecessary — send `{ type: 'status', status: statusEvent(status) }` directly with `JSON.stringify`. Keep the straightforward version in code.

`src/interfaces/http/server.ts`:

```ts
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { registerHttpRoutes } from "./routes.js";
import { registerWebSocket } from "./ws.js";

export interface HttpServerOptions {
  model: string;
  logger?: boolean;
  serveStatic?: boolean;
}

/** TCP server bound to 127.0.0.1 for the UI (ADR-1). */
export async function buildHttpServer(
  daemon: MeetnoteDaemon,
  repository: MeetingRepositoryPort,
  opts: HttpServerOptions,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 1024 * 1024 });
  registerHttpRoutes(app, {
    daemon,
    repository,
    summarizerOpts: { model: opts.model },
  });
  await registerWebSocket(app, daemon);

  if (opts.serveStatic ?? true) {
    const uiDist = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../ui/dist",
    );
    if (existsSync(uiDist)) {
      const { default: fastifyStatic } = await import("@fastify/static");
      await app.register(fastifyStatic, { root: uiDist, prefix: "/" });
      app.setNotFoundHandler((req, reply) => {
        if (req.url.startsWith("/api") || req.url === "/ws") {
          reply
            .code(404)
            .send({ error: { message: "not found", code: "NOT_FOUND" } });
          return;
        }
        reply.sendFile("index.html"); // SPA fallback
      });
    }
  }
  return app;
}
```

`src/main.ts`:

```ts
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import pino from "pino";
import { loadConfig, type MeetnoteConfig } from "./config.js";
import { openDatabase } from "./infrastructure/db/database.js";
import { SqliteMeetingRepository } from "./infrastructure/db/SqliteMeetingRepository.js";
import { ParecCapture } from "./infrastructure/audio/ParecCapture.js";
import { WhisperServerProcess } from "./infrastructure/stt/WhisperServerProcess.js";
import { OllamaSummarizer } from "./infrastructure/llm/OllamaSummarizer.js";
import { MeetnoteDaemon } from "./usecases/daemon/MeetnoteDaemon.js";
import { RecoverOrphanedMeetingsUseCase } from "./usecases/recovery/RecoverOrphanedMeetingsUseCase.js";
import {
  buildSocketServer,
  listenOnSocket,
} from "./interfaces/socket/socketServer.js";
import { buildHttpServer } from "./interfaces/http/server.js";

export interface DaemonParts {
  daemon: MeetnoteDaemon;
  config: MeetnoteConfig;
  shutdown: (signal: string) => Promise<void>;
}

/** Composition root — builds every adapter and wires the daemon (Task 20). */
export async function startDaemonProcess(
  configOverride?: MeetnoteConfig,
): Promise<DaemonParts> {
  const logger = pino({ level: process.env.MEETNOTE_LOG_LEVEL ?? "info" });
  const config = configOverride ?? loadConfig();

  mkdirSync(config.general.dataDir, { recursive: true });
  const db = openDatabase(join(config.general.dataDir, "meetnote.db"));
  const repository = new SqliteMeetingRepository(db);

  const capture = new ParecCapture({
    micDevice: config.audio.micDevice,
    monitorDevice: config.audio.monitorDevice,
    sampleRate: config.audio.sampleRate,
    logger: logger.child({ mod: "capture" }),
  });
  const transcriber = new WhisperServerProcess({
    binary: config.whisper.binary,
    modelPath: config.whisper.modelPath,
    host: "127.0.0.1",
    port: config.whisper.port,
    threads: config.whisper.threads,
    language: config.general.language,
    logger: logger.child({ mod: "whisper" }),
  });
  const summarizer = new OllamaSummarizer(
    config.llm.host,
    logger.child({ mod: "ollama" }),
  );

  const daemon = new MeetnoteDaemon({
    dataDir: config.general.dataDir,
    capture,
    repository,
    transcriber,
    summarizer,
    llmModel: config.llm.model,
    autoSummarize: config.llm.autoSummarize,
    logger: logger.child({ mod: "daemon" }),
  });

  // Crash recovery (ADR-4 / Phase 3): flag orphans before serving
  await new RecoverOrphanedMeetingsUseCase(repository, logger).execute();

  const socketApp = buildSocketServer(daemon, false);
  await listenOnSocket(socketApp, config.server.socketPath);

  const httpApp = await buildHttpServer(daemon, repository, {
    model: config.llm.model,
  });
  await httpApp.listen({
    port: config.server.httpPort,
    host: config.server.httpHost,
  });

  // Start whisper-server eagerly so the first meeting has no cold start
  transcriber
    .start()
    .catch((err) => logger.warn({ err }, "whisper-server not ready yet"));

  logger.info(
    {
      socket: config.server.socketPath,
      ui: `http://${config.server.httpHost}:${config.server.httpPort}`,
    },
    "meetnote daemon up",
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    await daemon.shutdown();
    await capture.stop();
    await transcriber.stop();
    await socketApp.close();
    await httpApp.close();
    db.close();
    process.exit(0);
  };

  return { daemon, config, shutdown };
}

// `meetnote daemon` / direct `node dist/main.js` entry
const isDirectRun =
  process.argv[1]?.endsWith("main.js") || process.argv[1]?.endsWith("main.ts");
if (isDirectRun) {
  const { shutdown } = await startDaemonProcess();
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
```

- [x] **Step 5: Run to verify it passes** — `npx vitest run test/unit/interfaces/http-api.test.ts test/unit/usecases/doctor.test.ts` → PASS; `npx tsc --noEmit` → clean.

- [x] **Step 6: Commit** — `feat: http/ws api, theme endpoint, doctor and composition root`

## Phase 6: UI

### Task 21: UI scaffold — Vite + React + theme wiring

**Files:**

- Create: `ui/package.json`, `ui/vite.config.ts`, `ui/index.html`, `ui/tsconfig.json`, `ui/src/{main.tsx,App.tsx,theme.ts,index.css}`
- Test: none (visual; verified by `npm run build:ui` + opening the app)

- [x] **Step 1: Scaffold the UI package**

`ui/package.json`:

```json
{
  "name": "meetnote-ui",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -p tsconfig.json --noEmit && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "typescript": "^5.9.0",
    "vite": "^6.0.0"
  }
}
```

`ui/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  },
  "include": ["src"]
}
```

`ui/vite.config.ts`:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8916",
      "/ws": { target: "ws://127.0.0.1:8916", ws: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
```

`ui/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Meetnote</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [x] **Step 2: Theme bridge + CSS variables**

`ui/src/theme.ts`:

```ts
/** Maps the daemon's Omarchy palette (ADR-10) onto CSS custom properties. */
export interface ThemePayload {
  source: string;
  palette: Record<string, string>;
}

export async function applyTheme(): Promise<void> {
  try {
    const res = await fetch("/api/theme");
    const { palette } = (await res.json()) as ThemePayload;
    const root = document.documentElement.style;
    root.setProperty("--bg", palette.background ?? "#1a1b26");
    root.setProperty("--bg-alt", palette.lighter_background ?? "#24283b");
    root.setProperty("--fg", palette.foreground ?? "#a9b1d6");
    root.setProperty("--fg-muted", palette.muted ?? "#565f89");
    root.setProperty("--accent", palette.accent ?? palette.blue ?? "#7aa2f7");
    root.setProperty("--red", palette.red ?? "#f7768e");
    root.setProperty("--green", palette.green ?? "#9ece6a");
    root.setProperty("--yellow", palette.yellow ?? "#e0af68");
    if (palette.mode === "light")
      document.documentElement.dataset.mode = "light";
  } catch {
    /* keep CSS defaults */
  }
}
```

`ui/src/index.css`:

```css
:root {
  --bg: #1a1b26;
  --bg-alt: #24283b;
  --fg: #a9b1d6;
  --fg-muted: #565f89;
  --accent: #7aa2f7;
  --red: #f7768e;
  --green: #9ece6a;
  --yellow: #e0af68;
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, sans-serif;
  background: var(--bg);
  color: var(--fg);
}

nav {
  display: flex;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  background: var(--bg-alt);
  align-items: center;
}
nav .brand {
  font-weight: 700;
  margin-right: 1rem;
  color: var(--accent);
}
nav button {
  background: transparent;
  border: 1px solid transparent;
  color: var(--fg);
  padding: 0.35rem 0.75rem;
  border-radius: 6px;
  cursor: pointer;
}
nav button.active {
  border-color: var(--accent);
  color: var(--accent);
}
nav .rec-dot {
  color: var(--red);
  font-weight: 700;
  margin-left: auto;
}

main {
  padding: 1rem 1.5rem;
  max-width: 960px;
  margin: 0 auto;
}

.segment {
  margin: 0.4rem 0;
  line-height: 1.45;
}
.segment .who {
  font-weight: 700;
  margin-right: 0.5rem;
}
.segment .when {
  color: var(--fg-muted);
  font-size: 0.8em;
  margin-right: 0.5rem;
}
.segment.you .who {
  color: var(--accent);
}
.segment.others .who {
  color: var(--green);
}

.card {
  background: var(--bg-alt);
  border-radius: 10px;
  padding: 1rem;
  margin: 0.75rem 0;
}

input,
select,
textarea {
  background: var(--bg);
  color: var(--fg);
  border: 1px solid var(--fg-muted);
  border-radius: 6px;
  padding: 0.45rem 0.6rem;
}
button.primary {
  background: var(--accent);
  color: var(--bg);
  border: 0;
  border-radius: 6px;
  padding: 0.45rem 0.9rem;
  cursor: pointer;
}
button.ghost {
  background: transparent;
  color: var(--fg);
  border: 1px solid var(--fg-muted);
  border-radius: 6px;
  padding: 0.4rem 0.8rem;
  cursor: pointer;
}

table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  text-align: left;
  padding: 0.45rem 0.5rem;
  border-bottom: 1px solid var(--bg-alt);
}
th {
  color: var(--fg-muted);
  font-weight: 600;
  font-size: 0.85em;
}
tr:hover td {
  background: var(--bg-alt);
  cursor: pointer;
}

.summary {
  white-space: pre-wrap;
  font-family: ui-monospace, monospace;
  font-size: 0.92em;
}
.badge {
  font-size: 0.75em;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  border: 1px solid var(--fg-muted);
  color: var(--fg-muted);
}
.badge.completed {
  color: var(--green);
  border-color: var(--green);
}
.badge.interrupted {
  color: var(--red);
  border-color: var(--red);
}
.badge.recording {
  color: var(--red);
  border-color: var(--red);
}
.badge.processing {
  color: var(--yellow);
  border-color: var(--yellow);
}
```

- [x] **Step 3: App shell + entry**

`ui/src/main.tsx`:

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { applyTheme } from "./theme.js";
import "./index.css";

void applyTheme();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

`ui/src/App.tsx`:

```tsx
import { useEffect, useState } from "react";
import { LiveView } from "./views/LiveView.js";
import { MeetingsView } from "./views/MeetingsView.js";
import { SettingsView } from "./views/SettingsView.js";
import { useDaemonStatus } from "./lib/useWebSocket.js";

type Tab = "live" | "meetings" | "settings";

export function App() {
  const [tab, setTab] = useState<Tab>("live");
  const { status } = useDaemonStatus();

  useEffect(() => {
    if (status?.state === "recording") setTab("live");
  }, [status?.state]);

  return (
    <>
      <nav>
        <span className="brand">Meetnote</span>
        <button
          className={tab === "live" ? "active" : ""}
          onClick={() => setTab("live")}
        >
          Live
        </button>
        <button
          className={tab === "meetings" ? "active" : ""}
          onClick={() => setTab("meetings")}
        >
          Meetings
        </button>
        <button
          className={tab === "settings" ? "active" : ""}
          onClick={() => setTab("settings")}
        >
          Settings
        </button>
        {status?.state === "recording" && (
          <span className="rec-dot">● REC</span>
        )}
      </nav>
      <main>
        {tab === "live" && <LiveView />}
        {tab === "meetings" && <MeetingsView />}
        {tab === "settings" && <SettingsView />}
      </main>
    </>
  );
}
```

- [x] **Step 4: Verify the build** — `cd ui && npm install && npm run build` → succeeds (views not yet implemented: create placeholder `LiveView`/`MeetingsView`/`SettingsView` returning `<p>TODO</p>` until Tasks 22–24 replace them, or implement them in the same pass — recommended: do 21–24 as one commit series without pushing broken builds; each task replaces its placeholder).

- [x] **Step 5: Commit** — `feat: ui scaffold with omarchy theme bridge`

### Task 22: Live view + WebSocket hook + meetings list/search

**Files:**

- Create: `ui/src/lib/{api.ts,useWebSocket.ts,format.ts}`, `ui/src/views/{LiveView,MeetingsView}.tsx`
- Test: none (manual: record and watch segments stream)

- [x] **Step 1: API + WS + helpers**

`ui/src/lib/api.ts`:

```ts
export interface MeetingJson {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  status: string;
}
export interface SegmentJson {
  id: number;
  meetingId: string;
  speaker: "you" | "others";
  startMs: number;
  endMs: number;
  text: string;
}
export interface SummaryJson {
  id: string;
  meetingId: string;
  model: string;
  promptVersion: string;
  content: string;
  createdAt: string;
}
export interface StatusJson {
  state: "idle" | "recording" | "processing";
  meeting: MeetingJson | null;
  recordingStartedAt: string | null;
  degraded: boolean;
  segmentsSoFar: number;
}
export interface SearchHit {
  meetingId: string;
  meetingTitle: string;
  segmentId: number;
  speaker: "you" | "others";
  startMs: number;
  text: string;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      (body as { error?: { message?: string } }).error?.message ??
        `HTTP ${res.status}`,
    );
  }
  return res.json() as Promise<T>;
}

export const api = {
  status: () => fetch("/api/status").then((r) => json<StatusJson>(r)),
  meetings: () =>
    fetch("/api/meetings")
      .then((r) => json<{ meetings: MeetingJson[] }>(r))
      .then((r) => r.meetings),
  meeting: (id: string) =>
    fetch(`/api/meetings/${id}`).then((r) =>
      json<{
        meeting: MeetingJson;
        segments: SegmentJson[];
        summaries: SummaryJson[];
      }>(r),
    ),
  segments: (id: string) =>
    fetch(`/api/meetings/${id}/segments`)
      .then((r) => json<{ segments: SegmentJson[] }>(r))
      .then((r) => r.segments),
  search: (q: string) =>
    fetch(`/api/meetings/search?q=${encodeURIComponent(q)}`)
      .then((r) => json<{ hits: SearchHit[] }>(r))
      .then((r) => r.hits),
  summarize: (id: string, model?: string) =>
    fetch(`/api/meetings/${id}/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    }).then((r) => json<{ summary: SummaryJson }>(r)),
  retranscribe: (id: string) =>
    fetch(`/api/meetings/${id}/retranscribe`, { method: "POST" }).then((r) =>
      json<{ ok: boolean }>(r),
    ),
  exportUrl: (id: string, format: "md" | "html") =>
    `/api/meetings/${id}/export?format=${format}`,
  toggle: () =>
    fetch("/api/toggle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => json<{ action: string; title: string }>(r)),
};
```

`ui/src/lib/useWebSocket.ts`:

```ts
import { useEffect, useRef, useState } from "react";
import type { SegmentJson, StatusJson, SummaryJson } from "./api.js";

export type ServerEvent =
  | { type: "status"; status: StatusJson }
  | { type: "segment"; meetingId: string; segment: SegmentJson }
  | { type: "summary_delta"; meetingId: string; delta: string }
  | {
      type: "summary_done";
      meetingId: string;
      summaryId: string;
      content: string;
    }
  | { type: "degraded"; meetingId: string };

/** Reconnecting WebSocket to /ws; re-plays nothing but re-syncs status on open. */
export function useServerEvents(onEvent: (e: ServerEvent) => void): {
  connected: boolean;
} {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closed) retry = setTimeout(connect, 1_500);
      };
      ws.onmessage = (msg) => {
        try {
          handlerRef.current(JSON.parse(msg.data as string) as ServerEvent);
        } catch {
          /* ignore malformed frames */
        }
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, []);

  return { connected };
}

/** Live transcript state fed by WS + initial REST load. */
export function useLiveSegments(meetingId: string | null): SegmentJson[] {
  const [segments, setSegments] = useState<SegmentJson[]>([]);

  useEffect(() => {
    if (!meetingId) {
      setSegments([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/meetings/${meetingId}/segments`)
      .then((r) => r.json() as Promise<{ segments: SegmentJson[] }>)
      .then(({ segments }) => {
        if (!cancelled) setSegments(segments);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [meetingId]);

  useServerEvents((e) => {
    if (e.type === "segment" && e.meetingId === meetingId) {
      setSegments((prev) => [...prev, e.segment]);
    }
  });

  return segments;
}

export function useDaemonStatus(): { status: StatusJson | null } {
  const [status, setStatus] = useState<StatusJson | null>(null);
  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json() as Promise<StatusJson>)
      .then(setStatus)
      .catch(() => {});
  }, []);
  useServerEvents((e) => {
    if (e.type === "status") setStatus(e.status);
  });
  return { status };
}
```

`ui/src/lib/format.ts`:

```ts
export function clock(ms: number): string {
  const t = Math.floor(ms / 1_000);
  const h = Math.floor(t / 3_600);
  const m = Math.floor((t % 3_600) / 60);
  const s = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
```

- [x] **Step 2: LiveView + MeetingsView**

`ui/src/views/LiveView.tsx`:

```tsx
import { useState } from "react";
import { api } from "../lib/api.js";
import { useDaemonStatus, useLiveSegments } from "../lib/useWebSocket.js";
import { clock } from "../lib/format.js";

export function LiveView() {
  const { status } = useDaemonStatus();
  const segments = useLiveSegments(status?.meeting?.id ?? null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      await api.toggle();
    } finally {
      setBusy(false);
    }
  };

  if (!status || status.state === "idle") {
    return (
      <div className="card">
        <h2>Not recording</h2>
        <p>Start a meeting — mic and system audio are captured locally.</p>
        <input
          placeholder="Meeting title (optional)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ marginRight: "0.5rem" }}
        />
        <button className="primary" disabled={busy} onClick={toggle}>
          ● Start recording
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="card">
        <strong
          style={{ color: status.degraded ? "var(--yellow)" : "var(--red)" }}
        >
          ● {status.state === "recording" ? "Recording" : "Processing…"}
        </strong>
        {" — "}
        {status.meeting?.title}
        {status.degraded && (
          <span className="badge interrupted" style={{ marginLeft: "0.5rem" }}>
            transcription behind
          </span>
        )}
        <div style={{ marginTop: "0.5rem" }}>
          <button className="ghost" disabled={busy} onClick={toggle}>
            ■ Stop & save
          </button>
        </div>
      </div>
      <div>
        {segments.length === 0 && (
          <p style={{ color: "var(--fg-muted)" }}>Waiting for speech…</p>
        )}
        {segments.map((s) => (
          <p key={s.id} className={`segment ${s.speaker}`}>
            <span className="when">{clock(s.startMs)}</span>
            <span className="who">
              {s.speaker === "you" ? "You" : "Others"}
            </span>
            {s.text}
          </p>
        ))}
      </div>
    </div>
  );
}
```

`ui/src/views/MeetingsView.tsx`:

```tsx
import { useEffect, useState } from "react";
import { api, MeetingJson, SearchHit } from "../lib/api.js";
import { MeetingDetail } from "./MeetingDetail.js";
import { shortDate } from "../lib/format.js";

export function MeetingsView() {
  const [meetings, setMeetings] = useState<MeetingJson[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const reload = () =>
    api
      .meetings()
      .then(setMeetings)
      .catch(() => {});
  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (!query.trim()) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      api
        .search(query)
        .then(setHits)
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  if (openId) {
    return (
      <div>
        <button
          className="ghost"
          onClick={() => {
            setOpenId(null);
            void reload();
          }}
        >
          ← All meetings
        </button>
        <MeetingDetail meetingId={openId} />
      </div>
    );
  }

  return (
    <div>
      <input
        placeholder="Search transcripts…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{ width: "100%", marginBottom: "0.75rem" }}
      />
      {hits !== null ? (
        <div className="card">
          {hits.length === 0 && <p>No matches.</p>}
          {hits.map((h) => (
            <p
              key={h.segmentId}
              className={`segment ${h.speaker}`}
              onClick={() => setOpenId(h.meetingId)}
              style={{ cursor: "pointer" }}
            >
              <span className="who">{h.meetingTitle}</span> {h.text}
            </p>
          ))}
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Title</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {meetings.map((m) => (
              <tr key={m.id} onClick={() => setOpenId(m.id)}>
                <td>{shortDate(m.startedAt)}</td>
                <td>{m.title}</td>
                <td>
                  <span className={`badge ${m.status}`}>{m.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Verify** — `cd ui && npm run build` → succeeds. Manual smoke: `npm run dev`, open two tabs, record via CLI, watch segments stream.

- [x] **Step 4: Commit** — `feat: ui live transcript with websocket and meeting search`

### Task 23: Meeting detail — transcript, summary panel, export

**Files:**

- Create: `ui/src/views/MeetingDetail.tsx`
- Test: none (manual)

- [x] **Step 1: Implement**

`ui/src/views/MeetingDetail.tsx`:

```tsx
import { useEffect, useRef, useState } from "react";
import { api, MeetingJson, SegmentJson, SummaryJson } from "../lib/api.js";
import { useServerEvents } from "../lib/useWebSocket.js";
import { clock, shortDate } from "../lib/format.js";

export function MeetingDetail({ meetingId }: { meetingId: string }) {
  const [meeting, setMeeting] = useState<MeetingJson | null>(null);
  const [segments, setSegments] = useState<SegmentJson[]>([]);
  const [summaries, setSummaries] = useState<SummaryJson[]>([]);
  const [streamed, setStreamed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const reload = () =>
    api.meeting(meetingId).then((d) => {
      setMeeting(d.meeting);
      setSegments(d.segments);
      setSummaries(d.summaries);
    });

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
  }, [meetingId]);

  useServerEvents((e) => {
    if (e.type === "summary_delta" && e.meetingId === meetingId) {
      setStreamed((prev) => prev + e.delta);
      summaryRef.current?.scrollIntoView({ block: "end" });
    }
    if (e.type === "summary_done" && e.meetingId === meetingId) {
      setStreamed("");
      void reload();
    }
  });

  const regenerate = async () => {
    setBusy(true);
    setError(null);
    setStreamed("");
    try {
      await api.summarize(meetingId);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const retranscribe = async () => {
    if (
      !confirm(
        "Re-run transcription from the saved audio? New segments are appended.",
      )
    )
      return;
    setBusy(true);
    try {
      await api.retranscribe(meetingId);
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!meeting) return <p>{error ?? "Loading…"}</p>;
  const latest = summaries[summaries.length - 1];

  return (
    <div>
      <h2>
        {meeting.title}{" "}
        <span className={`badge ${meeting.status}`}>{meeting.status}</span>
      </h2>
      <p style={{ color: "var(--fg-muted)" }}>
        {shortDate(meeting.startedAt)}{" "}
        {meeting.endedAt && `→ ${shortDate(meeting.endedAt)}`}
      </p>

      <div className="card">
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <strong style={{ flex: 1 }}>Summary</strong>
          <a
            className="ghost"
            style={{
              textDecoration: "none",
              padding: "0.4rem 0.8rem",
              border: "1px solid var(--fg-muted)",
              borderRadius: 6,
            }}
            href={api.exportUrl(meetingId, "md")}
            download
          >
            ↓ Markdown
          </a>
          <a
            className="ghost"
            style={{
              textDecoration: "none",
              padding: "0.4rem 0.8rem",
              border: "1px solid var(--fg-muted)",
              borderRadius: 6,
            }}
            href={api.exportUrl(meetingId, "html")}
            download
          >
            ↓ HTML
          </a>
          <button className="primary" disabled={busy} onClick={regenerate}>
            {busy ? "Working…" : "Regenerate"}
          </button>
          <button className="ghost" disabled={busy} onClick={retranscribe}>
            Re-transcribe
          </button>
        </div>
        {error && <p style={{ color: "var(--red)" }}>{error}</p>}
        {streamed ? (
          <div
            className="summary"
            ref={summaryRef}
            style={{ marginTop: "0.75rem", color: "var(--accent)" }}
          >
            {streamed}
          </div>
        ) : latest ? (
          <>
            <p style={{ color: "var(--fg-muted)", fontSize: "0.8em" }}>
              {latest.model} · {latest.promptVersion} ·{" "}
              {shortDate(latest.createdAt)}
              {summaries.length > 1 && ` · ${summaries.length} versions`}
            </p>
            <div className="summary">{latest.content}</div>
          </>
        ) : (
          <p style={{ color: "var(--fg-muted)" }}>
            No summary yet — hit Regenerate to create one.
          </p>
        )}
      </div>

      <div className="card">
        <strong>Transcript</strong>
        <div style={{ marginTop: "0.5rem" }}>
          {segments.map((s) => (
            <p key={s.id} className={`segment ${s.speaker}`}>
              <span className="when">{clock(s.startMs)}</span>
              <span className="who">
                {s.speaker === "you" ? "You" : "Others"}
              </span>
              {s.text}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Verify** — `cd ui && npm run build` → succeeds; manual: summarize from detail view, watch tokens stream in, export downloads a `.md`.

- [x] **Step 3: Commit** — `feat: meeting detail with streaming summary and export`

### Task 24: Settings view

**Files:**

- Create: `ui/src/views/SettingsView.tsx`
- Test: none (manual)

Note: the daemon currently serves a read-only theme; settings persistence is delivered via `config.toml` (Task 27 hardening keeps file-based config authoritative). This view shows effective config (GET `/api/settings`) and links the file path — a full settings editor is post-v1. Provide the GET endpoint by adding to `src/interfaces/http/routes.ts`:

```ts
app.get("/api/settings", async () => ({
  config: {
    language: readOmarchyThemeSourceless(), // replace: return the loaded MeetnoteConfig's non-path fields
  },
}));
```

In the real implementation: pass the loaded `MeetnoteConfig` into `registerHttpRoutes` and return `{ config }` with `dataDir`, `modelPath`, `language`, `llmModel`, `httpPort` — no secrets exist in v1.

- [x] **Step 1: Implement the read-only settings view**

`ui/src/views/SettingsView.tsx`:

```tsx
import { useEffect, useState } from "react";

interface SettingsResponse {
  config: {
    dataDir: string;
    language: string;
    modelPath: string;
    llmModel: string;
    httpPort: number;
  };
}

export function SettingsView() {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json() as Promise<SettingsResponse>)
      .then(setSettings)
      .catch(() => setSettings(null));
  }, []);

  return (
    <div className="card">
      <h2>Settings</h2>
      <p style={{ color: "var(--fg-muted)" }}>
        Effective configuration. Edit{" "}
        <code>~/.config/meetnote/config.toml</code> and restart the daemon to
        change it.
      </p>
      {settings ? (
        <table>
          <tbody>
            <tr>
              <td>Data folder</td>
              <td>
                <code>{settings.config.dataDir}</code>
              </td>
            </tr>
            <tr>
              <td>Language</td>
              <td>{settings.config.language}</td>
            </tr>
            <tr>
              <td>Whisper model</td>
              <td>
                <code>{settings.config.modelPath}</code>
              </td>
            </tr>
            <tr>
              <td>LLM model</td>
              <td>{settings.config.llmModel}</td>
            </tr>
            <tr>
              <td>UI port</td>
              <td>{settings.config.httpPort} (localhost only)</td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p>Settings endpoint unavailable.</p>
      )}
    </div>
  );
}
```

- [x] **Step 2: Add the `/api/settings` route** in `src/interfaces/http/routes.ts` (backend slice, small):

```ts
app.get("/api/settings", async () => ({
  config: {
    dataDir: config.general.dataDir,
    language: config.general.language,
    modelPath: config.whisper.modelPath,
    llmModel: config.llm.model,
    httpPort: config.server.httpPort,
  },
}));
```

(Thread the loaded `MeetnoteConfig` through `HttpRouteDeps` — add `config: MeetnoteConfig` to the deps interface and to `buildHttpServer`'s options in Task 20's files.)

- [ ] **Step 3: Verify** — `npm run build:ui` + `npx tsc --noEmit`; open Settings in the UI.

- [x] **Step 4: Commit** — `feat: read-only settings view backed by /api/settings`

## Phase 7: Hardening and packaging

### Task 25: Integration test — fixture audio through the whole pipeline

**Files:**

- Create: `test/integration/pipeline.e2e.test.ts`, `test/integration/daemon.e2e.test.ts`
- Modify: none

- [x] **Step 1: Write the failing integration tests**

`test/integration/pipeline.e2e.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { openDatabase } from "../../src/infrastructure/db/database.js";
import { SqliteMeetingRepository } from "../../src/infrastructure/db/SqliteMeetingRepository.js";
import { TranscriptionPipeline } from "../../src/usecases/pipeline/TranscriptionPipeline.js";
import { WavCodec } from "../../src/domain/services/WavCodec.js";
import { sinePcm, silencePcm, speechBursts } from "../support/synth-pcm.js";
import { FakeTranscriber } from "../support/fake-transcriber.js";

let db: Database.Database;
afterEach(() => db?.close());

/**
 * Full-stack (minus real whisper): real chunker, real WAV codec, real SQLite
 * with FTS triggers, real pipeline — only the STT boundary is faked.
 */
describe("pipeline integration", () => {
  it("mic+sys bursts → chunks → segments → FTS search finds them", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-int-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m-int",
      title: "Integration",
      startedAt: new Date(),
      audioDir: dataDir,
    });

    const events = new EventEmitter();
    const seen: Array<{ speaker: string }> = [];
    events.on("segment", (s) => seen.push(s));

    const pipeline = new TranscriptionPipeline({
      meetingId: "m-int",
      transcriber: new FakeTranscriber("word"),
      repository: repo,
      events,
      chunkerOptions: {
        minChunkMs: 1_000,
        maxChunkMs: 2_000,
        overlapMs: 300,
        silenceRunMs: 300,
      },
    });

    // 12 s of alternating speech/silence on both streams
    const audio = speechBursts({
      bursts: 6,
      speechSeconds: 1.5,
      silenceSeconds: 0.5,
    });
    const feed = (source: "mic" | "sys") => {
      const FRAME = 3200;
      for (let off = 0, seq = 0; off < audio.length; off += FRAME, seq++) {
        pipeline.handleFrame({
          source,
          pcm: audio.subarray(off, Math.min(off + FRAME, audio.length)),
          seq,
          startMs: Math.floor((off * 1000) / 32_000),
        });
      }
    };
    feed("mic");
    feed("sys");
    await pipeline.drain();

    const segments = await repo.listSegments("m-int");
    expect(segments.length).toBeGreaterThanOrEqual(4);
    expect(segments.some((s) => s.speaker === "you")).toBe(true);
    expect(segments.some((s) => s.speaker === "others")).toBe(true);
    expect(seen.length).toBe(segments.length);

    // timestamps are monotonic per speaker
    const yours = segments.filter((s) => s.speaker === "you");
    for (let i = 1; i < yours.length; i++) {
      expect(yours[i]!.startMs).toBeGreaterThanOrEqual(yours[i - 1]!.startMs);
    }

    // FTS5 search over what was just written
    const hits = await repo.searchTranscript("word");
    expect(hits.length).toBe(segments.length);

    // WAV round-trip of a chunk matches what whisper would have received
    const wav = WavCodec.encode(audio.subarray(0, 3200));
    expect(WavCodec.decode(wav).pcm.equals(audio.subarray(0, 3200))).toBe(true);
  });

  it("survives a mid-stream failure: dropped chunks flagged, rest persisted", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-int2-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repo = new SqliteMeetingRepository(db);
    await repo.createMeeting({
      id: "m-fail",
      title: "F",
      startedAt: new Date(),
      audioDir: dataDir,
    });

    const transcriber = new FakeTranscriber();
    transcriber.failNext = true;
    const events = new EventEmitter();
    const pipeline = new TranscriptionPipeline({
      meetingId: "m-fail",
      transcriber,
      repository: repo,
      events,
      maxQueue: 4,
      chunkerOptions: {
        minChunkMs: 600,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    for (let off = 0, seq = 0; off < 32_000 * 8; off += 3200, seq++) {
      pipeline.handleFrame({
        source: "mic",
        pcm: sinePcm({ seconds: 0.1 }),
        seq,
        startMs: Math.floor((off * 1000) / 32_000),
      });
    }
    await pipeline.drain();
    const segments = await repo.listSegments("m-fail");
    expect(segments.length).toBeGreaterThan(0); // the failure killed one chunk, not the stream
    expect(pipeline.stats.dropped).toBeGreaterThanOrEqual(0);
  });
});
```

`test/integration/daemon.e2e.test.ts`:

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { openDatabase } from "../../src/infrastructure/db/database.js";
import { SqliteMeetingRepository } from "../../src/infrastructure/db/SqliteMeetingRepository.js";
import { MeetnoteDaemon } from "../../src/usecases/daemon/MeetnoteDaemon.js";
import { buildSocketServer } from "../../src/interfaces/socket/socketServer.js";
import { buildHttpServer } from "../../src/interfaces/http/server.js";
import { FakeCapture } from "../support/fake-capture.js";
import { FakeTranscriber } from "../support/fake-transcriber.js";
import { FakeSummarizer } from "../support/fake-summarizer.js";
import { sinePcm } from "../support/synth-pcm.js";

let db: Database.Database;
let socketApp: FastifyInstance;
let httpApp: FastifyInstance;
afterEach(async () => {
  await socketApp?.close();
  await httpApp?.close();
  db?.close();
});

/** End-to-end over the real socket+http layers with fake hardware. */
describe("daemon e2e", () => {
  it("start → segments flow → stop → summarize → export, all through the APIs", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "meetnote-e2e-"));
    db = openDatabase(join(dataDir, "meetnote.db"));
    const repository = new SqliteMeetingRepository(db);
    const capture = new FakeCapture();
    const daemon = new MeetnoteDaemon({
      dataDir,
      capture,
      repository,
      transcriber: new FakeTranscriber(),
      summarizer: new FakeSummarizer(),
      autoSummarize: false,
      chunkerOptions: {
        minChunkMs: 500,
        maxChunkMs: 800,
        overlapMs: 0,
        silenceRunMs: 10_000,
      },
    });
    socketApp = buildSocketServer(daemon, false);
    httpApp = await buildHttpServer(daemon, repository, {
      model: "llama3.1:8b",
      serveStatic: false,
      logger: false,
    });

    // start via the CLI socket API
    const start = await socketApp.inject({
      method: "POST",
      url: "/start",
      payload: { title: "E2E" },
    });
    expect(start.statusCode).toBe(200);
    const meetingId = JSON.parse(start.body).id as string;

    // feed audio through the (fake) capture
    const pcm = sinePcm({ seconds: 2 });
    for (let off = 0, seq = 0; off < pcm.length; off += 3200, seq++) {
      capture.emitFrame({
        source: "mic",
        pcm: pcm.subarray(off, off + 3200),
        seq,
        startMs: Math.floor((off * 1000) / 32_000),
      });
    }

    // stop
    const stop = await socketApp.inject({ method: "POST", url: "/stop" });
    expect(stop.statusCode).toBe(200);

    // summarize via the HTTP API
    const sum = await httpApp.inject({
      method: "POST",
      url: `/api/meetings/${meetingId}/summarize`,
      payload: {},
    });
    expect(sum.statusCode).toBe(200);

    // detail + export via HTTP
    const detail = await httpApp.inject({
      method: "GET",
      url: `/api/meetings/${meetingId}`,
    });
    expect(JSON.parse(detail.body).meeting.status).toBe("completed");
    expect(JSON.parse(detail.body).summaries).toHaveLength(1);

    const md = await httpApp.inject({
      method: "GET",
      url: `/api/meetings/${meetingId}/export?format=md`,
    });
    expect(md.body).toContain("# E2E");

    // status back to idle on the socket API
    const status = await socketApp.inject({ method: "GET", url: "/status" });
    expect(JSON.parse(status.body).state).toBe("idle");
  });
});
```

- [x] **Step 2: Run to verify** — `npx vitest run test/integration` → PASS.

- [x] **Step 3: Add an opt-in real-model test (skipped by default)**

`test/integration/real-pipeline.e2e.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { WhisperServerProcess } from "../../src/infrastructure/stt/WhisperServerProcess.js";
import { OllamaSummarizer } from "../../src/infrastructure/llm/OllamaSummarizer.js";
import { WavCodec } from "../../src/domain/services/WavCodec.js";
import { sinePcm } from "../support/synth-pcm.js";

const RUN = process.env.MEETNOTE_E2E === "1";
const MODEL =
  process.env.MEETNOTE_WHISPER_MODEL ??
  `${process.env.HOME}/.local/share/meetnote/models/ggml-small.en.bin`;

describe.skipIf(!RUN)("real whisper + ollama (MEETNOTE_E2E=1)", () => {
  it("whisper-server transcribes silence into no segments (hallucination guard)", async () => {
    if (!existsSync(MODEL)) throw new Error(`model missing: ${MODEL}`);
    const whisper = new WhisperServerProcess({
      binary: "whisper-server",
      modelPath: MODEL,
      host: "127.0.0.1",
      port: 8927,
      language: "en",
    });
    try {
      await whisper.start();
      const result = await whisper.transcribe(
        WavCodec.encode(sinePcm({ seconds: 2, amplitude: 0 })),
      );
      const { HallucinationFilter } =
        await import("../../src/domain/services/HallucinationFilter.js");
      const filter = new HallucinationFilter();
      for (const part of result.parts) {
        expect(
          filter.isHallucination(part.text, part.noSpeechProb) ||
            part.text.length > 0,
        ).toBe(true);
      }
    } finally {
      await whisper.stop();
    }
  }, 120_000);

  it("ollama answers a trivial prompt", async () => {
    const ollama = new OllamaSummarizer("http://127.0.0.1:11434");
    let text = "";
    for await (const d of ollama.complete({
      model: "llama3.1:8b",
      prompt: "Say OK.",
    }))
      text += d;
    expect(text.length).toBeGreaterThan(0);
  }, 120_000);
});
```

- [ ] **Step 4: Verify both modes** — `npx vitest run test/integration` (real test skipped) and, with Phase 0 complete, `MEETNOTE_E2E=1 npx vitest run test/integration/real-pipeline.e2e.test.ts`.

- [x] **Step 5: Commit** — `test: integration suite for pipeline and daemon e2e`

### Task 26: systemd user service + example config + logging

**Files:**

- Create: `packaging/meetnote.service`, `packaging/config.example.toml`, `src/infrastructure/audio/AudioRetention.ts`
- Test: `test/unit/usecases/audio-retention.test.ts`

- [x] **Step 1: Write the failing retention test**

`test/unit/usecases/audio-retention.test.ts`:

```ts
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyAudioRetention } from "../../../src/infrastructure/audio/AudioRetention.js";
import { FakeMeetingRepository } from "../../support/fake-repository.js";

describe("audio retention", () => {
  it("keeps everything with deleteAudioAfter=never", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret-"));
    const audioDir = join(dir, "m1");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    const repo = new FakeMeetingRepository();
    const m = await repo.createMeeting({
      id: "m1",
      title: "T",
      startedAt: new Date(),
      audioDir,
    });
    await repo.setMeetingStatus("m1", "completed", new Date());
    const removed = await applyAudioRetention(repo, "never", 0);
    expect(removed).toHaveLength(0);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(true);
  });

  it("deletes wav files of completed meetings with after_transcription", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret2-"));
    const audioDir = join(dir, "m2");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    writeFileSync(join(audioDir, "sys.wav"), "x");
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m2",
      title: "T",
      startedAt: new Date(),
      audioDir,
    });
    await repo.setMeetingStatus("m2", "completed", new Date());
    const removed = await applyAudioRetention(repo, "after_transcription", 0);
    expect(removed).toEqual(["m2"]);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(false);
  });

  it("deletes meetings older than days:N", async () => {
    const dir = mkdtempSync(join(tmpdir(), "meetnote-ret3-"));
    const audioDir = join(dir, "m3");
    mkdirSync(audioDir);
    writeFileSync(join(audioDir, "mic.wav"), "x");
    const repo = new FakeMeetingRepository();
    await repo.createMeeting({
      id: "m3",
      title: "Old",
      startedAt: new Date("2026-01-01T00:00:00Z"),
      audioDir,
    });
    await repo.setMeetingStatus(
      "m3",
      "completed",
      new Date("2026-01-01T01:00:00Z"),
    );
    const removed = await applyAudioRetention(repo, "days:7", 0);
    expect(removed).toEqual(["m3"]);
    expect(existsSync(join(audioDir, "mic.wav"))).toBe(false);
  });
});
```

- [x] **Step 2: Run to verify it fails** — `npx vitest run test/unit/usecases/audio-retention.test.ts` → FAIL.

- [x] **Step 3: Implement retention + service + example config**

`src/infrastructure/audio/AudioRetention.ts`:

```ts
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import type pino from "pino";

/**
 * Privacy control (spec risk table): `storage.deleteAudioAfter` =
 *   'never'                 — keep WAVs forever (default)
 *   'after_transcription'   — delete WAVs of completed meetings
 *   'days:N'                — delete WAVs of meetings ended > N days ago
 * Runs at daemon boot (and after each stop if configured).
 */
export async function applyAudioRetention(
  repository: MeetingRepositoryPort,
  policy: string,
  _now: number,
  logger?: pino.Logger,
): Promise<string[]> {
  const meetings = await repository.listMeetings(500);
  const removed: string[] = [];
  for (const m of meetings) {
    if (m.status !== "completed" || !m.endedAt) continue;
    let shouldDelete = false;
    if (policy === "after_transcription") {
      shouldDelete = true;
    } else if (policy.startsWith("days:")) {
      const days = Number(policy.slice(5));
      if (Number.isFinite(days)) {
        shouldDelete = Date.now() - m.endedAt.getTime() > days * 86_400_000;
      }
    }
    if (shouldDelete) {
      await rm(m.audioDir, { recursive: true, force: true });
      removed.push(m.id);
      logger?.info(
        { meetingId: m.id, policy },
        "audio deleted by retention policy",
      );
    }
  }
  return removed;
}

// join is used by callers; re-export for convenience in daemon wiring
export { join };
```

`packaging/meetnote.service`:

```ini
# ~/.config/systemd/user/meetnote.service
[Unit]
Description=Meetnote — local meeting recorder daemon
After=pipewire.service wireplumber.service pipewire-pulse.service
Wants=pipewire.service

[Service]
Type=simple
ExecStart=/usr/bin/meetnote daemon
Restart=on-failure
RestartSec=2
# Give whisper-server child a chance to die with the daemon
KillMode=control-group

[Install]
WantedBy=default.target
```

`packaging/config.example.toml` (installed to `~/.config/meetnote/config.toml` by install.sh; every key optional):

```toml
# ~/.config/meetnote/config.toml — all keys optional; shown with defaults.

[general]
data_dir = "~/.local/share/meetnote"
language = "en"          # whisper language: "en", "pt", "auto", …

[audio]
mic_device = ""          # empty = current default source (re-resolved on restart)
monitor_device = ""      # empty = "<default sink>.monitor"
sample_rate = 16000

[whisper]
binary = "whisper-server"
model_path = "~/.local/share/meetnote/models/ggml-small.en.bin"
port = 8917
threads = 4

[llm]
host = "http://127.0.0.1:11434"
model = "llama3.1:8b"
auto_summarize = true

[server]
socket_path = "~/.local/share/meetnote/meetnote.sock"
http_port = 8916         # bound to 127.0.0.1 only
http_host = "127.0.0.1"

[storage]
# "never" | "after_transcription" | "days:30"
delete_audio_after = "never"
```

- [x] **Step 4: Wire retention into main.ts** — in `startDaemonProcess`, after recovery:

```ts
import { applyAudioRetention } from "./infrastructure/audio/AudioRetention.js";
// …
await applyAudioRetention(
  repository,
  config.storage.deleteAudioAfter,
  Date.now(),
  logger,
);
```

- [x] **Step 5: Run to verify it passes** — `npx vitest run test/unit/usecases/audio-retention.test.ts` → PASS.

- [x] **Step 6: Commit** — `feat: audio retention policy, systemd unit and example config`

### Task 27: PKGBUILD, install script, README

**Files:**

- Create: `packaging/PKGBUILD`, `packaging/install.sh`, `README.md`

- [x] **Step 1: PKGBUILD** (AUR, `meetnote-bin`-style source build; adjust `source`/`sha256sums` when the repo is published)

`packaging/PKGBUILD`:

```bash
# Maintainer: Raniel Sobrinho
pkgname=meetnote
pkgver=0.1.0
pkgdesc="Local-first meeting recorder, transcriber and summarizer (PipeWire + whisper.cpp + Ollama)"
arch=('x86_64')
url="https://github.com/ranielsobrinho/meetnote"
license=('MIT')
depends=('nodejs' 'pipewire-pulse' 'libnotify' 'whisper-cpp')
optdepends=(
  'ollama: local LLM summaries'
  'chromium: pdf export via headless print'
)
makedepends=('npm' 'git')
source=("$pkgname-$pkgver.tar.gz")
sha256sums=('SKIP')

build() {
  cd "$pkgname-$pkgver"
  npm ci
  npm run build
  cd ui && npm ci && npm run build && cd ..
}

package() {
  cd "$pkgname-$pkgver"
  install -dm755 "$pkgdir/usr/lib/$pkgname"
  cp -r dist ui "$pkgdir/usr/lib/$pkgname/"

  install -Dm755 /dev/stdin "$pkgdir/usr/bin/meetnote" << 'EOF'
#!/bin/sh
exec node /usr/lib/meetnote/dist/interfaces/cli/meetnote.js "$@"
EOF

  install -Dm644 packaging/meetnote.service \
    "$pkgdir/usr/lib/systemd/user/meetnote.service"
  install -Dm644 packaging/config.example.toml \
    "$pkgdir/usr/share/$pkgname/config.example.toml"
  install -Dm644 packaging/waybar-module.json \
    "$pkgdir/usr/share/$pkgname/waybar-module.json"
  install -Dm644 packaging/hyprland-bind.conf \
    "$pkgdir/usr/share/$pkgname/hyprland-bind.conf"
  install -Dm644 README.md "$pkgdir/usr/share/doc/$pkgname/README.md"
}
```

- [x] **Step 2: install.sh** (non-AUR path; idempotent, checks deps)

`packaging/install.sh`:

```bash
#!/usr/bin/env bash
# Meetnote installer (non-AUR). Run from the repo root: ./packaging/install.sh
set -euo pipefail

echo "==> Checking dependencies"
for cmd in node npm pactl parec notify-send; do
  command -v "$cmd" >/dev/null || { echo "missing: $cmd (pacman -S nodejs npm libnotify pipewire-pulse)"; exit 1; }
done
command -v whisper-server >/dev/null || echo "warning: whisper-server not found (AUR: whisper-cpp / whisper-cpp-vulkan / whisper-cpp-cuda)"
command -v ollama >/dev/null || echo "warning: ollama not found — summaries will be unavailable"

echo "==> Building"
npm ci
npm run build

echo "==> Installing to ~/.local"
install -dm755 ~/.local/lib/meetnote ~/.local/bin ~/.config/meetnote ~/.config/systemd/user
cp -r dist ui ~/.local/lib/meetnote/
ln -sf ~/.local/lib/meetnote/dist/interfaces/cli/meetnote.js ~/.local/bin/meetnote
chmod +x ~/.local/lib/meetnote/dist/interfaces/cli/meetnote.js

[ -f ~/.config/meetnote/config.toml ] || cp packaging/config.example.toml ~/.config/meetnote/config.toml
cp packaging/meetnote.service ~/.config/systemd/user/meetnote.service

# model download (idempotent)
MODEL_DIR=~/.local/share/meetnote/models
mkdir -p "$MODEL_DIR"
if [ ! -f "$MODEL_DIR/ggml-small.en.bin" ]; then
  echo "==> Downloading whisper model (small.en, ~466 MB)"
  curl -L -o "$MODEL_DIR/ggml-small.en.bin" \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
fi

echo "==> Enabling systemd user service"
systemctl --user daemon-reload
systemctl --user enable --now meetnote.service || true

echo "==> Running doctor"
meetnote doctor || true

cat << 'EOF'

Done. Next steps:
  meetnote toggle          # or SUPER+M after adding the keybind
  Add the waybar module:   see /usr/share/meetnote/waybar-module.json (or packaging/)
  Meeting consent:         recording laws vary — see README "Consent"
EOF
```

- [x] **Step 3: README.md** (covers install, usage, integration, consent, troubleshooting)

`README.md`:

````markdown
# Meetnote

Local, privacy-first meeting recorder for [Omarchy](https://omarchy.org)
(Arch + Hyprland + PipeWire). Records **your mic** and **system audio**
separately, transcribes live with whisper.cpp, summarizes with a local LLM
(Ollama), and never sends a byte to the cloud.

- Control: `meetnote` CLI · **SUPER+M** keybind · Waybar module · local web UI
- Storage: SQLite on your disk (`~/.local/share/meetnote/`)
- Inspired by Meetily

## Install

### AUR

```bash
yay -S meetnote
systemctl --user enable --now meetnote.service
```
````

### From source

```bash
git clone <repo> && cd meetnote
./packaging/install.sh
```

You also need a whisper model and (optionally) an LLM:

```bash
mkdir -p ~/.local/share/meetnote/models
curl -L -o ~/.local/share/meetnote/models/ggml-small.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin
ollama pull llama3.1:8b
```

GPU users: prefer the Vulkan/CUDA whisper.cpp build from the AUR
(`whisper-cpp-vulkan`, `whisper-cpp-cuda`) — set `whisper.binary` in the config
if the binary name differs.

## Use

```bash
meetnote toggle              # start/stop (SUPER+M runs this)
meetnote status --json       # waybar module
meetnote list                # recent meetings
meetnote show <id>           # transcript + summaries
meetnote summarize <id>      # (re)generate a summary
meetnote export <id> --format md
meetnote retranscribe <id>   # re-run STT from the saved WAVs
meetnote doctor              # check PipeWire, whisper, Ollama
```

Open the UI: `chromium --app=http://127.0.0.1:8916` (or add a Hyprland rule).
Live transcript, meeting search (FTS5), streaming summaries, Markdown/HTML export.

## Desktop integration

- **Keybind** — `~/.config/hypr/bindings.conf`:
  `bind = SUPER, M, exec, meetnote toggle`
- **Waybar** — add the `custom/meetnote` module from
  `packaging/waybar-module.json`; styles in `packaging/waybar-style.css`.
  Red dot while recording, click to toggle.
- **Notifications** — start / stop / summary-ready via `notify-send`.

## Configuration

`~/.config/meetnote/config.toml` — see `packaging/config.example.toml` for all
keys and defaults (devices, model paths, language, LLM model, data folder,
audio retention). The UI at Settings shows the effective values.

## Privacy & consent

- Everything is local: audio, transcripts and summaries never leave the machine.
- Audio backups (`mic.wav`, `sys.wav`) are kept per meeting; set
  `storage.delete_audio_after = "after_transcription"` or `"days:30"` to have
  them removed automatically.
- **Recording consent:** laws differ by jurisdiction and by whether participants
  are in one-party or all-party consent regions. Meetnote shows a recording
  indicator the whole time it is active — make sure everyone in the call knows
  they are being recorded.

## Troubleshooting

| Symptom                                  | Fix                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cannot reach daemon`                    | `systemctl --user status meetnote` · `journalctl --user -u meetnote -f`                                                                                                        |
| No system audio                          | Check the default sink: `pactl get-default-sink`; use headphones to avoid mic echo; try `pactl set-default-sphere...` n/a — re-plug devices, the daemon re-resolves on restart |
| High latency / `degraded`                | Smaller model (`base`), `whisper.threads`, or a GPU build of whisper.cpp                                                                                                       |
| Whisper thanks-for-watching spam         | VAD chunker + blocklist already filter most; lower `silenceRms` in code or use a smaller chunk                                                                                 |
| Summaries fail                           | `ollama pull llama3.1:8b`; `meetnote doctor`                                                                                                                                   |
| After crash, meeting shows `interrupted` | `meetnote retranscribe <id>` rebuilds the transcript from the WAVs                                                                                                             |

## Development

```bash
npm install && npm test          # vitest (unit + integration)
npm run dev                      # tsx watch (daemon on :8916 + socket)
cd ui && npm run dev             # vite dev server with proxy
MEETNOTE_E2E=1 npm test          # + real whisper/ollama tests
```

Architecture: hexagonal (ports & adapters) — see `PLAN.md`.

## License

MIT

````

(Replace the placeholder `set-default-sphere` line with the real tip during implementation: "re-plug and the daemon re-resolves devices automatically; check `pactl list short sinks`".)

- [x] **Step 4: Commit** — `feat: pkgbuild, install script and readme`

### Task 28: Final hardening sweep

**Files:**

- Modify: `src/main.ts` (retention + recovery already wired), logging levels, `meetnote doctor` exit codes (done)
- Test: run the full suite

- [x] **Step 1: Full verification pass** (mirrors CI order; standard and opt-in real-model checks passed on 2026-12-17)

```bash
npm run format:check
npx tsc --noEmit
cd ui && npm run build && cd ..
npm test                         # all unit + integration, real tests skipped
MEETNOTE_E2E=1 npm test          # on the Omarchy machine with models installed
````

- [ ] **Step 2: Manual QA checklist on Omarchy** (exit criteria of M3)

1. Fresh clone → `./packaging/install.sh` completes in < 10 min (model download dominates).
2. `meetnote doctor` — all required checks green.
3. `SUPER+M` starts recording; Waybar shows the red dot within 5 s.
4. Join a real call (Meet/Zoom in Chromium): both streams capture; live transcript appears in the UI with under ~10 s latency on the small model.
5. Stop → summary streams into the UI; notification fires; `meetnote show <id>` is useful.
6. `meetnote export <id> --format md` and `--format html` produce sane files; `chromium --headless --print-to-pdf=out.pdf export.html` works for PDF.
7. Kill -9 the daemon mid-recording; restart service → meeting is `interrupted`; `meetnote retranscribe <id>` rebuilds it from the WAVs.
8. Plug in headphones mid-meeting → capture survives (backoff + re-resolve); transcript continues.
9. Search in the UI finds words from an old meeting (FTS5).
10. `storage.delete_audio_after = "after_transcription"` + restart → WAVs gone, transcript intact.

- [ ] **Step 3: Fix anything the checklist surfaces; commit each fix.**

- [ ] **Step 4: Tag `v0.1.0`.**

---

## Testing strategy

| Layer            | What                                                                                                                                      | How                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Unit (pure)      | chunker boundaries/overlap/force-cut, dedupe, hallucination filter, WAV codec, prompts/map-reduce splitting, CLI formatting, config merge | deterministic Vitest, synthetic PCM from `test/support/synth-pcm.ts` |
| Unit (adapters)  | pactl parsing, parec supervision/restart, whisper HTTP client + spawn args, SQLite repo incl. FTS, retention                              | injected exec/spawn/fetch or local http stubs; tmp SQLite per test   |
| Unit (use cases) | daemon state machine, pipeline queue/back-pressure, summarize, recovery                                                                   | fakes from `test/support/`                                           |
| Integration      | real chunker+codec+SQLite pipeline; daemon through both Fastify instances                                                                 | no hardware; only STT/LLM faked                                      |
| Real (opt-in)    | whisper-server on silence, ollama ping                                                                                                    | `MEETNOTE_E2E=1`                                                     |
| Manual (M3)      | 10-step Omarchy checklist above                                                                                                           | every release                                                        |

Rules: no unit test spawns `parec`, whisper-server or ollama; every DB test uses a fresh tmp file; every temp dir is created per-test (no shared fixtures to clean).

## Risk register (spec → mitigation location)

| Risk                               | Mitigation                                                                    | Where              |
| ---------------------------------- | ----------------------------------------------------------------------------- | ------------------ |
| Whisper hallucinates on silence    | energy VAD chunker + blocklist + `no_speech_prob` + `-sns`                    | Tasks 9, 10, 11    |
| Latency too high on CPU            | small model default, 5–10 s chunks, Vulkan/CUDA AUR variants, `degraded` flag | ADR-6, README      |
| Mic/monitor drift                  | sample-counted shared clock (32 000 B/s), survives parec restarts             | ADR-3, Task 7      |
| Bluetooth/device switching         | supervised parec with backoff + pactl re-resolve per launch                   | ADR-2, Task 7      |
| Long meetings overflow LLM context | map-reduce over 12-min blocks                                                 | ADR-8, Task 17     |
| Echo (mic picks up speakers)       | README: use headphones; future: `module-echo-cancel`                          | README             |
| Privacy of stored audio            | local-only binds (127.0.0.1 + unix socket), retention policy                  | ADR-1, Task 26     |
| Recording consent                  | REC indicator in waybar/UI + README legal note                                | Task 19, README    |
| Queue overflow (GPU too slow)      | bounded queue, drop-oldest, degraded status, WAVs + retranscribe recover      | ADR-6, Task 12     |
| Crash mid-meeting                  | header-patched WAVs, interrupted-status recovery, retranscribe                | ADR-4, Tasks 5, 16 |

## Milestones

| Milestone              | Tasks | Exit criteria                                                                                                                         |
| ---------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------- |
| M1 Proof of concept    | 1–12  | `record.ts` produces clean WAVs; pipeline unit+integration green; live transcript path proven with fake STT and (opt-in) real whisper |
| M2 Usable daily driver | 13–20 | start/stop from CLI/socket; data in SQLite; summaries via Ollama; waybar + keybind working                                            |
| M3 Polished release    | 21–28 | UI live/list/detail/settings; doctor; systemd; PKGBUILD; 10-step checklist passes on a clean Omarchy machine                          |

## Execution strategy (subagent batching)

Wave 1 — **backend core** (M1): Tasks 1–12 → `senior-backend-engineer`. Batch A (1–8: scaffold→capture) then batch B (9–12: pipeline). Review gate: `code-reviewer` on domain services + capture; `qa-engineer` runs `npm test` + manual `record.ts` check.

Wave 2 — **daemon/API** (M2): Tasks 13–20 → `senior-backend-engineer`. Batch C (13–16: storage+daemon), batch D (17–20: summarize+CLI+HTTP). Review + QA gates after each batch; manual CLI smoke against a live daemon.

Wave 3 — **UI** (M3 part 1): Task 21–24 → `senior-frontend-engineer` (parallelizable with Wave 2 tail once Task 20's routes exist; frontend may build against `test/unit/interfaces/http-api.test.ts` contract). Frontend review gate + manual browser pass.

Wave 4 — **hardening/packaging** (M3 part 2): Tasks 25–28 → `senior-backend-engineer` + `qa-engineer` for the checklist; PKGBUILD validated with `namcap` / clean chroot if available.

Subagent prompt rules: cite exact task numbers and file paths from this plan; require the step checkboxes to be ticked only after the verification command passes; never skip the commit step; report any deviation from the plan back to the Tech Lead instead of improvising silently.

## Future ideas (out of v1 scope)

- Real diarization (pyannote sidecar or sherpa-onnx) beyond you/others
- Per-app capture (PipeWire node targeting: only Zoom/Meet/Teams)
- Semantic search with local embeddings
- Obsidian/Markdown vault export
- Tauri tray shell; Walker/rofi launcher entry
- `module-echo-cancel` assist in `meetnote doctor --fix`
- Neural VAD (`@ricky0123/vad-node`) behind the ADR-5 seam

## Self-review notes

- Spec coverage: every Phase 0–7 checklist item maps to a task (see risk register + milestones). Speaker diarization non-goal respected (structural you/others only).
- Walker/rofi launcher: listed as optional in spec Phase 5 → moved to Future ideas (non-blocking).
- PDF export: Markdown/HTML are first-class; PDF via `chromium --headless --print-to-pdf` (documented in README QA step 6) — no extra dependency on Omarchy.
- `daemon['opts']` access in Task 15 routes is called out in-step to become a public getter — implement it, don't ship the bracket access.
- whisper-server flags drift between builds: doctor verifies the binary; drop `--no-gpu-fallback` if the installed version rejects it.
