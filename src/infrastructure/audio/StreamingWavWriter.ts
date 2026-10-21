import { open, type FileHandle } from "node:fs/promises";

const HEADER_BYTES = 44;

/**
 * Streams PCM into a WAV file on disk, re-patching the RIFF/data sizes
 * every `patchIntervalMs` (and on close) so the file is playable even
 * after a crash (ADR-4).
 */
export class StreamingWavWriter {
  private handle: FileHandle | null = null;
  private bytesWritten = 0;
  private lastPatch = 0;
  private position = 0;

  constructor(
    private readonly filePath: string,
    private readonly opts: {
      sampleRate?: number;
      channels?: number;
      patchIntervalMs?: number;
    } = {},
  ) {}

  async open(): Promise<void> {
    this.handle = await open(this.filePath, "w");
    this.position = 0;
    await this.writePlaceholderHeader();
  }

  async write(pcm: Buffer): Promise<void> {
    if (!this.handle) throw new Error("writer not open");
    await this.handle.write(pcm, 0, pcm.length, this.position);
    this.position += pcm.length;
    this.bytesWritten += pcm.length;
    const interval = this.opts.patchIntervalMs ?? 5_000;
    if (interval > 0 && Date.now() - this.lastPatch >= interval) {
      await this.patchHeader();
      this.lastPatch = Date.now();
    }
  }

  async close(): Promise<void> {
    if (!this.handle) return;
    await this.patchHeader();
    await this.handle.close();
    this.handle = null;
  }

  private async writePlaceholderHeader(): Promise<void> {
    const header = this.buildHeader(0x7fff_ffff);
    await this.handle!.write(header, 0, header.length, this.position);
    this.position += header.length;
    await this.handle!.sync();
    this.lastPatch = Date.now();
  }

  private async patchHeader(): Promise<void> {
    const header = this.buildHeader(this.bytesWritten);
    await this.handle!.write(header, 0, header.length, 0);
    await this.handle!.sync();
  }

  private buildHeader(dataLen: number): Buffer {
    const sampleRate = this.opts.sampleRate ?? 16_000;
    const channels = this.opts.channels ?? 1;
    const byteRate = sampleRate * channels * 2;
    const header = Buffer.alloc(HEADER_BYTES);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + dataLen, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(dataLen, 40);
    return header;
  }
}
