import { EventEmitter } from "node:events";
import {
  AudioCapturePort,
  AudioFrame,
} from "../../src/domain/ports/AudioCapturePort.js";

export class FakeCapture implements AudioCapturePort {
  private emitter = new EventEmitter();
  started = false;
  private failStart = false;

  setFailStart(fail: boolean): void {
    this.failStart = fail;
  }

  async start(): Promise<void> {
    if (this.failStart) {
      throw new Error("capture start failed");
    }
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
  }

  onFrame(listener: (frame: AudioFrame) => void): () => void {
    this.emitter.on("frame", listener);
    return () => this.emitter.off("frame", listener);
  }

  emitFrame(frame: AudioFrame): void {
    this.emitter.emit("frame", frame);
  }
}
