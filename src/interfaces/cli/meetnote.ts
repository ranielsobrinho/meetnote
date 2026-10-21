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
      const force = Boolean(flags.force);
      resolveExportTarget(out, force);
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

function resolveExportTarget(out: string, force: boolean): void {
  const { existsSync } = require("node:fs");
  if (existsSync(out) && !force) {
    console.error(
      `error: output file "${out}" already exists (use --force to overwrite)`,
    );
    process.exit(1);
  }
}

main().catch((err: Error) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
