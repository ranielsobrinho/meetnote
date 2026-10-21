import { useEffect, useRef, useState } from "react";
import type { SegmentJson, StatusJson, SummaryJson } from "./api.js";

export type ServerEvent =
  | { type: "status"; status: StatusJson }
  | { type: "segment"; meetingId: string; segment: SegmentJson }
  | { type: "summary_delta"; meetingId: string; delta: string }
  | {
      type: "summary_done";
      meetingId: string;
      summaryId: string;
      content: string;
    }
  | { type: "degraded"; meetingId: string };

/** Reconnecting WebSocket to /ws; re-plays nothing but re-syncs status on open. */
export function useServerEvents(onEvent: (e: ServerEvent) => void): {
  connected: boolean;
} {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closed) retry = setTimeout(connect, 1_500);
      };
      ws.onmessage = (msg) => {
        try {
          handlerRef.current(JSON.parse(msg.data as string) as ServerEvent);
        } catch {
          /* ignore malformed frames */
        }
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, []);

  return { connected };
}

/** Live transcript state fed by WS + initial REST load. */
export function useLiveSegments(meetingId: string | null): SegmentJson[] {
  const [segments, setSegments] = useState<SegmentJson[]>([]);

  useEffect(() => {
    if (!meetingId) {
      setSegments([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/meetings/${meetingId}/segments`)
      .then((r) => r.json() as Promise<{ segments: SegmentJson[] }>)
      .then(({ segments }) => {
        if (!cancelled) setSegments(segments);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [meetingId]);

  useServerEvents((e) => {
    if (e.type === "segment" && e.meetingId === meetingId) {
      setSegments((prev) => [...prev, e.segment]);
    }
  });

  return segments;
}

export function useDaemonStatus(): { status: StatusJson | null } {
  const [status, setStatus] = useState<StatusJson | null>(null);
  useEffect(() => {
    fetch("/api/status")
      .then((r) => r.json() as Promise<StatusJson>)
      .then(setStatus)
      .catch(() => {});
  }, []);
  useServerEvents((e) => {
    if (e.type === "status") setStatus(e.status);
  });
  return { status };
}
