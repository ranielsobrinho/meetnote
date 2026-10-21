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
