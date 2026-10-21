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
