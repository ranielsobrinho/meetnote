import { useEffect, useState } from "react";
import { LiveView } from "./views/LiveView.js";
import { MeetingsView } from "./views/MeetingsView.js";
import { SettingsView } from "./views/SettingsView.js";
import { useDaemonStatus } from "./lib/useWebSocket.js";

type Tab = "live" | "meetings" | "settings";

export function App() {
  const [tab, setTab] = useState<Tab>("live");
  const { status } = useDaemonStatus();

  useEffect(() => {
    if (status?.state === "recording") setTab("live");
  }, [status?.state]);

  return (
    <>
      <nav>
        <span className="brand">Meetnote</span>
        <button
          className={tab === "live" ? "active" : ""}
          onClick={() => setTab("live")}
        >
          Live
        </button>
        <button
          className={tab === "meetings" ? "active" : ""}
          onClick={() => setTab("meetings")}
        >
          Meetings
        </button>
        <button
          className={tab === "settings" ? "active" : ""}
          onClick={() => setTab("settings")}
        >
          Settings
        </button>
        {status?.state === "recording" && (
          <span className="rec-dot">● REC</span>
        )}
      </nav>
      <main>
        {tab === "live" && <LiveView />}
        {tab === "meetings" && <MeetingsView />}
        {tab === "settings" && <SettingsView />}
      </main>
    </>
  );
}
