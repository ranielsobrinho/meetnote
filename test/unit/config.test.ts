import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { loadConfig, expandHome, defaultConfig } from "../../src/config.js";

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
    // default paths should be expanded (no leading ~/ and start with real homedir)
    expect(cfg.general.dataDir.startsWith("~")).toBe(false);
    expect(cfg.general.dataDir).toContain(".local/share/meetnote");
    expect(cfg.general.dataDir.startsWith(homedir())).toBe(true);
    expect(cfg.whisper.modelPath.startsWith("~")).toBe(false);
    expect(cfg.whisper.modelPath.startsWith(homedir())).toBe(true);
    expect(cfg.server.socketPath.startsWith("~")).toBe(false);
    expect(cfg.server.socketPath.startsWith(homedir())).toBe(true);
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
    expect(cfg.general.dataDir.startsWith(homedir())).toBe(true);
    expect(cfg.whisper.modelPath.startsWith("~")).toBe(false);
    expect(cfg.whisper.modelPath.startsWith(homedir())).toBe(true);
    expect(cfg.server.socketPath.startsWith("~")).toBe(false);
    expect(cfg.server.socketPath.startsWith(homedir())).toBe(true);
  });

  it("expands ~-prefixed values from config file for all path fields", () => {
    const file = writeToml(`
[general]
data_dir = "~/custom/data"
[whisper]
model_path = "~/custom/model.bin"
[server]
socket_path = "~/custom/socket.sock"
`);
    const cfg = loadConfig({ configPath: file });
    expect(cfg.general.dataDir).toBe(join(homedir(), "custom/data"));
    expect(cfg.whisper.modelPath).toBe(join(homedir(), "custom/model.bin"));
    expect(cfg.server.socketPath).toBe(join(homedir(), "custom/socket.sock"));
  });

  it("passes absolute paths through untouched", () => {
    const file = writeToml(`
[general]
data_dir = "/absolute/data"
[whisper]
model_path = "/absolute/model.bin"
[server]
socket_path = "/absolute/socket.sock"
`);
    const cfg = loadConfig({ configPath: file });
    expect(cfg.general.dataDir).toBe("/absolute/data");
    expect(cfg.whisper.modelPath).toBe("/absolute/model.bin");
    expect(cfg.server.socketPath).toBe("/absolute/socket.sock");
  });

  it("rejects invalid port values", () => {
    const file = writeToml("[server]\nhttp_port = 99999\n");
    expect(() => loadConfig({ configPath: file })).toThrow(/http_port/);
  });
});

describe("expandHome", () => {
  it("expands ~/path to $HOME/path", () => {
    expect(expandHome("~/foo/bar")).toBe(join(homedir(), "foo/bar"));
  });

  it("expands ~ to $HOME", () => {
    expect(expandHome("~")).toBe(homedir());
  });

  it("passes absolute paths through", () => {
    expect(expandHome("/absolute/path")).toBe("/absolute/path");
  });

  it("passes relative paths through", () => {
    expect(expandHome("relative/path")).toBe("relative/path");
  });
});

describe("defaultConfig", () => {
  it("has ~-prefixed paths in defaults before expansion", () => {
    const cfg = defaultConfig();
    expect(cfg.general.dataDir).toBe("~/.local/share/meetnote");
    expect(cfg.whisper.modelPath).toBe(
      "~/.local/share/meetnote/models/ggml-small.en.bin",
    );
    expect(cfg.server.socketPath).toBe("~/.local/share/meetnote/meetnote.sock");
  });
});
