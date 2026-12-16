import { useEffect, useState } from "react";
import { api, MeetingJson, SearchHit } from "../lib/api.js";
import { MeetingDetail } from "./MeetingDetail.js";
import { shortDate } from "../lib/format.js";

export function MeetingsView() {
  const [meetings, setMeetings] = useState<MeetingJson[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () =>
    api
      .meetings()
      .then(setMeetings)
      .catch((err: unknown) =>
        setError(
          err instanceof Error ? err.message : "Unable to load meetings",
        ),
      );

  const deleteMeeting = async (meeting: MeetingJson) => {
    const confirmed = window.confirm(
      `Permanently delete “${meeting.title}”, including its transcript, summaries, and saved audio? This cannot be undone.`,
    );
    if (!confirmed) return;

    setError(null);
    setDeletingId(meeting.id);
    try {
      await api.deleteMeeting(meeting.id);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete meeting");
    } finally {
      setDeletingId(null);
    }
  };
  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (!query.trim()) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      api
        .search(query)
        .then(setHits)
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  if (openId) {
    return (
      <div>
        <button
          className="ghost"
          onClick={() => {
            setOpenId(null);
            void reload();
          }}
        >
          ← All meetings
        </button>
        <MeetingDetail meetingId={openId} />
      </div>
    );
  }

  return (
    <div>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      <input
        placeholder="Search transcripts…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        style={{ width: "100%", marginBottom: "0.75rem" }}
      />
      {hits !== null ? (
        <div className="card">
          {hits.length === 0 && <p>No matches.</p>}
          {hits.map((h) => (
            <p
              key={h.segmentId}
              className={`segment ${h.speaker}`}
              onClick={() => setOpenId(h.meetingId)}
              style={{ cursor: "pointer" }}
            >
              <span className="who">{h.meetingTitle}</span> {h.text}
            </p>
          ))}
        </div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Title</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {meetings.map((m) => (
              <tr key={m.id} onClick={() => setOpenId(m.id)}>
                <td>{shortDate(m.startedAt)}</td>
                <td>{m.title}</td>
                <td>
                  <span className={`badge ${m.status}`}>{m.status}</span>
                </td>
                <td>
                  <button
                    className="ghost"
                    type="button"
                    disabled={deletingId === m.id}
                    aria-label={`Delete ${m.title}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      void deleteMeeting(m);
                    }}
                  >
                    {deletingId === m.id ? "Deleting…" : "Delete"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
