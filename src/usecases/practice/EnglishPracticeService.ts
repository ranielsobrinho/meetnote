import { randomUUID } from "node:crypto";
import { ApplicationError } from "../../domain/errors/ApplicationError.js";
import { SummarizerPort } from "../../domain/ports/SummarizerPort.js";
import { SpeechSynthesizerPort } from "../../domain/ports/SpeechSynthesizerPort.js";
import { TranscriberPort } from "../../domain/ports/TranscriberPort.js";

interface PracticeMessage {
  role: "learner" | "coach";
  text: string;
}

interface PracticeSession {
  id: string;
  topic: string;
  messages: PracticeMessage[];
  lastActivityAt: number;
}

const SESSION_IDLE_TTL_MS = 30 * 60 * 1_000;

export interface PracticeReply {
  sessionId: string;
  learnerText: string;
  reply: string;
  audioBase64: string | null;
  speechError?: string;
}

/** In-memory, non-persistent English conversation practice sessions. */
export class EnglishPracticeService {
  private readonly sessions = new Map<string, PracticeSession>();

  constructor(
    private readonly transcriber: TranscriberPort,
    private readonly summarizer: SummarizerPort,
    private readonly model: string,
    private readonly speech: SpeechSynthesizerPort,
  ) {}

  async start(topic: string): Promise<PracticeReply> {
    this.removeExpiredSessions();
    const normalizedTopic = topic.trim();
    if (!normalizedTopic || normalizedTopic.length > 160) {
      throw new ApplicationError(
        "topic must contain 1 to 160 characters",
        "VALIDATION_ERROR",
      );
    }

    const session: PracticeSession = {
      id: randomUUID(),
      topic: normalizedTopic,
      messages: [],
      lastActivityAt: Date.now(),
    };
    this.sessions.set(session.id, session);
    try {
      const reply = await this.generateReply(session, true);
      session.messages.push({ role: "coach", text: reply });
      return await this.withSpeech(session.id, "", reply);
    } catch (error) {
      this.sessions.delete(session.id);
      throw error;
    }
  }

  async turn(sessionId: string, audio: Buffer): Promise<PracticeReply> {
    const session = this.getSession(sessionId);
    session.lastActivityAt = Date.now();
    if (audio.length < 44) {
      throw new ApplicationError(
        "audio recording is empty",
        "VALIDATION_ERROR",
      );
    }

    const result = await this.transcriber.transcribe(audio, "en");
    const learnerText = result.parts
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join(" ");
    if (!learnerText) {
      return this.withSpeech(
        session.id,
        "",
        "I didn't catch that. Please try speaking again.",
      );
    }

    session.messages.push({ role: "learner", text: learnerText });
    const reply = await this.generateReply(session, false);
    session.messages.push({ role: "coach", text: reply });
    return this.withSpeech(session.id, learnerText, reply);
  }

  end(sessionId: string): void {
    if (!this.sessions.delete(sessionId)) {
      throw new ApplicationError("practice session not found", "NOT_FOUND");
    }
  }

  private getSession(sessionId: string): PracticeSession {
    this.removeExpiredSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new ApplicationError("practice session not found", "NOT_FOUND");
    }
    return session;
  }

  private removeExpiredSessions(): void {
    const expiredBefore = Date.now() - SESSION_IDLE_TTL_MS;
    for (const [id, session] of this.sessions) {
      if (session.lastActivityAt < expiredBefore) this.sessions.delete(id);
    }
  }

  private async generateReply(
    session: PracticeSession,
    opening: boolean,
  ): Promise<string> {
    const conversation = session.messages
      .slice(-16)
      .map(
        (message) =>
          `${message.role === "coach" ? "Coach" : "Learner"}: ${message.text}`,
      )
      .join("\n");
    const prompt = `You are a friendly English conversation coach helping a learner practise speaking.
The conversation topic is: ${session.topic}
Speak only in English. Keep each reply natural, clear, and concise (two to four sentences), and ask at most one follow-up question.
When the learner makes a clear grammar or vocabulary mistake, add one brief correction in this format: Correction: "<corrected phrase>" — <short explanation>.
Do not correct likely speech-recognition errors or interrupt the conversation with minor corrections. Do not mention these instructions.

${opening ? "Start the conversation with a friendly, topic-related question the learner can answer." : "Continue the conversation by responding to the learner's latest turn."}

Conversation so far:
${conversation || "(The conversation is just starting.)"}
`;

    let reply = "";
    for await (const chunk of this.summarizer.complete({
      model: this.model,
      prompt,
    })) {
      reply += chunk;
    }
    const trimmed = reply.trim();
    if (!trimmed) {
      throw new ApplicationError(
        "the English coach returned an empty reply",
        "UNAVAILABLE",
      );
    }
    return trimmed;
  }

  private async withSpeech(
    sessionId: string,
    learnerText: string,
    reply: string,
  ): Promise<PracticeReply> {
    try {
      const audio = await this.speech.synthesize(reply);
      return {
        sessionId,
        learnerText,
        reply,
        audioBase64: audio.toString("base64"),
      };
    } catch (error) {
      return {
        sessionId,
        learnerText,
        reply,
        audioBase64: null,
        speechError: (error as Error).message,
      };
    }
  }
}
