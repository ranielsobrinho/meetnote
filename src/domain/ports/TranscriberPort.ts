export interface TranscriptSegmentPart {
  /** milliseconds relative to chunk start */
  startMs: number;
  endMs: number;
  noSpeechProb: number;
  text: string;
}

export interface TranscriptResult {
  language: string;
  parts: TranscriptSegmentPart[];
}

export interface TranscriberPort {
  /** Transcribe one WAV-encoded audio chunk (16 kHz mono s16le). */
  transcribe(wav: Buffer, language?: string): Promise<TranscriptResult>;
}
