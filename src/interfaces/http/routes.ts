import type { FastifyInstance } from "fastify";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import { SummarizeMeetingUseCase } from "../../usecases/summarize/SummarizeMeetingUseCase.js";
import { RetranscribeMeetingUseCase } from "../../usecases/recovery/RetranscribeMeetingUseCase.js";
import { toMeetingJson, toSegmentJson, toSummaryJson } from "../presenters.js";
import { readOmarchyTheme } from "./theme.js";
import { buildMarkdownExport, buildHtmlExport } from "./export.js";
import { DeleteMeetingUseCase } from "../../usecases/meeting/DeleteMeetingUseCase.js";
import type { MeetingAudioStorePort } from "../../domain/ports/MeetingAudioStorePort.js";

const ERROR_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNAVAILABLE: 503,
};

export interface HttpRouteDeps {
  daemon: MeetnoteDaemon;
  repository: MeetingRepositoryPort;
  audioStore: MeetingAudioStorePort;
  summarizerOpts: { model: string };
  config: {
    dataDir: string;
    language: string;
    modelPath: string;
    llmModel: string;
    httpPort: number;
  };
}

export function registerHttpRoutes(
  app: FastifyInstance,
  deps: HttpRouteDeps,
): void {
  const { daemon, repository, config } = deps;

  app.setErrorHandler((err, _req, reply) => {
    const error = err as ApplicationError;
    const code = error.code;
    const status = code && ERROR_STATUS[code] ? ERROR_STATUS[code]! : 500;
    if (status >= 500) app.log.error(err);
    reply
      .code(status)
      .send({ error: { message: error.message, code: code ?? "INTERNAL" } });
  });

  app.get("/api/status", async () => {
    const s = await daemon.getStatus();
    return {
      state: s.state,
      meeting: s.meeting ? toMeetingJson(s.meeting) : null,
      recordingStartedAt: s.recordingStartedAt,
      degraded: s.degraded,
      segmentsSoFar: s.segmentsSoFar,
    };
  });

  app.post<{ Body: { title?: string } }>("/api/toggle", async (req) => {
    const result = await daemon.toggle(req.body?.title);
    return { action: result.action, ...toMeetingJson(result.meeting) };
  });

  app.get("/api/settings", async () => {
    return {
      config: {
        dataDir: config.dataDir,
        language: config.language,
        modelPath: config.modelPath,
        llmModel: config.llmModel,
        httpPort: config.httpPort,
      },
    };
  });

  app.get("/api/theme", async () => readOmarchyTheme(app.log as never));

  app.get<{ Querystring: { limit?: string } }>("/api/meetings", async (req) => {
    const meetings = await repository.listMeetings(
      Number(req.query.limit ?? 100),
    );
    return { meetings: meetings.map(toMeetingJson) };
  });

  app.delete<{ Params: { id: string } }>("/api/meetings/:id", async (req) => {
    const useCase = new DeleteMeetingUseCase({
      repository,
      audioStore: deps.audioStore,
    });
    await useCase.execute(req.params.id);
    return { ok: true };
  });

  app.get<{ Querystring: { q: string; limit?: string } }>(
    "/api/meetings/search",
    async (req) => {
      return {
        hits: await repository.searchTranscript(
          req.query.q,
          Number(req.query.limit ?? 50),
        ),
      };
    },
  );

  app.get<{ Params: { id: string } }>("/api/meetings/:id", async (req) => {
    const meeting = await repository.getMeeting(req.params.id);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${req.params.id} not found`,
        "NOT_FOUND",
      );
    const [segments, summaries] = await Promise.all([
      repository.listSegments(req.params.id),
      repository.listSummaries(req.params.id),
    ]);
    return {
      meeting: toMeetingJson(meeting),
      segments: segments.map(toSegmentJson),
      summaries: summaries.map(toSummaryJson),
    };
  });

  app.post<{ Params: { id: string }; Body: { model?: string } }>(
    "/api/meetings/:id/summarize",
    async (req, reply) => {
      if (!daemon.summarizer) {
        throw new ApplicationError("summarizer not configured", "UNAVAILABLE");
      }
      const useCase = new SummarizeMeetingUseCase({
        repository,
        summarizer: daemon.summarizer,
        model: req.body?.model ?? deps.summarizerOpts.model,
        events: daemon.events,
        logger: app.log as never,
      });
      // Stream tokens to WS clients; reply with the finished summary
      const summary = await useCase.summarize({
        meetingId: req.params.id,
        model: req.body?.model,
      });
      reply.send({ summary: toSummaryJson(summary) });
    },
  );

  app.post<{ Params: { id: string }; Body: { force?: boolean } }>(
    "/api/meetings/:id/retranscribe",
    async (req) => {
      const useCase = new RetranscribeMeetingUseCase({
        repository,
        transcriber: daemon.transcriber,
        events: daemon.events,
        logger: app.log as never,
      });
      await useCase.execute({
        meetingId: req.params.id,
        force: req.body?.force,
      });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>(
    "/api/meetings/:id/export",
    async (req, reply) => {
      const meeting = await repository.getMeeting(req.params.id);
      if (!meeting)
        throw new ApplicationError(
          `meeting ${req.params.id} not found`,
          "NOT_FOUND",
        );
      const [segments, summaries] = await Promise.all([
        repository.listSegments(req.params.id),
        repository.listSummaries(req.params.id),
      ]);
      const format = req.query.format ?? "md";
      if (format === "md") {
        reply.type("text/markdown; charset=utf-8");
        return buildMarkdownExport(meeting, segments, summaries);
      }
      if (format === "html") {
        reply.type("text/html; charset=utf-8");
        return buildHtmlExport(meeting, segments, summaries);
      }
      throw new ApplicationError(
        `unsupported export format: ${format}`,
        "VALIDATION_ERROR",
      );
    },
  );

  // live transcript for the UI when it connects mid-recording
  app.get<{ Params: { id: string } }>(
    "/api/meetings/:id/segments",
    async (req) => ({
      segments: (await repository.listSegments(req.params.id)).map(
        toSegmentJson,
      ),
    }),
  );
}
