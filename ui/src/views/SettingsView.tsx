import { useEffect, useState } from "react";

interface SettingsResponse {
  config: {
    dataDir: string;
    language: string;
    modelPath: string;
    llmModel: string;
    httpPort: number;
  };
}

export function SettingsView() {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);

  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json() as Promise<SettingsResponse>)
      .then(setSettings)
      .catch(() => setSettings(null));
  }, []);

  return (
    <div className="card">
      <h2>Settings</h2>
      <p style={{ color: "var(--fg-muted)" }}>
        Effective configuration. Edit{" "}
        <code>~/.config/meetnote/config.toml</code> and restart the daemon to
        change it.
      </p>
      {settings ? (
        <table>
          <tbody>
            <tr>
              <td>Data folder</td>
              <td>
                <code>{settings.config.dataDir}</code>
              </td>
            </tr>
            <tr>
              <td>Language</td>
              <td>{settings.config.language}</td>
            </tr>
            <tr>
              <td>Whisper model</td>
              <td>
                <code>{settings.config.modelPath}</code>
              </td>
            </tr>
            <tr>
              <td>LLM model</td>
              <td>{settings.config.llmModel}</td>
            </tr>
            <tr>
              <td>UI port</td>
              <td>{settings.config.httpPort} (localhost only)</td>
            </tr>
          </tbody>
        </table>
      ) : (
        <p>Settings endpoint unavailable.</p>
      )}
    </div>
  );
}
