/** Maps the daemon's Omarchy palette (ADR-10) onto CSS custom properties. */
export interface ThemePayload {
  source: string;
  palette: Record<string, string>;
}

export async function applyTheme(): Promise<void> {
  try {
    const res = await fetch("/api/theme");
    const { palette } = (await res.json()) as ThemePayload;
    const root = document.documentElement.style;
    root.setProperty("--bg", palette.background ?? "#1a1b26");
    root.setProperty("--bg-alt", palette.lighter_background ?? "#24283b");
    root.setProperty("--fg", palette.foreground ?? "#a9b1d6");
    root.setProperty("--fg-muted", palette.muted ?? "#565f89");
    root.setProperty("--accent", palette.accent ?? palette.blue ?? "#7aa2f7");
    root.setProperty("--red", palette.red ?? "#f7768e");
    root.setProperty("--green", palette.green ?? "#9ece6a");
    root.setProperty("--yellow", palette.yellow ?? "#e0af68");
    if (palette.mode === "light")
      document.documentElement.dataset.mode = "light";
  } catch {
    /* keep CSS defaults */
  }
}
