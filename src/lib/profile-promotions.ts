import type { OfPromotion, PromoAudience, PromoKind } from "./profile-promotions-model.ts";
import { promotionIsFinished } from "./profile-promotions-model.ts";

export type { OfPromotion, PromoAudience, PromoKind, PromoClaimer, PromoCreateInput } from "./profile-promotions-model.ts";
export { DISCOUNT_PERCENTS, promotionIsFinished, validatePromoCreate } from "./profile-promotions-model.ts";

const MADRID = "Europe/Madrid";

export function formatPromoMoney(amount: number | null | undefined): string | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPromoDate(iso: string | null | undefined, now?: Date): string {
  if (!iso) return "Sin datos";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Sin datos";
  return date.toLocaleString("es-ES", { timeZone: MADRID, dateStyle: "short", timeStyle: "short" });
}

export function formatPromoDateOnly(iso: string | null | undefined): string {
  if (!iso) return "Sin datos";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Sin datos";
  return date.toLocaleDateString("es-ES", { timeZone: MADRID, day: "2-digit", month: "short", year: "numeric" });
}

export function audienceLabel(audience: PromoAudience | "unknown"): string {
  if (audience === "new") return "nuevos";
  if (audience === "expired") return "caducados";
  if (audience === "all") return "caducados/nuevos";
  return "";
}

/** Texto del tipo, solo con lo que trajo OnlyFans. Nunca se inventa el % ni los días. */
export function promoTypeLabel(promo: Pick<OfPromotion, "kind" | "discountPercent" | "subscribeDays" | "price">): string {
  const days = promo.subscribeDays != null && promo.subscribeDays > 0 ? `${promo.subscribeDays} días` : null;
  if (promo.kind === "free_trial") {
    return days ? `Prueba gratis · ${days}` : "Prueba gratis";
  }
  if (promo.kind === "discount" || promo.discountPercent != null || promo.price != null) {
    const parts = ["Descuento"];
    if (promo.discountPercent != null) parts.push(`${promo.discountPercent}%`);
    if (days) parts.push(`en suscripción de ${days}`);
    else if (promo.price != null) parts.push(formatPromoMoney(promo.price)!);
    return parts.length > 1 ? parts[0] + " — " + parts.slice(1).join(" ") : "Descuento";
  }
  return "Promoción";
}

export function claimsLabel(claims: number | null, limit: number | null): string {
  const used = claims == null ? "—" : String(claims);
  const cap = limit == null || limit === 0 ? "∞" : String(limit);
  return `${used}/${cap}`;
}

export function revenueLabel(input: { revenue: number | null; fans: number | null; canSee: boolean; loaded: boolean; partial?: boolean }): string {
  if (!input.canSee) return "Sin permiso";
  if (!input.loaded) return "Sin leer";
  if (input.revenue == null) return "Sin datos";
  const money = formatPromoMoney(input.revenue)!;
  const fans = input.fans == null ? "" : ` de ${input.fans} fan${input.fans === 1 ? "" : "s"}`;
  return `${money}${fans}${input.partial ? " (parcial)" : ""}`;
}

export function offerExpiryOptions(): Array<{ days: number; label: string }> {
  return [
    { days: 0, label: "Sin caducidad" },
    { days: 1, label: "1 día" },
    { days: 3, label: "3 días" },
    { days: 7, label: "7 días" },
    { days: 14, label: "14 días" },
    { days: 30, label: "30 días" },
  ];
}

export function durationOptions(): Array<{ days: number; label: string }> {
  return [
    { days: 1, label: "1 día" },
    { days: 3, label: "3 días" },
    { days: 7, label: "7 días" },
    { days: 14, label: "14 días" },
    { days: 30, label: "30 días" },
  ];
}

export function isPromoExpired(promo: Pick<OfPromotion, "isFinished" | "finishedAt" | "canClaim">, now = new Date()): boolean {
  return promotionIsFinished(promo, now.getTime());
}

export function withinLast365Days(iso: string | null, now = new Date()): boolean {
  if (!iso) return false;
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return false;
  return now.getTime() - at <= 365 * 24 * 60 * 60 * 1000 && at <= now.getTime() + 24 * 60 * 60 * 1000;
}
