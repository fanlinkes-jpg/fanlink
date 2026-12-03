/** Tipos y parseo de promociones de perfil de OnlyFans. Sin red ni candado: lo puede usar la UI. */

export const PROMOTIONS_PAGE = 10;
export const CLAIMER_PAGE = 10;
export const CLAIMER_PAGE_CAP = 10;
export const PROMO_LIST_CAP = 100;

export type PromoAudience = "new" | "expired" | "all";
export type PromoKind = "discount" | "free_trial";

export type OfPromotion = {
  id: string;
  message: string;
  rawMessage: string;
  audience: PromoAudience | "unknown";
  kind: PromoKind | "unknown";
  price: number | null;
  discountPercent: number | null;
  subscribeDays: number | null;
  /** Límite de reclamos. 0 o null en OF = ilimitado cuando el campo viene. */
  subscribeCounts: number | null;
  claimsCount: number | null;
  canClaim: boolean | null;
  hasRelatedPromo: boolean;
  isFinished: boolean;
  createdAt: string | null;
  finishedAt: string | null;
};

export type PromoListResult = {
  ok: boolean;
  reason: string | null;
  status: number | null;
  items: OfPromotion[];
  hasMore: boolean;
  nextOffset: number;
};

export type PromoWriteResult = { ok: boolean; wrote: boolean; reason: string | null; status: number | null; created: OfPromotion[] };

export type PromoClaimer = {
  fanKey: string;
  name: string | null;
  handle: string | null;
  price: number | null;
  regularPrice: number | null;
  totalSpend: number | null;
  subscribedAt: string | null;
};

export type PromoClaimersResult = {
  ok: boolean;
  reason: string | null;
  status: number | null;
  list: PromoClaimer[];
  hasMore: boolean;
  /** Suma de totalSumm de las filas leídas. Null si ninguna fila trajo gasto. */
  revenue: number | null;
  fansWithSpend: number;
  partial: boolean;
};

export type PromoCreateInput = {
  audience: "new" | "expired" | "new_and_expired";
  kind: PromoKind;
  discountPercent: number;
  subscribeDays: number;
  freeTrialDays?: number;
  offerLimit: number;
  expirationDays: number;
  message: string;
};

export function promotionsPath(offset: number, limit = PROMOTIONS_PAGE): string | null {
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) return null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  return `/api2/v2/promotions?limit=${limit}&offset=${offset}`;
}

export function promotionFinishPath(id: string): string | null {
  if (!/^\d{1,18}$/.test(id)) return null;
  return `/api2/v2/promotions/${id}/finish`;
}

export function promotionClaimersPath(promoId: string, offset: number, limit = CLAIMER_PAGE): string | null {
  if (!/^\d{1,18}$/.test(promoId)) return null;
  if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) return null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  return `/api2/v2/subscriptions/subscribers?limit=${limit}&offset=${offset}&format=infinite&filter[promoId]=${promoId}`;
}

export const CREATE_PROMOTIONS_PATH = "/api2/v2/promotions";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text : null;
}

function intOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function moneyOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function boolOf(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  return null;
}

function isoOf(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : value;
}

function idOf(value: unknown): string | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^\d{1,18}$/.test(value.trim())) return value.trim();
  return null;
}

export function parseAudience(value: unknown): PromoAudience | "unknown" {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "new" || raw === "new_subscribers" || raw === "newsubscribers") return "new";
  if (raw === "expired" || raw === "expired_subscribers" || raw === "expiredsubscribers") return "expired";
  if (raw === "all" || raw === "new_and_expired" || raw === "both" || raw === "all_subscribers") return "all";
  return "unknown";
}

export function parseKind(row: Record<string, unknown>, discountPercent: number | null, price: number | null): PromoKind | "unknown" {
  const type = typeof row.type === "string" ? row.type.trim().toLowerCase() : "";
  const promoType = typeof row.promotionType === "string" ? row.promotionType.trim().toLowerCase() : "";
  if (type === "free_trial" || type === "trial" || promoType === "free_trial" || promoType === "trial") return "free_trial";
  if (discountPercent === 100) return "free_trial";
  if (discountPercent != null && discountPercent > 0 && discountPercent < 100) return "discount";
  if (type === "promotion" || type === "discount") return "discount";
  if (price === 0 && intOf(row.subscribeDays) != null && intOf(row.subscribeDays)! > 0) return "free_trial";
  if (price != null && price > 0) return "discount";
  return "unknown";
}

function discountOf(row: Record<string, unknown>): number | null {
  const direct = intOf(row.discount) ?? intOf(row.discountPercent) ?? intOf(row.percent);
  if (direct != null && direct >= 0 && direct <= 100) return direct;
  return null;
}

export function parsePromotion(value: unknown): OfPromotion | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = idOf(row.id);
  if (!id) return null;
  const price = moneyOf(row.price);
  const discountPercent = discountOf(row);
  const claims = intOf(row.claimsCount);
  const counts = intOf(row.subscribeCounts);
  return {
    id,
    message: textOf(row.message) ?? "",
    rawMessage: textOf(row.rawMessage) ?? textOf(row.message) ?? "",
    audience: parseAudience(row.type),
    kind: parseKind(row, discountPercent, price),
    price,
    discountPercent,
    subscribeDays: intOf(row.subscribeDays),
    subscribeCounts: counts,
    claimsCount: claims != null && claims >= 0 ? claims : null,
    canClaim: boolOf(row.canClaim),
    hasRelatedPromo: boolOf(row.hasRelatedPromo) === true,
    isFinished: boolOf(row.isFinished) === true,
    createdAt: isoOf(row.createdAt),
    finishedAt: isoOf(row.finishedAt),
  };
}

/** isFinished: solo si OF lo dice, o si finishedAt ya pasó y canClaim es false. No se inventa el resto. */
export function promotionIsFinished(promo: Pick<OfPromotion, "isFinished" | "finishedAt" | "canClaim">, nowMs = Date.now()): boolean {
  if (promo.isFinished) return true;
  if (promo.finishedAt) {
    const end = new Date(promo.finishedAt).getTime();
    if (!Number.isNaN(end) && end <= nowMs && promo.canClaim === false) return true;
  }
  return false;
}

export function parsePromotionsPage(body: unknown, offset: number): { items: OfPromotion[]; hasMore: boolean; nextOffset: number } {
  const row = asRecord(body);
  const source = row && Array.isArray(row.items) ? row.items : Array.isArray(body) ? body : [];
  const items: OfPromotion[] = [];
  const seen = new Set<string>();
  for (const entry of source) {
    const promo = parsePromotion(entry);
    if (!promo || seen.has(promo.id)) continue;
    seen.add(promo.id);
    items.push(promo);
  }
  const hasMore = row && typeof row.hasMore === "boolean" ? row.hasMore : items.length > 0;
  return { items, hasMore, nextOffset: offset + items.length };
}

export function parseClaimer(value: unknown): PromoClaimer | null {
  const row = asRecord(value);
  if (!row) return null;
  const fanKey = idOf(row.id) ?? (typeof row.id === "string" && row.id.trim() ? row.id.trim() : null);
  if (!fanKey) return null;
  const sub = asRecord(row.subscribedOnData) ?? asRecord(row.subscription);
  return {
    fanKey,
    name: textOf(row.name) ?? textOf(row.displayName),
    handle: textOf(row.username),
    price: moneyOf(sub?.price),
    regularPrice: moneyOf(sub?.regularPrice),
    totalSpend: moneyOf(sub?.totalSumm) ?? moneyOf(asRecord(row.spending)?.total),
    subscribedAt: isoOf(sub?.subscribeAt) ?? isoOf(sub?.subscribedAt),
  };
}

export function parseClaimersPage(body: unknown): { list: PromoClaimer[]; hasMore: boolean } {
  const row = asRecord(body);
  const source = row && Array.isArray(row.list) ? row.list : Array.isArray(body) ? body : [];
  const list: PromoClaimer[] = [];
  const seen = new Set<string>();
  for (const entry of source) {
    const fan = parseClaimer(entry);
    if (!fan || seen.has(fan.fanKey)) continue;
    seen.add(fan.fanKey);
    list.push(fan);
  }
  const hasMore = row && typeof row.hasMore === "boolean" ? row.hasMore : false;
  return { list, hasMore };
}

export function sumClaimerRevenue(list: readonly PromoClaimer[]): { revenue: number | null; fansWithSpend: number } {
  let revenue = 0;
  let fansWithSpend = 0;
  let any = false;
  for (const fan of list) {
    if (fan.totalSpend == null) continue;
    any = true;
    revenue += fan.totalSpend;
    if (fan.totalSpend > 0) fansWithSpend += 1;
  }
  return { revenue: any ? revenue : null, fansWithSpend };
}

export const DISCOUNT_PERCENTS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65] as const;

export function validatePromoCreate(input: PromoCreateInput): { ok: true; body: Record<string, unknown> } | { ok: false; reason: string } {
  const audience = input.audience;
  if (audience !== "new" && audience !== "expired" && audience !== "new_and_expired") {
    return { ok: false, reason: "Elige si es para nuevos, caducados o ambos." };
  }
  const message = input.message.trim();
  if (message.length > 500) return { ok: false, reason: "El mensaje no puede pasar de 500 caracteres." };
  const offerLimit = input.offerLimit;
  if (!Number.isInteger(offerLimit) || offerLimit < 0 || offerLimit > 100) {
    return { ok: false, reason: "El límite de reclamos va de 0 (sin límite) a 100." };
  }
  const expirationDays = input.expirationDays;
  if (!Number.isInteger(expirationDays) || expirationDays < 0 || expirationDays > 30) {
    return { ok: false, reason: "La caducidad de la oferta va de 0 (sin fecha) a 30 días." };
  }
  if (input.kind === "free_trial") {
    const days = input.freeTrialDays ?? input.subscribeDays;
    if (!Number.isInteger(days) || days < 1 || days > 30) {
      return { ok: false, reason: "La prueba gratis dura entre 1 y 30 días." };
    }
    return {
      ok: true,
      body: {
        type: audience,
        discount: 100,
        subscribeCounts: offerLimit,
        subscribeDays: days,
        finishDays: expirationDays,
        freeTrialDays: days,
        message,
      },
    };
  }
  if (input.kind !== "discount") return { ok: false, reason: "Elige descuento o prueba gratis." };
  if (!(DISCOUNT_PERCENTS as readonly number[]).includes(input.discountPercent)) {
    return { ok: false, reason: "El descuento va del 5 % al 65 % en tramos de 5 %." };
  }
  if (!Number.isInteger(input.subscribeDays) || input.subscribeDays < 1 || input.subscribeDays > 30) {
    return { ok: false, reason: "La duración del descuento va de 1 a 30 días." };
  }
  return {
    ok: true,
    body: {
      type: audience,
      discount: input.discountPercent,
      subscribeCounts: offerLimit,
      subscribeDays: input.subscribeDays,
      finishDays: expirationDays,
      message,
    },
  };
}

export function parseCreatedPromotions(body: unknown): OfPromotion[] {
  if (Array.isArray(body)) return body.flatMap((item) => {
    const promo = parsePromotion(item);
    return promo ? [promo] : [];
  });
  const row = asRecord(body);
  if (!row) return [];
  if (Array.isArray(row.data)) return row.data.flatMap((item) => {
    const promo = parsePromotion(item);
    return promo ? [promo] : [];
  });
  if (Array.isArray(row.items)) return row.items.flatMap((item) => {
    const promo = parsePromotion(item);
    return promo ? [promo] : [];
  });
  const one = parsePromotion(body);
  return one ? [one] : [];
}
