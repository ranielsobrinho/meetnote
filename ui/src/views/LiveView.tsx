import { useState } from "react";
import { api } from "../lib/api.js";
import { useDaemonStatus, useLiveSegments } from "../lib/useWebSocket.js";
import { clock } from "../lib/format.js";

export function LiveView() {
  const { status } = useDaemonStatus();
  const segments = useLiveSegments(status?.meeting?.id ?? null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      await api.toggle();
    } finally {
      setBusy(false);
    }
  };

  if (!status || status.state === "idle") {
    return (
      <div className="card">
        <h2>Not recording</h2>
        <p>Start a meeting — mic and system audio are captured locally.</p>
        <input
          placeholder="Meeting title (optional)"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          style={{ marginRight: "0.5rem" }}
        />
        <button className="primary" disabled={busy} onClick={toggle}>
          ● Start recording
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="card">
        <strong
          style={{ color: status.degraded ? "var(--yellow)" : "var(--red)" }}
        >
          ● {status.state === "recording" ? "Recording" : "Processing…"}
        </strong>
        {" — "}
        {status.meeting?.title}
        {status.degraded && (
          <span className="badge interrupted" style={{ marginLeft: "0.5rem" }}>
            transcription behind
          </span>
        )}
        <div style={{ marginTop: "0.5rem" }}>
          <button className="ghost" disabled={busy} onClick={toggle}>
            ■ Stop & save
          </button>
        </div>
      </div>
      <div>
        {segments.length === 0 && (
          <p style={{ color: "var(--fg-muted)" }}>Waiting for speech…</p>
        )}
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
  );
}
