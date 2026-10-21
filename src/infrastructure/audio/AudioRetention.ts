import { rm } from "node:fs/promises";
import { join } from "node:path";
import { MeetingRepositoryPort } from "../../domain/ports/MeetingRepositoryPort.js";
import type pino from "pino";

/**
 * Privacy control (spec risk table): `storage.deleteAudioAfter` =
 *   'never'                 — keep WAVs forever (default)
 *   'after_transcription'   — delete WAVs of completed meetings
 *   'days:N'                — delete WAVs of meetings ended > N days ago
 * Runs at daemon boot (and after each stop if configured).
 */
export async function applyAudioRetention(
  repository: MeetingRepositoryPort,
  policy: string,
  _now: number,
  logger?: pino.Logger,
): Promise<string[]> {
  const meetings = await repository.listMeetings(500);
  const removed: string[] = [];
  for (const m of meetings) {
    if (m.status !== "completed" || !m.endedAt) continue;
    let shouldDelete = false;
    if (policy === "after_transcription") {
      shouldDelete = true;
    } else if (policy.startsWith("days:")) {
      const days = Number(policy.slice(5));
      if (Number.isFinite(days)) {
        shouldDelete = Date.now() - m.endedAt.getTime() > days * 86_400_000;
      }
    }
    if (shouldDelete) {
      await rm(m.audioDir, { recursive: true, force: true });
      removed.push(m.id);
      logger?.info(
        { meetingId: m.id, policy },
        "audio deleted by retention policy",
      );
    }
  }
  return removed;
}

// join is used by callers; re-export for convenience in daemon wiring
export { join };
