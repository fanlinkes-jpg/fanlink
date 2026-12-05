/**
 * Tarjetas de carpeta de la bóveda en móvil. Solo usan lo que la API ya devuelve por lista
 * (recuentos por tipo y hasta 4 portadas); no piden nada más al servidor.
 */

/** «12 archivos». Null si la API no dio ningún recuento (un dato ausente no se pinta como 0). */
export function fileCountLabel(parts: ReadonlyArray<number | null | undefined>): string | null {
  const known = parts.filter((part): part is number => typeof part === "number" && Number.isFinite(part) && part >= 0);
  if (known.length === 0) return null;
  const total = known.reduce((sum, part) => sum + part, 0);
  return `${total} ${total === 1 ? "archivo" : "archivos"}`;
}

/** Id de la primera portada que se puede enseñar como imagen (un audio no tiene miniatura). */
export function firstCoverId(covers: ReadonlyArray<{ id: string; kind: string | null }> | null | undefined): string | null {
  const cover = (covers ?? []).find((item) => item.id && item.kind !== "audio");
  return cover ? cover.id : null;
}

/** Columnas de la cuadrícula de carpetas: 2 en móvil estrecho y 3 desde ~600 px. */
export function folderGridColumns(width: number): 2 | 3 {
  return width >= 600 ? 3 : 2;
}
