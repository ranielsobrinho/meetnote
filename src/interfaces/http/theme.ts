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
