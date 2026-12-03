/**
 * PPV sugerido a partir de lo que los fans han pagado de verdad (mensaje de pago con `purchased = true`).
 * Orden: lo que pagó el propio fan, si no su segmento de gasto en esa creadora y si no la creadora entera.
 * Sin ninguna compra real no hay sugerencia. Un PPV va de 3 a 200 USD, en dólares enteros.
 */
export const PPV_MIN_CENTS = 300;
export const PPV_MAX_CENTS = 20_000;

export type PaidPpv = { fanKey: string; priceCents: number };

export type PpvSuggestion = {
  /** Precio sugerido, en céntimos, dólar entero dentro de 3–200 $. */
  cents: number;
  /** Compras que respaldan el precio. */
  sample: number;
  /** Fans distintos que compraron. */
  buyers: number;
  minCents: number;
  maxCents: number;
  meanCents: number;
};

function clampDollars(cents: number): number {
  const rounded = Math.round(cents / 100) * 100;
  return Math.min(PPV_MAX_CENTS, Math.max(PPV_MIN_CENTS, rounded));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function stats(prices: number[], buyers: number): Omit<PpvSuggestion, "cents"> {
  return {
    sample: prices.length,
    buyers,
    minCents: Math.min(...prices),
    maxCents: Math.max(...prices),
    meanCents: Math.round(prices.reduce((sum, price) => sum + price, 0) / prices.length),
  };
}

function usable(paid: readonly PaidPpv[], fanKeys: ReadonlySet<string> | null): PaidPpv[] {
  return paid.filter((item) => Number.isFinite(item.priceCents) && item.priceCents > 0 && (fanKeys == null || fanKeys.has(item.fanKey)));
}

/** Sugerido para un grupo de fans: mediana de lo que pagaron, al dólar. Null si nadie del grupo ha comprado. */
export function suggestForGroup(paid: readonly PaidPpv[], fanKeys: ReadonlySet<string> | null): PpvSuggestion | null {
  const rows = usable(paid, fanKeys);
  if (!rows.length) return null;
  const prices = rows.map((row) => row.priceCents);
  return { cents: clampDollars(median(prices)), ...stats(prices, new Set(rows.map((row) => row.fanKey)).size) };
}

/** Sugerido para un fan: su media pagada, al dólar, con su máximo. Null si nunca ha comprado un PPV. */
export function suggestForFan(paid: readonly PaidPpv[], fanKey: string): PpvSuggestion | null {
  const rows = usable(paid, new Set([fanKey]));
  if (!rows.length) return null;
  const prices = rows.map((row) => row.priceCents);
  const detail = stats(prices, 1);
  return { cents: clampDollars(detail.meanCents), ...detail };
}

export type PpvOrigin = "fan" | "segmento" | "creadora";

export type PpvHint = { suggestion: PpvSuggestion | null; origin: PpvOrigin | null };

/**
 * Sugerido para un fan sin inventar cifras: 1) sus compras, 2) la mediana de los fans de su segmento de gasto,
 * 3) la mediana de la creadora. `segmentKeys` son los fans del mismo segmento (null si no se sabe su gasto).
 */
export function suggestWithFallback(paid: readonly PaidPpv[], fanKey: string, segmentKeys: ReadonlySet<string> | null): PpvHint {
  const own = suggestForFan(paid, fanKey);
  if (own) return { suggestion: own, origin: "fan" };
  const segment = segmentKeys ? suggestForGroup(paid, segmentKeys) : null;
  if (segment) return { suggestion: segment, origin: "segmento" };
  const creator = suggestForGroup(paid, null);
  if (creator) return { suggestion: creator, origin: "creadora" };
  return { suggestion: null, origin: null };
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}
