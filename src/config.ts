import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { ApplicationError } from "./domain/errors/ApplicationError.js";

export interface MeetnoteConfig {
  general: { dataDir: string; language: string };
  audio: { micDevice: string; monitorDevice: string; sampleRate: number };
  whisper: { binary: string; modelPath: string; port: number; threads: number };
  llm: { host: string; model: string; autoSummarize: boolean };
  practice: { ttsUrl: string };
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
    practice: { ttsUrl: "http://127.0.0.1:5000" },
    server: {
      socketPath: "~/.local/share/meetnote/meetnote.sock",
      httpPort: 8916,
      httpHost: "127.0.0.1",
    },
    storage: { deleteAudioAfter: "never" },
  };
}

export function expandHome(p: string): string {
  if (p.startsWith("~/")) {
    return join(homedir(), p.slice(2));
  }
  if (p === "~") {
    return homedir();
  }
  return p;
}

export function defaultConfigPath(): string {
  return join(expandHome("~/.config/meetnote"), "config.toml");
}

function toCamelCase(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

function deepMerge<T>(base: T, patch: Record<string, unknown>): T {
  const out = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const camelKey = toCamelCase(key);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[camelKey] = deepMerge(
        (base as Record<string, unknown>)[camelKey] as object,
        value as Record<string, unknown>,
      );
    } else if (value !== undefined) {
      out[camelKey] = value;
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
