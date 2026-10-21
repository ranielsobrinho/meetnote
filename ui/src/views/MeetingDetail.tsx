import { useEffect, useRef, useState } from "react";
import { api, MeetingJson, SegmentJson, SummaryJson } from "../lib/api.js";
import { useServerEvents } from "../lib/useWebSocket.js";
import { clock, shortDate } from "../lib/format.js";

export function MeetingDetail({ meetingId }: { meetingId: string }) {
  const [meeting, setMeeting] = useState<MeetingJson | null>(null);
  const [segments, setSegments] = useState<SegmentJson[]>([]);
  const [summaries, setSummaries] = useState<SummaryJson[]>([]);
  const [streamed, setStreamed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const reload = () =>
    api.meeting(meetingId).then((d) => {
      setMeeting(d.meeting);
      setSegments(d.segments);
      setSummaries(d.summaries);
    });

  useEffect(() => {
    reload().catch((e) => setError(String(e)));
  }, [meetingId]);

  useServerEvents((e) => {
    if (e.type === "summary_delta" && e.meetingId === meetingId) {
      setStreamed((prev) => prev + e.delta);
      summaryRef.current?.scrollIntoView({ block: "end" });
    }
    if (e.type === "summary_done" && e.meetingId === meetingId) {
      setStreamed("");
      void reload();
    }
  });

  const regenerate = async () => {
    setBusy(true);
    setError(null);
    setStreamed("");
    try {
      await api.summarize(meetingId);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const retranscribe = async () => {
    if (
      !confirm(
        "Re-run transcription from the saved audio? New segments are appended.",
      )
    )
      return;
    setBusy(true);
    try {
      await api.retranscribe(meetingId);
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!meeting) return <p>{error ?? "Loading…"}</p>;
  const latest = summaries[summaries.length - 1];

  return (
    <div>
      <h2>
        {meeting.title}{" "}
        <span className={`badge ${meeting.status}`}>{meeting.status}</span>
      </h2>
      <p style={{ color: "var(--fg-muted)" }}>
        {shortDate(meeting.startedAt)}{" "}
        {meeting.endedAt && `→ ${shortDate(meeting.endedAt)}`}
      </p>

      <div className="card">
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <strong style={{ flex: 1 }}>Summary</strong>
          <a
            className="ghost"
            style={{
              textDecoration: "none",
              padding: "0.4rem 0.8rem",
              border: "1px solid var(--fg-muted)",
              borderRadius: 6,
            }}
            href={api.exportUrl(meetingId, "md")}
            download
          >
            ↓ Markdown
          </a>
          <a
            className="ghost"
            style={{
              textDecoration: "none",
              padding: "0.4rem 0.8rem",
              border: "1px solid var(--fg-muted)",
              borderRadius: 6,
            }}
            href={api.exportUrl(meetingId, "html")}
            download
          >
            ↓ HTML
          </a>
          <button className="primary" disabled={busy} onClick={regenerate}>
            {busy ? "Working…" : "Regenerate"}
          </button>
          <button className="ghost" disabled={busy} onClick={retranscribe}>
            Re-transcribe
          </button>
        </div>
        {error && <p style={{ color: "var(--red)" }}>{error}</p>}
        {streamed ? (
          <div
            className="summary"
            ref={summaryRef}
            style={{ marginTop: "0.75rem", color: "var(--accent)" }}
          >
            {streamed}
          </div>
        ) : latest ? (
          <>
            <p style={{ color: "var(--fg-muted)", fontSize: "0.8em" }}>
              {latest.model} · {latest.promptVersion} ·{" "}
              {shortDate(latest.createdAt)}
              {summaries.length > 1 && ` · ${summaries.length} versions`}
            </p>
            <div className="summary">{latest.content}</div>
          </>
        ) : (
          <p style={{ color: "var(--fg-muted)" }}>
            No summary yet — hit Regenerate to create one.
          </p>
        )}
      </div>

      <div className="card">
        <strong>Transcript</strong>
        <div style={{ marginTop: "0.5rem" }}>
          {segments.map((s) => (
            <p key={s.id} className={`segment ${s.speaker}`}>
              <span className="when">{clock(s.startMs)}</span>
              <span className="who">
                {s.speaker === "you" ? "You" : "Others"}
              </span>
              {s.text}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}
