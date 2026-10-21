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
