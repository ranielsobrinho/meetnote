export interface HallucinationFilterOptions {
  maxNoSpeechProb?: number; // default 0.6
  shortSegmentWords?: number; // default 4
}

const BLOCKLIST: RegExp[] = [
  /^thank you[.!…]*$/i,
  /^thanks for (watching|listening)[.!…]*$/i,
  /^subtitles by .*/i,
  /^captions by .*/i,
  /^please (subscribe|like|comment)[.!…]*$/i,
  /^(you|yeah?|um+|uh+)[.!…]*$/i,
  /^the (end|following)[.!…]*$/i,
  /^goodbye[.!…]*$/i,
  /^(♪|♫)+.*$/u,
  /^música$/i,
  /^\[?music\]?$/i,
  /^you tube$/i,
  /^\.+$|^,+$/,
];

/**
 * Drops whisper hallucinations produced on silence: blocklist phrases plus
 * short segments with high no_speech_prob (ADR-7).
 */
export class HallucinationFilter {
  private readonly maxNoSpeechProb: number;
  private readonly shortSegmentWords: number;

  constructor(opts: HallucinationFilterOptions = {}) {
    this.maxNoSpeechProb = opts.maxNoSpeechProb ?? 0.6;
    this.shortSegmentWords = opts.shortSegmentWords ?? 4;
  }

  isHallucination(text: string, noSpeechProb: number): boolean {
    const t = text.trim();
    if (t.length === 0) return true;
    if (BLOCKLIST.some((re) => re.test(t))) return true;
    const words = t.split(/\s+/).length;
    if (words <= this.shortSegmentWords && noSpeechProb > this.maxNoSpeechProb)
      return true;
    return false;
  }
}
