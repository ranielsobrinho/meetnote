import Fastify, { type FastifyInstance } from "fastify";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { registerSocketRoutes } from "./routes.js";

/** Build the CLI/Waybar API (call app.listen({ path: socketPath }) yourself). */
export function buildSocketServer(
  daemon: MeetnoteDaemon,
  logger = true,
): FastifyInstance {
  const app = Fastify({ logger });
  registerSocketRoutes(app, daemon);
  return app;
}

/** Listen on the Unix socket; removes a stale socket file first. */
export async function listenOnSocket(
  app: FastifyInstance,
  socketPath: string,
): Promise<void> {
  const { rmSync } = await import("node:fs");
  try {
    rmSync(socketPath, { force: true });
  } catch {
    /* ignore */
  }
  await app.listen({ path: socketPath });
}
