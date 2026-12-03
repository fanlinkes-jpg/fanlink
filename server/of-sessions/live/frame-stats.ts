/**
 * Contador de fotogramas de la vista en vivo, para medir la lentitud sin
 * adivinar. Solo cifras: nada de cookies, URLs ni contenido.
 */
export type FrameKind = "1x" | "2x";

/** Hora local de Europe/Madrid con offset, p. ej. 2026-12-02T00:34:12+01:00. */
export function formatMadridStamp(at: Date = new Date()): string {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const local = fmt.format(at).replace(" ", "T");
  const asUtc = Date.parse(`${local}Z`);
  const offsetMin = Math.round((asUtc - at.getTime()) / 60_000);
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${local}${sign}${hh}:${mm}`;
}

export class FrameStats {
  private sent1x = 0;
  private sent2x = 0;
  private captures = 0;
  private bytes = 0;
  private replaced = 0;
  private sharpSkipped = 0;
  private maxBytes = 0;
  private inputAt: number | null = null;
  private latencies: number[] = [];
  private inputsNoChange = 0;
  private since: number;
  private readonly intervalMs: number;

  constructor(now: number = Date.now(), intervalMs = 10_000) {
    this.since = now;
    this.intervalMs = intervalMs;
  }

  /**
   * Un gesto que puede cambiar la pantalla (clic, rueda, tecla). El siguiente
   * fotograma 1x cierra la medida. Ese 1x puede ser un cambio ajeno (no
   * causado por este gesto). Un 2x (pantalla quieta) no cuenta. Si al cerrar
   * el intervalo de reporte sigue un gesto sin 1x, se anota en `intervalos`.
   */
  input(now: number = Date.now()): void {
    if (this.inputAt == null) this.inputAt = now;
  }

  sentFrame(bytes: number, now: number = Date.now(), kind: FrameKind = "1x"): void {
    if (kind === "2x") this.sent2x += 1;
    else this.sent1x += 1;
    this.bytes += bytes;
    if (bytes > this.maxBytes) this.maxBytes = bytes;
    // Solo un 1x cierra el gesto; puede ser un cambio ajeno. La 2x es la pantalla quieta.
    if (kind === "1x" && this.inputAt != null) {
      if (this.latencies.length < 500) this.latencies.push(Math.max(0, now - this.inputAt));
      this.inputAt = null;
    }
  }

  /** Una captura nítida (2x) se ha tomado, se envíe o no. */
  sharpCapture(): void {
    this.captures += 1;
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
    const sent = this.sent1x + this.sent2x;
    const active = sent + this.replaced + this.sharpSkipped + this.captures > 0;
    const seconds = Math.max(1, Math.round((now - this.since) / 1000));
    const hora = formatMadridStamp(new Date(now));
    if (this.inputAt != null) {
      this.inputsNoChange += 1;
      this.inputAt = null;
    }
    const line = active
      ? `[fanlink:live] fotogramas cuenta=${accountId} enviados-1x=${this.sent1x} enviados-2x=${this.sent2x} capturas-nitida=${this.captures} kb-medio=${sent ? Math.round(this.bytes / sent / 1024) : 0} descartados=${this.replaced} nitida-omitida=${this.sharpSkipped} kb-max=${Math.round(this.maxBytes / 1024)} input-a-cambio-ms=${this.latencyText()} intervalos=${this.inputsNoChange} calidad=${quality} segundos=${seconds} hora=${hora}`
      : null;
    this.sent1x = 0;
    this.sent2x = 0;
    this.captures = 0;
    this.bytes = 0;
    this.replaced = 0;
    this.sharpSkipped = 0;
    this.maxBytes = 0;
    this.latencies = [];
    this.inputsNoChange = 0;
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
