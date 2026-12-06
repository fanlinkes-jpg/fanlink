/**
 * El movimiento del ratón sale como mucho una vez por fotograma de pantalla
 * (≈60 Hz) y solo el último. Clics, rueda y teclas no se descartan nunca:
 * antes de enviarlos se vacía el movimiento pendiente, así llegan en orden.
 */
export type MoveThrottle = {
  move: (payload: Record<string, unknown>) => void;
  /** Envía ya el movimiento pendiente y luego `payload`, si lo hay. */
  send: (payload?: Record<string, unknown>) => void;
  cancel: () => void;
};

export function createMoveThrottle(
  out: (payload: Record<string, unknown>) => void,
  schedule: (run: () => void) => unknown = (run) => requestAnimationFrame(run),
): MoveThrottle {
  let pending: Record<string, unknown> | null = null;
  let scheduled = false;
  let alive = true;
  const flush = () => {
    scheduled = false;
    if (!alive || !pending) return;
    const next = pending;
    pending = null;
    out(next);
  };
  return {
    move(payload) {
      pending = payload;
      if (scheduled) return;
      scheduled = true;
      schedule(flush);
    },
    send(payload) {
      if (pending) {
        const next = pending;
        pending = null;
        out(next);
      }
      if (payload) out(payload);
    },
    cancel() {
      alive = false;
      pending = null;
    },
  };
}
