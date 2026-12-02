import { createHash } from "node:crypto";

/** SHA-1 del JPEG en base64 tal como llega en `Page.screencastFrame.data`. */
export function screencastFrameHash(data: string): string {
  return createHash("sha1").update(data).digest("hex");
}

/**
 * True si este fotograma 1x es idéntico al último que se pintó. En ese caso
 * solo hay que hacer ack: no pintar y no llamar a `sharp.touch()`.
 * `Page.captureScreenshot` dispara un fotograma 1x clon del anterior; sin este
 * filtro, `touch()` reabre el temporizador y se entra en un bucle de ~510 ms.
 */
export function isRepeatScreencastFrame(data: string, previousHash: string | null): boolean {
  if (previousHash == null) return false;
  return screencastFrameHash(data) === previousHash;
}

export const SCREENCAST_ECHO_GRACE_MS = 300;

/**
 * Filtro de eco de la captura nítida. Medido en Chromium real: cada
 * `Page.captureScreenshot` emite DOS fotogramas 1x, A (JPEG algo distinto) y
 * después B (el original), así que con una página quieta llegan A,B,A,B…
 * Comparar solo con el fotograma anterior no basta: B≠A y el bucle seguía.
 *
 * Los fotogramas que llegan durante la captura y `graceMs` después son eco:
 * se acusan, no se pintan y no hacen `touch()`. Al cerrarse la ventana, solo
 * si el ÚLTIMO fotograma difiere del último pintado la página cambió de
 * verdad: se entrega por `onChanged` (que pinta y hace `touch()`).
 * Fuera de la ventana, un fotograma idéntico al último pintado es un clon.
 */
export class ScreencastEcho {
  private lastPainted: string | null = null;
  private capturing = false;
  private until = 0;
  private pending: { hash: string; data: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly graceMs: number;
  private readonly onChanged: (data: string, hash: string) => void;
  private readonly now: () => number;

  constructor(onChanged: (data: string, hash: string) => void, graceMs = SCREENCAST_ECHO_GRACE_MS, now: () => number = Date.now) {
    this.onChanged = onChanged;
    this.graceMs = graceMs;
    this.now = now;
  }

  /** Un fotograma 1x nuevo, ya cobrado por el ritmo, se acaba de pintar. */
  painted(hash: string): void {
    this.lastPainted = hash;
  }

  /** "nuevo": pintar y hacer touch. "ignorar": solo ack (clon o eco). */
  frame(data: string): "nuevo" | "ignorar" {
    const hash = screencastFrameHash(data);
    if (this.capturing || this.now() < this.until) {
      this.pending = { hash, data };
      return "ignorar";
    }
    return hash === this.lastPainted ? "ignorar" : "nuevo";
  }

  captureStart(): void {
    this.capturing = true;
    this.pending = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  captureEnd(): void {
    this.capturing = false;
    this.until = this.now() + this.graceMs;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle(), this.graceMs + 5);
  }

  private settle(): void {
    this.timer = null;
    const last = this.pending;
    this.pending = null;
    if (!last || last.hash === this.lastPainted) return;
    this.lastPainted = last.hash;
    this.onChanged(last.data, last.hash);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
