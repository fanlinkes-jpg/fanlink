import { daysSince, lastInteractionMs, renewalRiskState, type RuleState, type SmartFan, type SmartOptions } from "./smart-lists.ts";
import { canAccessCreator, canOperateCreator, type TeamAccess } from "./access-policy.ts";

/**
 * Listas de fans por creadora: unas base ya creadas con criterios editables y otras propias.
 * Todo sale de los datos que el CRM ya leyó de OnlyFans. Un dato que falta no se inventa: el fan sale como «Sin datos».
 *
 * Unidad del gasto: la misma que enseña el CRM en la ficha, es decir el bruto (el neto de OnlyFans entre 0,8).
 * Los importes de los criterios van en céntimos de ese bruto.
 */
export type ListCriteria = {
  /** Gasto total mayor que. */
  spendOverCents?: number;
  /** Gasto total hasta (incluido). */
  spendUpToCents?: number;
  /** Antigüedad de la suscripción: al menos N días. */
  subAgeMinDays?: number;
  /** Antigüedad de la suscripción: como mucho N días. */
  subAgeMaxDays?: number;
  /** Días desde la última compra (PPV, propina, post o stream): al menos N. */
  sinceBuyMinDays?: number;
  /** Días desde la última compra: como mucho N. */
  sinceBuyMaxDays?: number;
  status?: "active" | "expired";
  /** Sin escribir ni comprar desde hace N días o más. */
  idleMinDays?: number;
  /** Renovación automática activa, desactivada, o en riesgo (desactivada o a punto de caducar en `renewalDays`). */
  renewal?: "on" | "off" | "risk";
  renewalDays?: number;
  /** Pagó algo (compra, propina o cobro de suscripción) en los últimos N días. */
  paidWithinDays?: number;
  /** Compró PPV alguna vez y nunca ha dado una propina (según el desglose de OnlyFans). */
  ppvNoTips?: boolean;
  /** Está en una lista real de OnlyFans: Following (Seguidos), Renew On o Renew Off. */
  ofList?: OfListId;
};

export const OF_LIST_IDS = ["following", "rebill_on", "rebill_off"] as const;
export type OfListId = (typeof OF_LIST_IDS)[number];
export const OF_LIST_LABELS: Record<OfListId, string> = { following: "Seguidos (Following)", rebill_on: "Renew On (renovación activada)", rebill_off: "Renew Off (renovación desactivada)" };

export type BaseKey =
  | "whale" | "top" | "spender" | "low" | "freeloader" | "nuevos" | "inactivos" | "recuperar" | "riesgo"
  | "renovacion-on" | "renovacion-off" | "fans" | "gasto-7d" | "ppv-sin-propinas" | "caducados-con-gasto" | "seguidos" | "caducados";

export type BaseListDef = { key: BaseKey; name: string; detail: string; criteria: ListCriteria };

const DOLLAR = 100;

/** Orden de las listas base. «Seguidos» (Following) no está: OnlyFans no deja leer esa lista por fan con fiabilidad. */
export const BASE_LISTS: readonly BaseListDef[] = [
  { key: "whale", name: "Whale", detail: "Gasto total de 201 $ o más", criteria: { spendOverCents: 200 * DOLLAR } },
  { key: "top", name: "Top spender", detail: "De 101 a 200 $", criteria: { spendOverCents: 100 * DOLLAR, spendUpToCents: 200 * DOLLAR } },
  { key: "spender", name: "Spender", detail: "De 51 a 100 $", criteria: { spendOverCents: 50 * DOLLAR, spendUpToCents: 100 * DOLLAR } },
  { key: "low", name: "Low spender", detail: "De 1 a 50 $", criteria: { spendOverCents: 0, spendUpToCents: 50 * DOLLAR } },
  { key: "freeloader", name: "Freeloader", detail: "0 $ gastados", criteria: { spendUpToCents: 0 } },
  { key: "nuevos", name: "Nuevos", detail: "Suscritos en el último mes", criteria: { subAgeMaxDays: 30 } },
  { key: "inactivos", name: "Inactivos", detail: "Han gastado antes y llevan más de 1 mes sin comprar", criteria: { spendOverCents: 0, sinceBuyMinDays: 30 } },
  { key: "recuperar", name: "A recuperar", detail: "Whale y Top spender sin comprar ni escribir en 14 días o más", criteria: { spendOverCents: 100 * DOLLAR, idleMinDays: 14 } },
  { key: "riesgo", name: "Renovación en riesgo", detail: "Renovación desactivada o suscripción que caduca en 7 días", criteria: { status: "active", renewal: "risk", renewalDays: 7 } },
  { key: "renovacion-on", name: "Con renovación activa", detail: "La lista Renew On de OnlyFans, tal cual", criteria: { ofList: "rebill_on" } },
  { key: "renovacion-off", name: "Sin renovación activa", detail: "La lista Renew Off de OnlyFans, tal cual", criteria: { ofList: "rebill_off" } },
  { key: "seguidos", name: "Seguidos", detail: "La lista Following de OnlyFans: fans que la creadora sigue, también los caducados", criteria: { ofList: "following" } },
  { key: "fans", name: "Fans", detail: "Todos los suscriptores con suscripción activa", criteria: { status: "active" } },
  { key: "caducados", name: "Caducados", detail: "Suscriptores caducados (la lista Expired de OnlyFans)", criteria: { status: "expired" } },
  { key: "gasto-7d", name: "Gastó en los últimos 7 días", detail: "Pagó algo (compra, propina o suscripción) en la última semana", criteria: { paidWithinDays: 7 } },
  { key: "ppv-sin-propinas", name: "Compra PPV pero no da propinas", detail: "Ha comprado PPV y nunca ha dado una propina", criteria: { ppvNoTips: true } },
  { key: "caducados-con-gasto", name: "Caducados con gasto", detail: "Suscripción caducada y gasto mayor que 0", criteria: { status: "expired", spendOverCents: 0 } },
];

/**
 * Criterios por defecto antiguos de una lista base. Si la lista de una creadora sigue exactamente con uno de estos
 * (nadie la editó), se pasa sola al valor por defecto nuevo. Si alguien la editó, se respeta.
 */
export const LEGACY_BASE_CRITERIA: Partial<Record<BaseKey, ListCriteria[]>> = {
  freeloader: [{ spendUpToCents: 0, subAgeMinDays: 30 }],
};

export function baseDef(key: string | null | undefined): BaseListDef | null {
  return BASE_LISTS.find((item) => item.key === key) ?? null;
}

export function baseListId(creatorId: string, key: BaseKey): string {
  return `${creatorId}:${key}`;
}

/** Campos numéricos que se pueden editar en una lista base: los que tiene en sus valores por defecto. */
export const NUMERIC_FIELDS = [
  "spendOverCents", "spendUpToCents", "subAgeMinDays", "subAgeMaxDays", "sinceBuyMinDays", "sinceBuyMaxDays", "idleMinDays", "renewalDays", "paidWithinDays",
] as const;
export type NumericField = (typeof NUMERIC_FIELDS)[number];

export function editableFields(key: BaseKey): NumericField[] {
  const def = baseDef(key);
  return def ? NUMERIC_FIELDS.filter((field) => def.criteria[field] !== undefined) : [];
}

export const FIELD_LABELS: Record<NumericField, { label: string; unit: "$" | "días" }> = {
  spendOverCents: { label: "Gasto total mayor que", unit: "$" },
  spendUpToCents: { label: "Gasto total hasta (incluido)", unit: "$" },
  subAgeMinDays: { label: "Suscrito desde hace al menos", unit: "días" },
  subAgeMaxDays: { label: "Suscrito desde hace como mucho", unit: "días" },
  sinceBuyMinDays: { label: "Sin comprar desde hace al menos", unit: "días" },
  sinceBuyMaxDays: { label: "Compró hace como mucho", unit: "días" },
  idleMinDays: { label: "Sin escribir ni comprar desde hace al menos", unit: "días" },
  renewalDays: { label: "Caduca en menos de", unit: "días" },
  paidWithinDays: { label: "Pagó en los últimos", unit: "días" },
};

const MAX_DAYS = 3650;
const MAX_CENTS = 100_000_000;

export class CriteriaError extends Error {}

/** Limpia y valida criterios que llegan de fuera. Solo deja campos conocidos, con números enteros dentro de rango. */
export function parseCriteria(raw: unknown): ListCriteria {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: ListCriteria = {};
  for (const field of NUMERIC_FIELDS) {
    const value = source[field];
    if (value === undefined || value === null || value === "") continue;
    const n = Number(value);
    const cents = field.endsWith("Cents");
    if (!Number.isFinite(n) || n < 0 || Math.round(n) !== n) throw new CriteriaError(`${FIELD_LABELS[field].label}: pon un número entero válido.`);
    if (n > (cents ? MAX_CENTS : MAX_DAYS)) throw new CriteriaError(`${FIELD_LABELS[field].label}: el valor es demasiado grande.`);
    out[field] = n;
  }
  if (source.status === "active" || source.status === "expired") out.status = source.status;
  if (source.renewal === "on" || source.renewal === "off" || source.renewal === "risk") out.renewal = source.renewal;
  if (source.ppvNoTips === true) out.ppvNoTips = true;
  if ((OF_LIST_IDS as readonly unknown[]).includes(source.ofList)) out.ofList = source.ofList as OfListId;
  if (out.spendOverCents != null && out.spendUpToCents != null && out.spendUpToCents <= out.spendOverCents) {
    throw new CriteriaError("El gasto «hasta» tiene que ser mayor que el gasto «mayor que».");
  }
  if (out.subAgeMinDays != null && out.subAgeMaxDays != null && out.subAgeMaxDays < out.subAgeMinDays) {
    throw new CriteriaError("En la antigüedad, el máximo no puede ser menor que el mínimo.");
  }
  if (out.sinceBuyMinDays != null && out.sinceBuyMaxDays != null && out.sinceBuyMaxDays < out.sinceBuyMinDays) {
    throw new CriteriaError("En los días desde la última compra, el máximo no puede ser menor que el mínimo.");
  }
  return out;
}

export function hasAnyCriterion(criteria: ListCriteria): boolean {
  return Object.values(criteria).some((value) => value !== undefined);
}

const dollars = (cents: number) => `${(cents / 100).toLocaleString("es-ES", { maximumFractionDigits: 2 })} $`;

/** Los criterios en una frase en español, para la tarjeta de la lista. */
export function describeCriteria(c: ListCriteria): string {
  const parts: string[] = [];
  if (c.spendOverCents != null && c.spendUpToCents != null) parts.push(`gasto de más de ${dollars(c.spendOverCents)} hasta ${dollars(c.spendUpToCents)}`);
  else if (c.spendOverCents != null) parts.push(c.spendOverCents === 0 ? "gasto mayor que 0 $" : `gasto de más de ${dollars(c.spendOverCents)}`);
  else if (c.spendUpToCents != null) parts.push(c.spendUpToCents === 0 ? "0 $ gastados" : `gasto de hasta ${dollars(c.spendUpToCents)}`);
  if (c.subAgeMinDays != null && c.subAgeMaxDays != null) parts.push(`suscrito entre ${c.subAgeMinDays} y ${c.subAgeMaxDays} días`);
  else if (c.subAgeMinDays != null) parts.push(`suscrito hace ${c.subAgeMinDays} días o más`);
  else if (c.subAgeMaxDays != null) parts.push(`suscrito hace ${c.subAgeMaxDays} días o menos`);
  if (c.sinceBuyMinDays != null && c.sinceBuyMaxDays != null) parts.push(`última compra hace entre ${c.sinceBuyMinDays} y ${c.sinceBuyMaxDays} días`);
  else if (c.sinceBuyMinDays != null) parts.push(`sin comprar desde hace ${c.sinceBuyMinDays} días o más`);
  else if (c.sinceBuyMaxDays != null) parts.push(`compró hace ${c.sinceBuyMaxDays} días o menos`);
  if (c.idleMinDays != null) parts.push(`sin escribir ni comprar desde hace ${c.idleMinDays} días o más`);
  if (c.paidWithinDays != null) parts.push(`pagó en los últimos ${c.paidWithinDays} días`);
  if (c.status) parts.push(c.status === "active" ? "suscripción activa" : "suscripción caducada");
  if (c.renewal === "on") parts.push("renovación automática activada");
  if (c.renewal === "off") parts.push("renovación automática desactivada");
  if (c.renewal === "risk") parts.push(`renovación desactivada o caduca en ${c.renewalDays ?? 7} días`);
  if (c.ppvNoTips) parts.push("ha comprado PPV y nunca ha dado una propina");
  if (c.ofList) parts.push(`en la lista ${OF_LIST_LABELS[c.ofList]} de OnlyFans`);
  const text = parts.join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Sin criterios";
}

const DAY_MS = 86_400_000;

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
}

/** Unir los resultados de cada criterio: un «no» manda; si no, un «Sin datos» impide decir que sí. */
function join(states: RuleState[]): RuleState {
  if (states.includes("no")) return "no";
  if (states.includes("sin-datos")) return "sin-datos";
  return "si";
}

/** ¿Hay movimientos sincronizados desde antes de hace `days` días? Entonces una compra de esa ventana estaría registrada. */
function coveredFor(days: number, opts: Pick<SmartOptions, "now" | "paymentsSinceMs">): boolean {
  return opts.paymentsSinceMs != null && opts.paymentsSinceMs <= opts.now.getTime() - days * DAY_MS;
}

/** Decide si un fan cumple los criterios. Todos los criterios puestos se tienen que cumplir. */
export function evaluateCriteria(fan: SmartFan, c: ListCriteria, opts: Pick<SmartOptions, "now" | "paymentsSinceMs" | "syncedLists">): RuleState {
  const states: RuleState[] = [];
  const now = opts.now;
  const spent = fan.spentCents;
  const synced = (list: string) => opts.syncedLists === undefined || opts.syncedLists.has(list);
  if (c.status) {
    if (fan.status === c.status) states.push("si");
    // Activo: el estado que ya tiene el CRM vale (los activos se leen en cada lectura).
    else if (c.status === "active") states.push("no");
    // Caducado: un activo no lo es, pero mientras no se lean Caducados o Seguidos no se sabe cuántos caducados hay: «Sin datos», no 0.
    else states.push(synced("expired") || synced("following") ? "no" : "sin-datos");
  }
  if (c.ofList) states.push(!synced(c.ofList) ? "sin-datos" : fan.ofLists?.has(c.ofList) ? "si" : "no");
  if (c.spendOverCents != null) states.push(spent == null ? "sin-datos" : spent > c.spendOverCents ? "si" : "no");
  if (c.spendUpToCents != null) states.push(spent == null ? "sin-datos" : spent <= c.spendUpToCents ? "si" : "no");
  if (c.subAgeMinDays != null || c.subAgeMaxDays != null) {
    const age = daysSince(ms(fan.subscribedAt), now);
    if (age == null) states.push("sin-datos");
    else {
      if (c.subAgeMinDays != null) states.push(age >= c.subAgeMinDays ? "si" : "no");
      if (c.subAgeMaxDays != null) states.push(age <= c.subAgeMaxDays ? "si" : "no");
    }
  }
  if (c.sinceBuyMinDays != null || c.sinceBuyMaxDays != null) {
    const days = daysSince(ms(fan.lastPurchaseAt), now);
    if (days != null) {
      if (c.sinceBuyMinDays != null) states.push(days >= c.sinceBuyMinDays ? "si" : "no");
      if (c.sinceBuyMaxDays != null) states.push(days <= c.sinceBuyMaxDays ? "si" : "no");
    } else if (spent === 0 || fan.purchasesCents === 0) {
      // Nunca ha comprado (0 $, o según el desglose de OnlyFans todo su gasto es suscripción): no tiene «última compra».
      states.push("no");
    } else {
      if (c.sinceBuyMinDays != null) states.push(coveredFor(c.sinceBuyMinDays, opts) ? "si" : "sin-datos");
      if (c.sinceBuyMaxDays != null) states.push(coveredFor(c.sinceBuyMaxDays, opts) ? "no" : "sin-datos");
    }
  }
  if (c.idleMinDays != null) {
    const idle = daysSince(lastInteractionMs(fan, false), now);
    states.push(idle == null ? "sin-datos" : idle >= c.idleMinDays ? "si" : "no");
  }
  if (c.paidWithinDays != null) {
    const last = Math.max(ms(fan.lastPurchaseAt) ?? -Infinity, ms(fan.lastRenewalAt) ?? -Infinity);
    const subscribed = ms(fan.subscribedAt);
    const paidSub = (fan.subscribesCents ?? 0) > 0 || (fan.purchasesCents === 0 && (spent ?? 0) > 0);
    if (Number.isFinite(last)) states.push(daysSince(last, now)! <= c.paidWithinDays ? "si" : "no");
    else if (spent === 0) states.push("no");
    // Se suscribió (de pago) dentro de la ventana: pagó en ella aunque no haya movimiento sincronizado.
    else if (subscribed != null && paidSub && daysSince(subscribed, now)! <= c.paidWithinDays) states.push("si");
    // Sin compras según el desglose y suscripción gratis: no ha pagado nada.
    else if (fan.purchasesCents === 0 && fan.subscribesCents === 0) states.push("no");
    else states.push(coveredFor(c.paidWithinDays, opts) ? "no" : "sin-datos");
  }
  if (c.renewal) {
    if (c.renewal === "risk") states.push(renewalRiskState(fan, { now, renewalDays: c.renewalDays }));
    else if (fan.status !== "active") states.push("no");
    else if (fan.renewAuto == null) states.push("sin-datos");
    else states.push(fan.renewAuto === (c.renewal === "on") ? "si" : "no");
  }
  if (c.ppvNoTips) {
    if (fan.ppvCents == null || fan.tipsCents == null) states.push("sin-datos");
    else states.push(fan.ppvCents > 0 && fan.tipsCents === 0 ? "si" : "no");
  }
  return join(states);
}

export type ListResult = { fans: SmartFan[]; sinDatos: number };

export function fansInCriteria(fans: readonly SmartFan[], c: ListCriteria, opts: Pick<SmartOptions, "now" | "paymentsSinceMs" | "syncedLists">): ListResult {
  const out: SmartFan[] = [];
  let sinDatos = 0;
  for (const fan of fans) {
    const state = evaluateCriteria(fan, c, opts);
    if (state === "si") out.push(fan);
    else if (state === "sin-datos") sinDatos += 1;
  }
  return { fans: out, sinDatos };
}

/** Ver las listas de una creadora: la dueña, o quien la tenga asignada y pueda leer chats o campañas. */
export function canViewFanLists(access: TeamAccess | null, creatorId: string): boolean {
  if (!access || !canAccessCreator(access, creatorId)) return false;
  return access.role === "owner" || access.perms.includes("mensajes") || access.perms.includes("campanas");
}

/** Crear, editar y borrar listas: la dueña o quien tenga el permiso de campañas en esa creadora. */
export function canEditFanLists(access: TeamAccess | null, creatorId: string): boolean {
  return canOperateCreator(access, creatorId, "campanas");
}
