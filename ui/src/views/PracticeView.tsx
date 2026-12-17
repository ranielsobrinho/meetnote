import { useEffect, useRef, useState } from "react";
import { api, type PracticeReply } from "../lib/api.js";
import { toWhisperWav } from "../lib/audio.js";
import { useDaemonStatus } from "../lib/useWebSocket.js";

interface ConversationMessage {
  role: "you" | "coach";
  text: string;
  audioUrl?: string;
}

function makeAudioUrl(audioBase64: string | null): string | undefined {
  if (!audioBase64) return undefined;
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
}

export function PracticeView() {
  const { status } = useDaemonStatus();
  const [topic, setTopic] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [speechWarning, setSpeechWarning] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const discardRecordingRef = useRef(false);
  const audioUrlsRef = useRef<string[]>([]);

  useEffect(
    () => () => {
      discardRecordingRef.current = true;
      if (recorderRef.current?.state === "recording") {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      audioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  const addCoachReply = (response: PracticeReply) => {
    if (response.learnerText) {
      setMessages((current) => [
        ...current,
        { role: "you", text: response.learnerText },
      ]);
    }
    const audioUrl = makeAudioUrl(response.audioBase64);
    if (audioUrl) audioUrlsRef.current.push(audioUrl);
    setMessages((current) => [
      ...current,
      { role: "coach", text: response.reply, audioUrl },
    ]);
    setSpeechWarning(response.speechError ?? null);
    if (audioUrl) {
      const audio = new Audio(audioUrl);
      void audio.play().catch(() => undefined);
    }
  };

  const beginSession = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await api.startPractice(topic);
      setSessionId(response.sessionId);
      addCoachReply(response);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitRecording = async (recordingBlob: Blob) => {
    if (!sessionId || discardRecordingRef.current) return;
    setBusy(true);
    setError(null);
    try {
      const wav = await toWhisperWav(recordingBlob);
      const response = await api.practiceTurn(sessionId, wav);
      addCoachReply(response);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      setRecording(false);
      recorderRef.current?.stop();
      return;
    }

    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      discardRecordingRef.current = false;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        if (!discardRecordingRef.current) {
          void submitRecording(
            new Blob(chunks, { type: recorder.mimeType || "audio/webm" }),
          );
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setError(`Could not access the microphone: ${(err as Error).message}`);
    }
  };

  const endSession = async () => {
    if (recording) {
      discardRecordingRef.current = true;
      setRecording(false);
      recorderRef.current?.stop();
    }
    if (sessionId) await api.endPractice(sessionId).catch(() => undefined);
    setSessionId(null);
    setMessages([]);
    setSpeechWarning(null);
    audioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    audioUrlsRef.current = [];
  };

  const meetingBusy = status?.state !== "idle";

  return (
    <div className="practice-page">
      <div className="card">
        <h2>English speaking practice</h2>
        <p>
          Choose a topic, speak one turn at a time, and practise with a local
          English coach. Sessions are temporary and are not saved as meetings.
        </p>
        {!sessionId ? (
          <div className="practice-start">
            <input
              aria-label="Conversation topic"
              placeholder="Topic, e.g. travel, work, or technology"
              value={topic}
              maxLength={160}
              onChange={(event) => setTopic(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && topic.trim() && !busy) {
                  void beginSession();
                }
              }}
            />
            <button
              className="primary"
              disabled={busy || !topic.trim() || meetingBusy}
              onClick={() => void beginSession()}
            >
              {busy ? "Starting…" : "Start practice"}
            </button>
            {meetingBusy && (
              <p className="practice-muted">
                Stop the current meeting before starting practice.
              </p>
            )}
          </div>
        ) : (
          <div className="practice-controls">
            <span className="badge">Topic: {topic}</span>
            <button
              className={recording ? "practice-recording" : "primary"}
              disabled={busy || meetingBusy}
              onClick={() => void toggleRecording()}
            >
              {busy
                ? "Thinking…"
                : recording
                  ? "Stop and send turn"
                  : "Start speaking"}
            </button>
            <button
              className="ghost"
              disabled={busy}
              onClick={() => void endSession()}
            >
              End practice
            </button>
            {recording && (
              <span role="status" style={{ color: "var(--red)" }}>
                ● Recording — click again to submit
              </span>
            )}
            {meetingBusy && (
              <p className="practice-muted">
                Stop the meeting before continuing practice.
              </p>
            )}
          </div>
        )}
        {error && <p className="error-message">{error}</p>}
        {speechWarning && (
          <p className="practice-warning">
            Text reply is ready, but local Piper speech is unavailable. Set up
            the Piper service using the English practice instructions in the
            README.
          </p>
        )}
      </div>

      {messages.length > 0 && (
        <section className="practice-conversation" aria-live="polite">
          {messages.map((message, index) => (
            <article
              className={`card practice-message ${message.role}`}
              key={`${index}-${message.role}`}
            >
              <strong>{message.role === "you" ? "You" : "Coach"}</strong>
              <p>{message.text}</p>
              {message.audioUrl && (
                <button
                  className="ghost"
                  onClick={() => void new Audio(message.audioUrl).play()}
                >
                  Play reply
                </button>
              )}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
