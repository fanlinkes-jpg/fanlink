import { createHash } from "node:crypto";
import { SHARP_CLIP_SCALE } from "./sharp.ts";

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

/**
 * True si el fotograma del screencast es un artefacto de la captura nítida: Chromium lo emite al
 * tamaño de la captura (`SHARP_CLIP_SCALE` por el viewport, p. ej. 2880x1800), no es un estado 1x de
 * la página. Medido en Chromium real en una página estática: durante o justo después de
 * `Page.captureScreenshot` llegan, además de los ecos 1x A y B, 1 o 2 fotogramas de ese tamaño con
 * hashes distintos, y a veces tarde. Contados como desconocidos hacían una calibración «sucia» (≥2
 * hashes nuevos): se pintaba un 1x y se pedía otra captura nítida (3-4 capturas y 5-7 fotogramas
 * en una página sin cambios). Si llegaban fuera de la ventana de eco se pintaban como 1x con el
 * viewport al doble. No son contenido: solo se acusan, ni se pintan ni cuentan para el eco.
 */
export function isSharpCaptureFrame(
  metadata: { deviceWidth?: number; deviceHeight?: number } | undefined,
  viewport: { width: number; height: number },
): boolean {
  if (!metadata?.deviceWidth || !metadata.deviceHeight) return false;
  return metadata.deviceWidth === viewport.width * SHARP_CLIP_SCALE && metadata.deviceHeight === viewport.height * SHARP_CLIP_SCALE;
}

export const SCREENCAST_ECHO_GRACE_MS = 300;

/** Tope de calibraciones fallidas (≥2 ecos desconocidos) antes de aceptar la pantalla. */
export const MAX_FAILED_CALIBRATIONS = 3;

type Frame = { hash: string; data: string };

/**
 * Filtro de eco de la captura nítida. Medido en Chromium real: cada
 * `Page.captureScreenshot` emite DOS fotogramas 1x, A (JPEG algo distinto) y
 * después B (el original), así que con una página quieta llegan A,B,A,B…
 * Comparar solo con el fotograma anterior no basta: B≠A y el bucle seguía.
 *
 * Los fotogramas que llegan durante la captura y `graceMs` después se guardan
 * y se acusan (ni pintar ni `touch()`). Al cerrarse la ventana se mira TODO lo
 * que llegó, no solo el último: es cambio real cualquier fotograma que no sea
 * el último pintado ni un eco aprendido de esta pantalla. Así un cambio que
 * aparece y se revierte dentro de la captura (la 2x guardó el estado
 * intermedio) también se repinta con el fotograma actual y vuelve a capturarse.
 *
 * Los ecos se aprenden en la primera captura tras pintar una pantalla nueva
 * («calibración»): solo si la ventana acaba en el último pintado y hay como
 * mucho un hash distinto (el eco A típico). Si aparece un cambio que se
 * revierte (A, X, B) no se aprende X: se entrega el estado actual para
 * recapturar. Tras una calibración limpia se pide una captura de confirmación
 * (`onCalibrated`) que sustituye la 2x sin pintar 1x: una captura más por
 * pantalla nueva, sin bucle.
 * Un gesto del visor (`interrupt`) cierra la ventana al instante. Si llega
 * durante la captura, los fotogramas de esa captura (ecos) se descartan: no
 * se pintan ni se pide otra.
 * Tras 3 calibraciones sucias se deja de pedir recaptura, pero la calibración
 * queda pendiente hasta una ventana limpia que pueda aprender los ecos.
 */
export class ScreencastEcho {
  private lastPainted: string | null = null;
  private echoes = new Set<string>();
  private calibrating = true;
  private capturing = false;
  private confirming = false;
  private failedCalibrations = 0;
  private epoch = 0;
  private startedEpoch = 0;
  private until = 0;
  private window: Frame[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly graceMs: number;
  private readonly onChanged: (data: string, hash: string) => void;
  private readonly onCalibrated: (() => void) | undefined;
  private readonly now: () => number;

  constructor(onChanged: (data: string, hash: string) => void, graceMs = SCREENCAST_ECHO_GRACE_MS, now: () => number = Date.now, onCalibrated?: () => void) {
    this.onChanged = onChanged;
    this.onCalibrated = onCalibrated;
    this.graceMs = graceMs;
    this.now = now;
  }

  /** Un fotograma 1x nuevo, ya cobrado por el ritmo, se acaba de pintar. */
  painted(hash: string): void {
    if (hash === this.lastPainted) return;
    this.lastPainted = hash;
    this.echoes = new Set();
    this.calibrating = true;
    this.failedCalibrations = 0;
  }

  private known(hash: string): boolean {
    return hash === this.lastPainted || this.echoes.has(hash);
  }

  /** "nuevo": pintar y hacer touch. "ignorar": solo ack (clon o eco). */
  frame(data: string): "nuevo" | "ignorar" {
    const hash = screencastFrameHash(data);
    if (this.capturing || this.now() < this.until) {
      this.window.push({ hash, data });
      return "ignorar";
    }
    return this.known(hash) ? "ignorar" : "nuevo";
  }

  captureStart(confirm = false): void {
    this.capturing = true;
    this.confirming = confirm;
    this.startedEpoch = this.epoch;
    this.window = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  captureEnd(): void {
    this.capturing = false;
    // Si un gesto cerró la ventana durante la captura, no se vuelve a abrir: ya no retiene nada.
    if (this.startedEpoch !== this.epoch) return;
    this.until = this.now() + this.graceMs;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.settle(), this.graceMs + 5);
  }

  /** Entrada del chatter: la ventana deja de retener y se resuelve ya lo que hubiera. */
  interrupt(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.epoch += 1;
    const duringCapture = this.capturing;
    this.capturing = false;
    this.until = 0;
    if (duringCapture) {
      // Los fotogramas de la captura en vuelo son ecos: pintarlos pediría otra captura.
      this.window = [];
      return;
    }
    this.settle();
  }

  private settle(): void {
    this.timer = null;
    const frames = this.window;
    this.window = [];
    const last = frames.at(-1);
    if (!last) return;
    if (last.hash === this.lastPainted) {
      const unknown = new Set(frames.map((frame) => frame.hash).filter((hash) => !this.known(hash)));
      if (unknown.size === 0) {
        const wasCalibrating = this.calibrating;
        this.calibrating = false;
        this.confirming = false;
        if (wasCalibrating) this.onCalibrated?.();
        return;
      }
      // Calibración o confirmación: un solo hash nuevo es el eco A (o una variante JPEG).
      // Más de uno (A y X) es un cambio que se revirtió: no aprender X.
      // Ya calibrado, cualquier desconocido (el 777) es un cambio real aunque haya vuelto.
      if ((this.calibrating || this.confirming) && unknown.size === 1) {
        for (const frame of frames) this.echoes.add(frame.hash);
        const wasCalibrating = this.calibrating;
        this.calibrating = false;
        this.confirming = false;
        this.failedCalibrations = 0;
        if (wasCalibrating) this.onCalibrated?.();
        return;
      }
      // Calibración sucia (≥2 desconocidos). Tras 3 fallos se acepta la pantalla
      // (no se pide otra recaptura) pero la calibración queda pendiente: no se
      // aprenden esos hashes (puede ir un cambio revertido) y la siguiente
      // ventana limpia (0 o 1 desconocido) aprenderá los ecos. Si se marcara
      // como calibrada sin ecos, cada gesto lanzaría capturas cuyos ecos
      // naturales contarían como cambio y se repetiría el bucle.
      if (this.calibrating && unknown.size >= 2) {
        this.failedCalibrations += 1;
        if (this.failedCalibrations >= MAX_FAILED_CALIBRATIONS) {
          this.confirming = false;
          return;
        }
      }
      this.confirming = false;
      this.onChanged(last.data, last.hash);
      return;
    }
    if (!this.calibrating && !this.confirming && frames.every((frame) => this.known(frame.hash))) return;
    this.confirming = false;
    this.painted(last.hash);
    this.calibrating = true;
    this.onChanged(last.data, last.hash);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.window = [];
  }
}
