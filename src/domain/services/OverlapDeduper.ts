export interface DeduperOptions {
  minWords?: number; // default 3 (ADR-7)
}

/**
 * Removes the overlap duplicated by the chunker: finds the longest suffix of
 * the previous text equal to a prefix of the new text (≥ minWords) and trims
 * it from the new text (ADR-7). Pure state machine, one instance per stream.
 */
export class OverlapDeduper {
  private prevWords: string[] = [];
  private readonly minWords: number;

  constructor(opts: DeduperOptions = {}) {
    this.minWords = opts.minWords ?? 3;
  }

  push(text: string): string {
    const words = text.match(/\S+/g) ?? [];
    if (words.length === 0) {
      this.prevWords = [];
      return "";
    }
    const lower = words.map((w) => w.toLowerCase());
    let trim = 0;
    const maxK = Math.min(this.prevWords.length, lower.length);
    for (let k = maxK; k >= this.minWords; k--) {
      const prevTail = this.prevWords
        .slice(this.prevWords.length - k)
        .join(" ");
      const currHead = lower.slice(0, k).join(" ");
      if (prevTail === currHead) {
        trim = k;
        break;
      }
    }
    const kept = words.slice(trim).join(" ");
    // history continues from what we actually emitted
    this.prevWords = (words.join(" ").match(/\S+/g) ?? []).map((w) =>
      w.toLowerCase(),
    );
    return kept;
  }

  reset(): void {
    this.prevWords = [];
  }
}
