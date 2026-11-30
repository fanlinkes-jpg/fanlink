import { evaluateCriteria, type ListCriteria } from "./fan-lists.ts";
import { FAN_SEGMENT_IDS, isNewFan, segmentDetail, segmentLabel, spendSegmentOf, type FanSegmentId, type SpendSegmentId } from "./fan-segments.ts";

/**
 * Listas inteligentes por creadora. Todo sale de lo ya sincronizado de OnlyFans.
 * Un fan sin el dato que pide la regla no entra y se cuenta aparte como «Sin datos»: no se inventa un cero.
 */
export const RECOVER_DEFAULT_DAYS = 14;
export const INACTIVE_DEFAULT_DAYS = 60;
export const RENEWAL_DEFAULT_DAYS = 7;
const DAY_MS = 86_400_000;

export type SmartFan = {
  fanKey: string;
  name: string | null;
  handle: string | null;
  nickname: string | null;
  status: "active" | "expired";
  spentCents: number | null;
  subscribedAt: string | null;
  renewAuto: boolean | null;
  expiresAt: string | null;
  /** Último mensaje escrito por el fan. */
  lastFanMessageAt: string | null;
  /** Última compra: mensaje de pago, propina, post o stream. No cuenta la suscripción. */
  lastPurchaseAt: string | null;
  /** Último cobro de suscripción o renovación. */
  lastRenewalAt: string | null;
  /** Propinas y PPV de toda la vida que OnlyFans da en la ficha del fan (neto). Null si el fan no tiene ficha leída. */
  tipsCents?: number | null;
  ppvCents?: number | null;
  /** Compras de toda la vida (propinas + mensajes de pago + posts, neto) según el desglose de OnlyFans. 0: solo ha pagado suscripción. Null: sin desglose. */
  purchasesCents?: number | null;
  /** Lo pagado en suscripciones según el desglose de OnlyFans (neto). Null: sin desglose. */
  subscribesCents?: number | null;
  /** Listas de OnlyFans en las que está el fan (following, rebill_on, rebill_off). */
  ofLists?: ReadonlySet<string>;
};

export type SmartGroupId = FanSegmentId | "recuperar" | "inactivos" | "riesgo";

export const SMART_GROUPS: ReadonlyArray<{ id: SmartGroupId; label: string; detail: string }> = [
  ...FAN_SEGMENT_IDS.map((id) => ({ id, label: segmentLabel(id), detail: segmentDetail(id) })),
  { id: "recuperar", label: "A recuperar", detail: "Whale y Top spender sin comprar ni escribir en los últimos N días" },
  { id: "inactivos", label: "Inactivos", detail: "60 días o más sin mensajes, compras ni renovaciones" },
  { id: "riesgo", label: "Renovación en riesgo", detail: "Renovación automática desactivada o a punto de caducar" },
];

export function isSmartGroupId(value: unknown): value is SmartGroupId {
  return typeof value === "string" && SMART_GROUPS.some((group) => group.id === value);
}

export type SmartOptions = {
  now: Date;
  recoverDays?: number;
  inactiveDays?: number;
  renewalDays?: number;
  /** Solo fans con suscripción activa. */
  onlyActive?: boolean;
  /** Listas de fans (criterios) por id, para los grupos «list:<id>» de los masivos. */
  lists?: ReadonlyMap<string, ListCriteria>;
  /** Primer movimiento sincronizado de la creadora. Antes de esa fecha no se sabe si el fan pagó. Null: sin movimientos. */
  paymentsSinceMs?: number | null;
  /** Listas de OnlyFans leídas hasta el final (active, expired, following, rebill_on, rebill_off). Si se pasa, un criterio que depende de una lista no leída es «Sin datos». */
  syncedLists?: ReadonlySet<string>;
};

export type GroupResult = { fans: SmartFan[]; sinDatos: number };

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
}

/** Último contacto conocido. Null si no hay ni mensaje ni compra (ni renovación, si cuenta). */
export function lastInteractionMs(fan: SmartFan, withRenewal: boolean): number | null {
  const times = [ms(fan.lastFanMessageAt), ms(fan.lastPurchaseAt), withRenewal ? ms(fan.lastRenewalAt) : null].filter((time): time is number => time != null);
  return times.length ? Math.max(...times) : null;
}

export function daysSince(at: number | null, now: Date): number | null {
  return at == null ? null : Math.floor((now.getTime() - at) / DAY_MS);
}

export type RuleState = "si" | "no" | "sin-datos";

/** A recuperar: Whale o Top spender (más de 100 $) con N días o más sin comprar ni escribir. */
export function recoverState(fan: SmartFan, opts: SmartOptions): RuleState {
  const tier = spendSegmentOf(fan.spentCents);
  if (tier == null) return "sin-datos";
  if (tier !== "whale" && tier !== "top") return "no";
  const days = daysSince(lastInteractionMs(fan, false), opts.now);
  if (days == null) return "sin-datos";
  return days >= (opts.recoverDays ?? RECOVER_DEFAULT_DAYS) ? "si" : "no";
}

/** Inactivos: N días (60) o más sin mensajes, compras ni renovaciones. */
export function inactiveState(fan: SmartFan, opts: SmartOptions): RuleState {
  const days = daysSince(lastInteractionMs(fan, true), opts.now);
  if (days == null) return "sin-datos";
  return days >= (opts.inactiveDays ?? INACTIVE_DEFAULT_DAYS) ? "si" : "no";
}

/** Renovación en riesgo: activo y con renovación automática desactivada o que caduca en N días. Solo si OnlyFans da el dato. */
export function renewalRiskState(fan: SmartFan, opts: SmartOptions): RuleState {
  if (fan.status !== "active") return "no";
  const limit = opts.now.getTime() + (opts.renewalDays ?? RENEWAL_DEFAULT_DAYS) * DAY_MS;
  const expires = ms(fan.expiresAt);
  if (fan.renewAuto === false) return "si";
  if (expires != null && expires >= opts.now.getTime() && expires <= limit && fan.renewAuto !== true) return "si";
  if (fan.renewAuto == null && expires == null) return "sin-datos";
  return "no";
}

/** Grupo de un masivo: uno de los clásicos o una lista de fans (`list:<id>`). */
export type MassGroupId = SmartGroupId | `list:${string}`;

export function isListGroup(value: string): value is `list:${string}` {
  return value.startsWith("list:") && value.length > 5;
}

function stateOf(fan: SmartFan, group: MassGroupId, opts: SmartOptions): RuleState {
  if (isListGroup(group)) {
    const criteria = opts.lists?.get(group.slice(5));
    return criteria ? evaluateCriteria(fan, criteria, opts) : "sin-datos";
  }
  switch (group) {
    case "recuperar":
      return recoverState(fan, opts);
    case "inactivos":
      return inactiveState(fan, opts);
    case "riesgo":
      return renewalRiskState(fan, opts);
    case "new":
      return fan.subscribedAt ? (isNewFan(fan.subscribedAt, opts.now) ? "si" : "no") : "sin-datos";
    default: {
      const tier = spendSegmentOf(fan.spentCents);
      if (tier == null) return "sin-datos";
      return tier === group ? "si" : "no";
    }
  }
}

/** Fans de un grupo en una creadora. El llamador pasa solo los fans de esa creadora: nunca se mezclan. */
export function fansInGroup(fans: readonly SmartFan[], group: MassGroupId, opts: SmartOptions): GroupResult {
  const out: SmartFan[] = [];
  let sinDatos = 0;
  for (const fan of fans) {
    if (opts.onlyActive && fan.status !== "active") continue;
    const state = stateOf(fan, group, opts);
    if (state === "si") out.push(fan);
    else if (state === "sin-datos") sinDatos += 1;
  }
  return { fans: out, sinDatos };
}

/** Unión de varios grupos, cada fan una sola vez. Sin grupos no hay audiencia. */
export function audienceOf(fans: readonly SmartFan[], groups: readonly MassGroupId[], opts: SmartOptions): SmartFan[] {
  const keys = new Set<string>();
  for (const group of groups) for (const fan of fansInGroup(fans, group, opts).fans) keys.add(fan.fanKey);
  return fans.filter((fan) => keys.has(fan.fanKey));
}

export type PriceTier = SpendSegmentId | "sin-gasto";

/** Tramo de precio de un fan: su tramo de gasto, o «sin-gasto» si OnlyFans no dio el gasto. */
export function priceTierOf(fan: Pick<SmartFan, "spentCents">): PriceTier {
  return spendSegmentOf(fan.spentCents) ?? "sin-gasto";
}

export function countGroups(fans: readonly SmartFan[], opts: SmartOptions): Record<SmartGroupId, { count: number; sinDatos: number }> {
  const out = {} as Record<SmartGroupId, { count: number; sinDatos: number }>;
  for (const group of SMART_GROUPS) {
    const result = fansInGroup(fans, group.id, opts);
    out[group.id] = { count: result.fans.length, sinDatos: result.sinDatos };
  }
  return out;
}
