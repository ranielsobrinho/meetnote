import type { FastifyInstance } from "fastify";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { MeetnoteDaemon } from "../../usecases/daemon/MeetnoteDaemon.js";
import { SummarizeMeetingUseCase } from "../../usecases/summarize/SummarizeMeetingUseCase.js";
import { RetranscribeMeetingUseCase } from "../../usecases/recovery/RetranscribeMeetingUseCase.js";
import { toMeetingJson, toSegmentJson, toSummaryJson } from "../presenters.js";
import { buildMarkdownExport, buildHtmlExport } from "../http/export.js";
import { parseLimit } from "../parseLimit.js";

const ERROR_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNAVAILABLE: 503,
};

export function registerSocketRoutes(
  app: FastifyInstance,
  daemon: MeetnoteDaemon,
): void {
  app.setErrorHandler((err: unknown, _req, reply) => {
    const appErr = err as ApplicationError;
    const code = appErr?.code;
    const message = appErr?.message ?? "Internal error";
    const status = code && ERROR_STATUS[code] ? ERROR_STATUS[code]! : 500;
    reply.code(status).send({ error: { message, code: code ?? "INTERNAL" } });
  });

  const startBody = {
    type: "object",
    additionalProperties: false,
    properties: { title: { type: "string", maxLength: 200 } },
    required: [],
  };

  app.post<{ Body: { title?: string } }>(
    "/start",
    { schema: { body: startBody } },
    async (req) => {
      const meeting = await daemon.start(req.body?.title);
      return { action: "started", ...toMeetingJson(meeting) };
    },
  );

  app.post("/stop", async () => {
    const meeting = await daemon.stop();
    return { action: "stopped", ...toMeetingJson(meeting) };
  });

  // toggle accepts optional body (title), but also works with no body
  app.post<{ Body: { title?: string } }>(
    "/toggle",
    { schema: { body: { ...startBody, nullable: true } } },
    async (req) => {
      const result = await daemon.toggle(req.body?.title);
      return { action: result.action, ...toMeetingJson(result.meeting) };
    },
  );

  app.get("/status", async () => {
    const status = await daemon.getStatus();
    return {
      state: status.state,
      meeting: status.meeting ? toMeetingJson(status.meeting) : null,
      recordingStartedAt: status.recordingStartedAt,
      degraded: status.degraded,
      segmentsSoFar: status.segmentsSoFar,
    };
  });

  app.get<{ Querystring: { limit?: string } }>("/meetings", async (req) => {
    const limit = parseLimit(req.query.limit, 50);
    const meetings = await daemon.repository.listMeetings(limit);
    return { meetings: meetings.map(toMeetingJson) };
  });

  app.get<{ Params: { id: string } }>("/meetings/:id", async (req) => {
    const repo = daemon.repository;
    const meeting = await repo.getMeeting(req.params.id);
    if (!meeting)
      throw new ApplicationError(
        `meeting ${req.params.id} not found`,
        "NOT_FOUND",
      );
    const [segments, summaries] = await Promise.all([
      repo.listSegments(req.params.id),
      repo.listSummaries(req.params.id),
    ]);
    return {
      meeting: toMeetingJson(meeting),
      segments: segments.map(toSegmentJson),
      summaries: summaries.map(toSummaryJson),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { q: string } }>(
    "/search",
    async (req) => {
      const hits = await daemon.repository.searchTranscript(req.query.q);
      return { hits };
    },
  );

  // Summarize meeting (F5)
  app.post<{
    Params: { id: string };
    Body: { model?: string; force?: boolean };
  }>("/meetings/:id/summarize", async (req, reply) => {
    if (!daemon.summarizer) {
      throw new ApplicationError("summarizer not configured", "UNAVAILABLE");
    }
    const useCase = new SummarizeMeetingUseCase({
      repository: daemon.repository,
      summarizer: daemon.summarizer,
      model: req.body?.model ?? "llama3.1:8b",
      events: daemon.events,
    });
    const summary = await useCase.summarize({
      meetingId: req.params.id,
      model: req.body?.model,
    });
    reply.send({ summary: toSummaryJson(summary) });
  });

  // Retranscribe meeting (F5)
  app.post<{ Params: { id: string }; Body: { force?: boolean } }>(
    "/meetings/:id/retranscribe",
    async (req) => {
      const useCase = new RetranscribeMeetingUseCase({
        repository: daemon.repository,
        transcriber: daemon.transcriber,
        events: daemon.events,
      });
      await useCase.execute({
        meetingId: req.params.id,
        force: req.body?.force,
      });
      return { ok: true };
    },
  );

  // Export meeting (F5)
  app.get<{ Params: { id: string }; Querystring: { format?: string } }>(
    "/meetings/:id/export",
    async (req, reply) => {
      const meeting = await daemon.repository.getMeeting(req.params.id);
      if (!meeting)
        throw new ApplicationError(
          `meeting ${req.params.id} not found`,
          "NOT_FOUND",
        );
      const [segments, summaries] = await Promise.all([
        daemon.repository.listSegments(req.params.id),
        daemon.repository.listSummaries(req.params.id),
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
}
