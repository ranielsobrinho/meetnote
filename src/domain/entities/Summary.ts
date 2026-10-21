export class Summary {
  constructor(
    public readonly id: string,
    public readonly meetingId: string,
    public readonly model: string,
    public readonly promptVersion: string,
    public readonly content: string,
    public readonly createdAt: Date,
  ) {}
}
