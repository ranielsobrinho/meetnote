// Composition root — build deps, start daemon + both servers
export function main(): void {
  console.log("meetnote daemon starting...");
}

export interface DaemonParts {
  daemon: unknown;
  config: unknown;
  shutdown: (signal: string) => Promise<void>;
}

export async function startDaemonProcess(
  _configOverride?: unknown,
): Promise<DaemonParts> {
  throw new Error("daemon arrives in Task 20");
}
