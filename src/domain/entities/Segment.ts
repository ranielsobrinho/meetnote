export type Speaker = "you" | "others";

export class Segment {
  constructor(
    public readonly id: number,
    public readonly meetingId: string,
    public readonly speaker: Speaker,
    public readonly startMs: number,
    public readonly endMs: number,
    public readonly text: string,
  ) {}
}
