import Fastify, { type FastifyInstance } from "fastify";
import { rmSync } from "node:fs";
import { connect } from "node:net";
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
  await removeStaleSocket(socketPath);
  await app.listen({ path: socketPath });
}

/** Remove a dead socket path, but never unlink a live daemon's socket. */
async function removeStaleSocket(socketPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = connect(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      reject(
        new Error(`Meetnote daemon is already listening on ${socketPath}`),
      );
    });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") {
        try {
          rmSync(socketPath, { force: true });
          resolve();
        } catch (removeError) {
          reject(removeError);
        }
        return;
      }
      reject(error);
    });
  });
}
