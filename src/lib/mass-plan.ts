import { fillFanTokens } from "./fan-name.ts";
import { SPEND_SEGMENTS } from "./fan-segments.ts";
import { PPV_MAX_CENTS, PPV_MIN_CENTS, suggestForGroup, type PaidPpv, type PpvSuggestion } from "./ppv-suggest.ts";
import { audienceOf, priceTierOf, type PriceTier, type SmartFan, type SmartGroupId, type SmartOptions } from "./smart-lists.ts";

export type MassMode = "general" | "online";

export const TIER_ORDER: readonly PriceTier[] = [...SPEND_SEGMENTS.map((segment) => segment.id), "sin-gasto"];

export function tierLabel(tier: PriceTier): string {
  if (tier === "sin-gasto") return "Sin datos de gasto";
  return SPEND_SEGMENTS.find((segment) => segment.id === tier)?.label ?? tier;
}

export type OnlineFanInput = { fanKey: string; name?: string | null; handle?: string | null; spentCents?: number | null };

export type MassPlanInput = {
  mode: MassMode;
  fans: readonly SmartFan[];
  paid: readonly PaidPpv[];
  groups: readonly SmartGroupId[];
  /** Todos los fans de la creadora (general) o todos los conectados (online), sin filtrar por grupo. */
  all?: boolean;
  options: SmartOptions;
  /** Solo en modo online: los fans conectados ahora, tal como los lee OnlyFans. */
  online?: readonly OnlineFanInput[];
  body: string;
};

export type TierPlan = { tier: PriceTier; label: string; count: number; suggestion: PpvSuggestion | null };

export type MassPlan = {
  recipients: SmartFan[];
  tiers: TierPlan[];
  samples: Array<{ label: string; text: string; missing: string[] }>;
  /** Fans conectados que el CRM no tiene sincronizados (solo online). */
  onlineUnknown: number;
};

function pseudoFan(item: OnlineFanInput): SmartFan {
  return {
    fanKey: item.fanKey, name: item.name ?? null, handle: item.handle ?? null, nickname: null, status: "active",
    spentCents: item.spentCents ?? null, subscribedAt: null, renewAuto: null, expiresAt: null,
    lastFanMessageAt: null, lastPurchaseAt: null, lastRenewalAt: null,
  };
}

/** Audiencia de un masivo, un precio sugerido por tramo de gasto con lo que de verdad pagaron y la vista previa. */
export function planMass(input: MassPlanInput): MassPlan {
  let pool: SmartFan[] = [...input.fans];
  let onlineUnknown = 0;
  let onlineKeys: Set<string> | null = null;
  if (input.mode === "online") {
    const known = new Set(pool.map((fan) => fan.fanKey));
    const online = input.online ?? [];
    onlineKeys = new Set(online.map((item) => item.fanKey));
    for (const item of online) {
      if (!known.has(item.fanKey)) {
        pool.push(pseudoFan(item));
        onlineUnknown += 1;
      }
    }
    // El gasto que trae OnlyFans en la lista de conectados rellena el del fan que aún no lo tiene.
    const spend = new Map(online.map((item) => [item.fanKey, item.spentCents ?? null]));
    pool = pool.map((fan) => (fan.spentCents == null && spend.get(fan.fanKey) != null ? { ...fan, spentCents: spend.get(fan.fanKey)! } : fan));
  }
  let recipients = input.all || (input.mode === "online" && input.groups.length === 0) ? pool : audienceOf(pool, input.groups, input.options);
  if (onlineKeys) recipients = recipients.filter((fan) => onlineKeys!.has(fan.fanKey));
  if (input.options.onlyActive) recipients = recipients.filter((fan) => fan.status === "active");

  const byTier = new Map<PriceTier, SmartFan[]>();
  for (const fan of recipients) {
    const tier = priceTierOf(fan);
    byTier.set(tier, [...(byTier.get(tier) ?? []), fan]);
  }
  const tiers: TierPlan[] = TIER_ORDER.flatMap((tier) => {
    const fans = byTier.get(tier);
    if (!fans?.length) return [];
    // El sugerido sale de lo que pagaron los fans del tramo, no solo los que reciben este masivo.
    const tierKeys = new Set(input.fans.filter((fan) => priceTierOf(fan) === tier).map((fan) => fan.fanKey));
    return [{ tier, label: tierLabel(tier), count: fans.length, suggestion: tier === "sin-gasto" ? null : suggestForGroup(input.paid, tierKeys) }];
  });

  const samples = recipients.slice(0, 3).map((fan) => {
    const filled = fillFanTokens(input.body, fan);
    return { label: fan.nickname?.trim() || fan.name?.trim() || fan.handle?.trim() || fan.fanKey, text: filled.text, missing: filled.missing };
  });
  return { recipients, tiers, samples, onlineUnknown };
}

export type PriceCheck = { ok: true; prices: Partial<Record<PriceTier, number | null>> } | { ok: false; reason: string };

/** Precio por tramo: vacío es gratis; si hay precio, entero de céntimos entre 3 y 200 $. */
export function checkTierPrices(raw: Record<string, unknown>): PriceCheck {
  const prices: Partial<Record<PriceTier, number | null>> = {};
  for (const [tier, value] of Object.entries(raw)) {
    if (!(TIER_ORDER as readonly string[]).includes(tier)) return { ok: false, reason: "Tramo de precio no válido." };
    if (value == null || value === "") {
      prices[tier as PriceTier] = null;
      continue;
    }
    const cents = Number(value);
    if (!Number.isInteger(cents) || cents < PPV_MIN_CENTS || cents > PPV_MAX_CENTS) {
      return { ok: false, reason: "Un PPV va de 3 a 200 $." };
    }
    prices[tier as PriceTier] = cents;
  }
  return { ok: true, prices };
}
