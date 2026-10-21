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
  execFile: (cmd: string, args?: string[]) => Promise<string>;
  fileExists: (path: string) => boolean;
  httpGet: (url: string) => Promise<{ ok: boolean; models?: string[] }>;
}

const defaultDeps: DoctorDeps = {
  execFile: async (cmd, args = []) =>
    promisify(execFile)(cmd, args, { timeout: 5_000 }).then((r) => r.stdout),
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
    const out = await deps.execFile("pactl", ["info"]);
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
    await deps.execFile("parec", ["--version"]);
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
    const sources = (
      await deps.execFile("pactl", ["list", "short", "sources"])
    ).trim();
    const sinks = (
      await deps.execFile("pactl", ["list", "short", "sinks"])
    ).trim();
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
    await deps.execFile(config.whisper.binary, ["--help"]);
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
