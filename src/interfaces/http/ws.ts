import type { FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import {
  MeetnoteDaemon,
  DaemonEvent,
} from "../../usecases/daemon/MeetnoteDaemon.js";
import { toSegmentJson, toMeetingJson } from "../presenters.js";
import type { DaemonStatus } from "../../usecases/meeting/GetStatusUseCase.js";

/** Fan daemon events out to every connected UI socket. */
export async function registerWebSocket(
  app: FastifyInstance,
  daemon: MeetnoteDaemon,
): Promise<void> {
  await app.register(websocket);
  const clients = new Set<WebSocket>();

  app.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    void daemon.getStatus().then((status) => {
      socket.send(
        JSON.stringify({ type: "status", status: statusEvent(status) }),
      );
    });
    socket.on("close", () => clients.delete(socket));
  });

  const broadcast = (event: DaemonEvent) => {
    const payload = JSON.stringify(event);
    for (const c of clients) {
      if (c.readyState === c.OPEN) c.send(payload);
    }
  };

  daemon.events.on("segment", (segment) =>
    broadcast({
      type: "segment",
      meetingId: segment.meetingId,
      segment: toSegmentJson(segment),
    }),
  );
  daemon.events.on("status", () => {
    void daemon
      .getStatus()
      .then((s) => broadcast({ type: "status", status: statusEvent(s) }));
  });
  daemon.events.on("summary_delta", (e) =>
    broadcast({ type: "summary_delta", ...e }),
  );
  daemon.events.on("summary_done", (e) =>
    broadcast({ type: "summary_done", ...e }),
  );
  daemon.events.on("degraded", (e) => broadcast({ type: "degraded", ...e }));
}

function statusEvent(s: DaemonStatus) {
  return {
    state: s.state,
    meeting: s.meeting ? toMeetingJson(s.meeting) : null,
    recordingStartedAt: s.recordingStartedAt,
    degraded: s.degraded,
    segmentsSoFar: s.segmentsSoFar,
  };
}
