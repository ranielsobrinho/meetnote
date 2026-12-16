import { join } from "node:path";
import { mkdirSync } from "node:fs";
import pino from "pino";
import { loadConfig, type MeetnoteConfig } from "./config.js";
import { openDatabase } from "./infrastructure/db/database.js";
import { SqliteMeetingRepository } from "./infrastructure/db/SqliteMeetingRepository.js";
import { ParecCapture } from "./infrastructure/audio/ParecCapture.js";
import { WhisperServerProcess } from "./infrastructure/stt/WhisperServerProcess.js";
import { OllamaSummarizer } from "./infrastructure/llm/OllamaSummarizer.js";
import { MeetnoteDaemon } from "./usecases/daemon/MeetnoteDaemon.js";
import { RecoverOrphanedMeetingsUseCase } from "./usecases/recovery/RecoverOrphanedMeetingsUseCase.js";
import { applyAudioRetention } from "./infrastructure/audio/AudioRetention.js";
import { LocalMeetingAudioStore } from "./infrastructure/audio/LocalMeetingAudioStore.js";
import { PiperTtsClient } from "./infrastructure/tts/PiperTtsClient.js";
import { EnglishPracticeService } from "./usecases/practice/EnglishPracticeService.js";
import {
  buildSocketServer,
  listenOnSocket,
} from "./interfaces/socket/socketServer.js";
import { buildHttpServer } from "./interfaces/http/server.js";

export interface DaemonParts {
  daemon: MeetnoteDaemon;
  config: MeetnoteConfig;
  shutdown: (signal: string) => Promise<void>;
}

/** Composition root — builds every adapter and wires the daemon (Task 20). */
export async function startDaemonProcess(
  configOverride?: MeetnoteConfig,
): Promise<DaemonParts> {
  const logger = pino({ level: process.env.MEETNOTE_LOG_LEVEL ?? "info" });
  const config = configOverride ?? loadConfig();

  mkdirSync(config.general.dataDir, { recursive: true });
  const db = openDatabase(join(config.general.dataDir, "meetnote.db"));
  const repository = new SqliteMeetingRepository(db);
  const audioStore = new LocalMeetingAudioStore(config.general.dataDir);

  const capture = new ParecCapture({
    micDevice: config.audio.micDevice,
    monitorDevice: config.audio.monitorDevice,
    sampleRate: config.audio.sampleRate,
    logger: logger.child({ mod: "capture" }),
  });
  const transcriber = new WhisperServerProcess({
    binary: config.whisper.binary,
    modelPath: config.whisper.modelPath,
    host: "127.0.0.1",
    port: config.whisper.port,
    threads: config.whisper.threads,
    language: config.general.language,
    logger: logger.child({ mod: "whisper" }),
  });
  const summarizer = new OllamaSummarizer(
    config.llm.host,
    logger.child({ mod: "ollama" }),
  );
  const englishPractice = new EnglishPracticeService(
    transcriber,
    summarizer,
    config.llm.model,
    new PiperTtsClient(config.practice.ttsUrl),
  );

  const daemon = new MeetnoteDaemon({
    dataDir: config.general.dataDir,
    capture,
    repository,
    transcriber,
    summarizer,
    llmModel: config.llm.model,
    summaryLanguage: config.general.language,
    autoSummarize: config.llm.autoSummarize,
    logger: logger.child({ mod: "daemon" }),
  });

  // Crash recovery (ADR-4 / Phase 3): flag orphans before serving
  await new RecoverOrphanedMeetingsUseCase(repository, logger).execute();

  // Audio retention policy (Task 26): delete WAVs per config
  await applyAudioRetention(
    repository,
    config.storage.deleteAudioAfter,
    Date.now(),
    logger,
  );

  const socketApp = buildSocketServer(daemon, false);
  await listenOnSocket(socketApp, config.server.socketPath);

  const httpApp = await buildHttpServer(daemon, repository, {
    model: config.llm.model,
    practice: englishPractice,
    audioStore,
    config: {
      dataDir: config.general.dataDir,
      language: config.general.language,
      modelPath: config.whisper.modelPath,
      llmModel: config.llm.model,
      httpPort: config.server.httpPort,
    },
  });
  await httpApp.listen({
    port: config.server.httpPort,
    host: config.server.httpHost,
  });

  // Start whisper-server eagerly so the first meeting has no cold start
  transcriber
    .start()
    .catch((err) => logger.warn({ err }, "whisper-server not ready yet"));

  logger.info(
    {
      socket: config.server.socketPath,
      ui: `http://${config.server.httpHost}:${config.server.httpPort}`,
    },
    "meetnote daemon up",
  );

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down");
    await daemon.shutdown();
    await capture.stop();
    await transcriber.stop();
    await socketApp.close();
    await httpApp.close();
    db.close();
    process.exit(0);
  };
  let shuttingDown = false;

  return { daemon, config, shutdown };
}

// `meetnote daemon` / direct `node dist/main.js` entry
const isDirectRun =
  process.argv[1]?.endsWith("main.js") || process.argv[1]?.endsWith("main.ts");
if (isDirectRun) {
  const { shutdown } = await startDaemonProcess();
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
