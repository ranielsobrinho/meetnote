export interface SpeechSynthesizerPort {
  /** Return locally synthesized audio for the supplied text. */
  synthesize(text: string): Promise<Buffer>;
}
