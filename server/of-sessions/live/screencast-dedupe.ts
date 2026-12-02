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
