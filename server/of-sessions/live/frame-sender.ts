/**
 * Envío de fotogramas a un visor sin descartar el último. Con el buffer del
 * socket lleno, el fotograma más reciente espera y sale en cuanto el buffer
 * baja; solo se sustituye uno anterior que seguía esperando (era viejo).
 */
export type FrameSocket = { readyState: number; OPEN: number; bufferedAmount: number; send: (data: Buffer) => void };

export const FRAME_BUFFER_LIMIT = 180_000;

export class FrameSender {
  private pending: Buffer | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly socket: FrameSocket;
  private readonly onSent: (bytes: number) => void;
  private readonly onReplaced: () => void;
  private readonly limit: number;
  private readonly retryMs: number;

  constructor(socket: FrameSocket, hooks: { onSent: (bytes: number) => void; onReplaced: () => void }, limit = FRAME_BUFFER_LIMIT, retryMs = 15) {
    this.socket = socket;
    this.onSent = hooks.onSent;
    this.onReplaced = hooks.onReplaced;
    this.limit = limit;
    this.retryMs = retryMs;
  }

  push(frame: Buffer): void {
    if (this.socket.readyState !== this.socket.OPEN) {
      this.pending = null;
      return;
    }
    if (this.socket.bufferedAmount > this.limit) {
      if (this.pending) this.onReplaced();
      this.pending = frame;
      this.arm();
      return;
    }
    if (this.pending) this.onReplaced();
    this.pending = null;
    this.socket.send(frame);
    this.onSent(frame.length);
  }

  private arm(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const frame = this.pending;
      if (!frame) return;
      if (this.socket.readyState !== this.socket.OPEN) {
        this.pending = null;
        return;
      }
      if (this.socket.bufferedAmount > this.limit) {
        this.arm();
        return;
      }
      this.pending = null;
      this.socket.send(frame);
      this.onSent(frame.length);
    }, this.retryMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
