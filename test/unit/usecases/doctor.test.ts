import { describe, expect, it } from "vitest";
import { runDoctorWith } from "../../../src/usecases/doctor/doctor.js";
import { defaultConfig } from "../../../src/config.js";

describe("doctor", () => {
  it("reports each check with ok/required and never throws", async () => {
    const checks = await runDoctorWith(defaultConfig(), {
      execFile: async (cmd: string, args?: string[]) => {
        const full = [cmd, ...(args ?? [])].join(" ");
        if (full === "pactl info") return "Server String: unix\n";
        if (full === "parec --version") return "parec 17.0\n";
        if (full === "pactl list short sources") return "0\tsource.one\n";
        if (full === "pactl list short sinks") return "0\tsink.one\n";
        if (full === "whisper-server --help") return "whisper-server help\n";
        throw new Error(`missing: ${full}`);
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
