import { useEffect, useState } from "react";
import { api, MeetingJson, SearchHit } from "../lib/api.js";
import { MeetingDetail } from "./MeetingDetail.js";
import { shortDate } from "../lib/format.js";

export function MeetingsView() {
  const [meetings, setMeetings] = useState<MeetingJson[]>([]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const reload = () =>
    api
      .meetings()
      .then(setMeetings)
      .catch(() => {});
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
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
