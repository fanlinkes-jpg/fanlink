/**
 * Nitidez de la vista sin tocar la huella. El screencast va a 1x (viewport
 * 1440x900, devicePixelRatio 1). Cuando la pantalla se queda quieta, se pide
 * una captura con clip.scale=2: Chrome rasteriza el texto al doble para esa
 * imagen y devicePixelRatio, el viewport y los eventos de la página no cambian.
 * Ojo: `Page.captureScreenshot` sí emite un fotograma extra del screencast 1x
 * (a menudo idéntico al anterior, medido en Chrome). Si ese clon llama otra
 * vez a `touch()`, se entra en un bucle de ~510 ms. El filtro por sha1 de
 * `event.data` (screencast-dedupe.ts) lo evita: solo ack, sin pintar ni touch.
 * En Retina el texto se ve a resolución nativa.
 */
type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export const SHARP_QUIET_MS = 450;
export const SHARP_QUALITY = 90;

export async function captureSharp(send: Send, viewport: { width: number; height: number }, quality = SHARP_QUALITY): Promise<Buffer | null> {
  const metrics = (await send("Page.getLayoutMetrics").catch(() => null)) as { cssVisualViewport?: { pageX: number; pageY: number } } | null;
  const x = metrics?.cssVisualViewport?.pageX ?? 0;
  const y = metrics?.cssVisualViewport?.pageY ?? 0;
  const shot = (await send("Page.captureScreenshot", {
    format: "jpeg",
    quality,
    clip: { x, y, width: viewport.width, height: viewport.height, scale: 2 },
  }).catch(() => null)) as { data?: string } | null;
  return shot?.data ? Buffer.from(shot.data, "base64") : null;
}

/** Una captura nítida cuando no llegan fotogramas ni entradas durante un rato. Nunca dos a la vez. */
export class SharpStill {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private stopped = false;
  private generation = 0;
  private readonly capture: () => Promise<Buffer | null>;
  private readonly deliver: (jpeg: Buffer) => void;
  private readonly quietMs: number;
  private readonly canCapture: () => boolean;
  private readonly onSkip: (() => void) | undefined;
  /**
   * `canCapture` devuelve false si el socket aún tiene datos por enviar: la
   * captura 2x pesa y retrasaría los fotogramas normales. Se omite y se
   * reintenta tras otro intervalo quieto. `onSkip` cuenta cada omisión.
   */
  constructor(
    capture: () => Promise<Buffer | null>,
    deliver: (jpeg: Buffer) => void,
    quietMs = SHARP_QUIET_MS,
    canCapture: () => boolean = () => true,
    onSkip?: () => void,
  ) {
    this.capture = capture;
    this.deliver = deliver;
    this.quietMs = quietMs;
    this.canCapture = canCapture;
    this.onSkip = onSkip;
  }

  /** Llamar con cada fotograma del screencast y cada entrada. */
  touch(): void {
    if (this.stopped) return;
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    const mine = this.generation;
    this.timer = setTimeout(() => void this.fire(mine), this.quietMs);
  }

  private async fire(mine: number): Promise<void> {
    this.timer = null;
    if (this.stopped || this.busy || mine !== this.generation) return;
    if (!this.canCapture()) {
      this.onSkip?.();
      this.timer = setTimeout(() => void this.fire(mine), this.quietMs);
      return;
    }
    this.busy = true;
    try {
      const jpeg = await this.capture();
      // Si mientras tanto hubo movimiento, la captura ya es vieja.
      if (jpeg && !this.stopped && mine === this.generation) this.deliver(jpeg);
    } finally {
      this.busy = false;
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
