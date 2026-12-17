import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { registerHttpRoutes } from "./routes.js";
import { registerWebSocket } from "./ws.js";
import type { MeetingAudioStorePort } from "../../domain/ports/MeetingAudioStorePort.js";
import type { EnglishPracticeService } from "../../usecases/practice/EnglishPracticeService.js";

export interface HttpServerOptions {
  model: string;
  audioStore: MeetingAudioStorePort;
  logger?: boolean;
  serveStatic?: boolean;
  practice?: EnglishPracticeService;
  config: {
    dataDir: string;
    language: string;
    modelPath: string;
    llmModel: string;
    httpPort: number;
  };
}

/** TCP server bound to 127.0.0.1 for the UI (ADR-1). */
export async function buildHttpServer(
  daemon: MeetnoteDaemon,
  repository: MeetingRepositoryPort,
  opts: HttpServerOptions,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 1024 * 1024 });
  app.addContentTypeParser(
    "audio/wav",
    { parseAs: "buffer", bodyLimit: 16 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );
  registerHttpRoutes(app, {
    daemon,
    repository,
    audioStore: opts.audioStore,
    summarizerOpts: { model: opts.model },
    practice: opts.practice,
    config: opts.config,
  });
  await registerWebSocket(app, daemon);

  if (opts.serveStatic ?? true) {
    const uiDist = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../ui/dist",
    );
    if (existsSync(uiDist)) {
      const { default: fastifyStatic } = await import("@fastify/static");
      await app.register(fastifyStatic, { root: uiDist, prefix: "/" });
      app.setNotFoundHandler((req, reply) => {
        if (req.url.startsWith("/api") || req.url === "/ws") {
          reply
            .code(404)
            .send({ error: { message: "not found", code: "NOT_FOUND" } });
          return;
        }
        reply.sendFile("index.html"); // SPA fallback
      });
    }
  }
  return app;
}
