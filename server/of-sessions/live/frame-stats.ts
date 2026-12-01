/**
 * Contador de fotogramas de la vista en vivo, para medir la lentitud sin
 * adivinar. Solo cifras: nada de cookies, URLs ni contenido.
 */
export class FrameStats {
  private sent = 0;
  private bytes = 0;
  private replaced = 0;
  private sharpSkipped = 0;
  private maxBytes = 0;
  private inputAt: number | null = null;
  private latencies: number[] = [];
  private since: number;
  private readonly intervalMs: number;

  constructor(now: number = Date.now(), intervalMs = 10_000) {
    this.since = now;
    this.intervalMs = intervalMs;
  }

  /** Un gesto del visor llegó al navegador. El siguiente fotograma enviado cierra la medida. */
  input(now: number = Date.now()): void {
    if (this.inputAt == null) this.inputAt = now;
  }

  sentFrame(bytes: number, now: number = Date.now()): void {
    this.sent += 1;
    this.bytes += bytes;
    if (bytes > this.maxBytes) this.maxBytes = bytes;
    if (this.inputAt != null) {
      if (this.latencies.length < 500) this.latencies.push(Math.max(0, now - this.inputAt));
      this.inputAt = null;
    }
  }

  /** Un fotograma que esperaba por el buffer lleno y se sustituyó por otro más nuevo. */
  replacedFrame(): void {
    this.replaced += 1;
  }

  sharpSkip(): void {
    this.sharpSkipped += 1;
  }

  /** Devuelve la línea de log cuando pasó el intervalo y hubo actividad; reinicia el contador. */
  report(accountId: string, quality: number, now: number = Date.now()): string | null {
    if (now - this.since < this.intervalMs) return null;
    const active = this.sent + this.replaced + this.sharpSkipped > 0;
    const seconds = Math.max(1, Math.round((now - this.since) / 1000));
    const line = active
      ? `[fanlink:live] fotogramas cuenta=${accountId} enviados=${this.sent} kb-medio=${this.sent ? Math.round(this.bytes / this.sent / 1024) : 0} descartados=${this.replaced} nitida-omitida=${this.sharpSkipped} kb-max=${Math.round(this.maxBytes / 1024)} input-a-fotograma-ms=${this.latencyText()} calidad=${quality} segundos=${seconds}`
      : null;
    this.sent = 0;
    this.bytes = 0;
    this.replaced = 0;
    this.sharpSkipped = 0;
    this.maxBytes = 0;
    this.latencies = [];
    this.since = now;
    return line;
  }

  /** medio/máx en ms de los gestos de esta ventana, o `sin-gestos`. */
  private latencyText(): string {
    if (!this.latencies.length) return "sin-gestos";
    const total = this.latencies.reduce((a, b) => a + b, 0);
    return `${Math.round(total / this.latencies.length)}/${Math.max(...this.latencies)}`;
  }
}
