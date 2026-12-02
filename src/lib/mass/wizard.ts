/**
 * Masivos: masivo general y masivo prioritario (diseño cerrado con el dueño, copiado de Infloww).
 * - General: Enviar a (listas incluir/excluir, gasto total y propinas) y un solo mensaje (texto, precio, medios, PPV, etiquetas).
 * - Prioritario: lo mismo + filtro online, exclusiones (meses, suscripción activa, límite por fan), colección de varios
 *   mensajes, desenvío automático y «parar la secuencia si el fan responde».
 * - Mejoras aprobadas: no pisar a quien recibió un automático hace poco, excluir a quien ya compró ese PPV,
 *   precio por tipo de fan (cluster de gasto) y resultados por masivo.
 * Cálculo puro sobre fans ya sincronizados: no abre red, no firma y no envía. Un fan sin el dato que pide un filtro
 * no entra y se cuenta como «Sin datos»: no se supone un cero. Lo que viene de Infloww está SIN PROBAR CONTRA ONLYFANS.
 */
import { tierLabel, TIER_ORDER } from "../mass-plan.ts";
import { PPV_MAX_CENTS, PPV_MIN_CENTS } from "../ppv-suggest.ts";
import { audienceOf, priceTierOf, type MassGroupId, type PriceTier, type SmartFan, type SmartOptions } from "../smart-lists.ts";

const HOUR_MS = 3_600_000;
const MONTH_MS = 30.4375 * 86_400_000;

export type MassKind = "general" | "prioritario";
export const MASS_KIND_LABELS: Record<MassKind, string> = { general: "Masivo general", prioritario: "Masivo prioritario" };

/** Límites que enseña Infloww para el prioritario. Dato de Infloww, SIN PROBAR CONTRA ONLYFANS. */
export const PRIORITY_MAX_FANS = 5000;
export const PRIORITY_HOURLY_CAP = 700;
export const PRIORITY_LIMITS_NOTE =
  "Cada masivo prioritario llega como máximo a 5.000 fans, y cada creadora puede mandar hasta 700 mensajes por hora a las bandejas prioritarias. Dato de Infloww, sin probar contra OnlyFans.";
export const SWITCH_TO_GENERAL_WARNING =
  "Al pasar a masivo general se quitan el filtro online, las exclusiones del prioritario, los mensajes 2 y siguientes de la colección y el desenvío automático. ¿Seguro?";

/** Colección del prioritario: como mucho estos mensajes. */
export const MAX_MESSAGES = 5;
export const MAX_MEDIA = 12;
export const MAX_TAGS = 10;

export type MassRange = { min: number | null; max: number | null };
export const OPEN_RANGE: MassRange = { min: null, max: null };

/** Lista de OnlyFans sincronizada: `of:<list_key>` (fans, following, rebill_on, rebill_off…). */
export type OfListGroup = `of:${string}`;
export type MassListId = MassGroupId | OfListGroup;

export function isOfListGroup(value: string): value is OfListGroup {
  return value.startsWith("of:") && value.length > 3;
}

export type MassAudienceRule = {
  /** Listas que suman: listas de OnlyFans (`of:`), listas propias (`list:`) o grupos inteligentes. */
  include: MassListId[];
  /** Todos los fans de la creadora, sin lista. */
  all: boolean;
  /** Listas que restan. Se aplican después de incluir. */
  exclude: MassListId[];
  /** Gasto total que enseña el CRM, en céntimos. */
  spendCents: MassRange;
  /** Propinas de toda la vida según el desglose de OnlyFans, en céntimos (neto). */
  tipsCents: MassRange;
  /** Solo prioritario. Meses desde la suscripción (subscribedAt). */
  months: MassRange;
  /** Solo prioritario. «solo-online»: solo conectados; «sin-online»: quita a los conectados. */
  online: "todos" | "solo-online" | "sin-online";
  /** Solo prioritario. */
  onlyActive: boolean;
};

export type MassSchedule = { mode: "inmediato" } | { mode: "fecha"; at: string | null };

export type MassLimits = {
  /** Masivos como mucho por fan dentro de la ventana. */
  maxPerFan: number;
  windowHours: number;
  /** Horas mínimas desde el último masivo que recibió el fan. 0: sin enfriamiento. */
  cooldownHours: number;
};

export const DEFAULT_LIMITS: MassLimits = { maxPerFan: 1, windowHours: 24, cooldownHours: 12 };

/** Un mensaje del masivo. El general lleva uno; el prioritario, una colección. */
export type MassPiece = {
  body: string;
  /** Medios de la bóveda que van en el mensaje. */
  vaultIds: string[];
  /** De esos, los que van bloqueados como PPV. El resto va gratis (vista previa). */
  ppvVaultIds: string[];
  /** Precio por tipo de fan (cluster de gasto). Sin clave o null: ese cluster lo recibe gratis. */
  prices: Partial<Record<PriceTier, number | null>>;
  /** Minutos tras el mensaje anterior. El primero sale a la hora del masivo (0). */
  delayMinutes: number;
};

export type MassUnsend = { enabled: boolean; hours: number; minutes: number };

export type MassWizard = {
  kind: MassKind;
  name: string;
  messages: MassPiece[];
  /** Creadoras de la agencia que se etiquetan (ids del CRM). SIN PROBAR CONTRA ONLYFANS. */
  tagCreatorIds: string[];
  audience: MassAudienceRule;
  schedule: MassSchedule;
  limits: MassLimits;
  /** Solo prioritario: retirar mensajes gratis y PPV sin comprar pasado este tiempo. */
  unsend: MassUnsend;
  /** Solo prioritario: si el fan responde, no se le mandan los mensajes que quedan. Marcado por defecto. */
  stopOnReply: boolean;
  /** Mejora 1: saltar a quien recibió un automático en las últimas X horas. 0: apagado. */
  skipAfterAutoHours: number;
  /** Mejora 2: quitar a quien ya compró alguno de los PPV de este masivo. */
  excludeBoughtPpv: boolean;
};

export function emptyPiece(): MassPiece {
  return { body: "", vaultIds: [], ppvVaultIds: [], prices: {}, delayMinutes: 0 };
}

export function emptyWizard(kind: MassKind = "general"): MassWizard {
  return {
    kind,
    name: "",
    messages: [{ ...emptyPiece(), body: "Hola {name}" }],
    tagCreatorIds: [],
    audience: { include: [], all: false, exclude: [], spendCents: OPEN_RANGE, tipsCents: OPEN_RANGE, months: OPEN_RANGE, online: "todos", onlyActive: false },
    schedule: { mode: "inmediato" },
    limits: { ...DEFAULT_LIMITS },
    unsend: { enabled: false, hours: 24, minutes: 0 },
    stopOnReply: true,
    skipAfterAutoHours: 6,
    excludeBoughtPpv: true,
  };
}

/** Pasar a general deja solo lo que tiene el general. Lo usa el aviso de confirmación y normalizeWizard. */
export function toGeneral(wizard: MassWizard): MassWizard {
  const first = wizard.messages[0] ?? emptyPiece();
  return {
    ...wizard,
    kind: "general",
    messages: [{ ...first, delayMinutes: 0 }],
    audience: { ...wizard.audience, months: OPEN_RANGE, online: "todos", onlyActive: false },
    limits: { ...DEFAULT_LIMITS },
    unsend: { ...wizard.unsend, enabled: false },
    stopOnReply: true,
  };
}

/** Lo que se pierde al pasar de prioritario a general. Vacío: no hace falta aviso. */
export function lostOnGeneral(wizard: MassWizard): string[] {
  if (wizard.kind !== "prioritario") return [];
  const a = wizard.audience;
  const out: string[] = [];
  if (wizard.messages.length > 1) out.push(wizard.messages.length === 2 ? "1 mensaje de la colección" : `${wizard.messages.length - 1} mensajes de la colección`);
  if (a.online !== "todos") out.push("el filtro online");
  if (a.months.min != null || a.months.max != null || a.onlyActive) out.push("las exclusiones del prioritario");
  if (wizard.unsend.enabled) out.push("el desenvío automático");
  return out;
}

export type AudienceContext = {
  options: SmartOptions;
  /** Fans conectados ahora. Null: no se ha leído (con un filtro online no hay audiencia). */
  onlineKeys: ReadonlySet<string> | null;
  /** Masivos que ya recibió cada fan (ms). Solo lo que registró el CRM. */
  history: ReadonlyMap<string, readonly number[]>;
  /** Automáticos que recibió cada fan (ms). Hoy no hay motor de automáticos: queda vacío. */
  autoHistory: ReadonlyMap<string, readonly number[]>;
  /** Medios de la bóveda que compró cada fan (of_vault_fan_send.purchased = true). Null: no se ha leído. */
  bought: ReadonlyMap<string, ReadonlySet<string>> | null;
};

export type AudienceDrop = {
  excluded: number;
  online: number;
  sinDatosGasto: number;
  sinDatosPropinas: number;
  sinDatosMeses: number;
   fueraDeRango: number;
  porLimite: number;
  porEnfriamiento: number;
  porAutomatico: number;
  yaCompro: number;
};

export const EMPTY_DROPS: AudienceDrop = {
  excluded: 0, online: 0, sinDatosGasto: 0, sinDatosPropinas: 0, sinDatosMeses: 0, fueraDeRango: 0, porLimite: 0, porEnfriamiento: 0, porAutomatico: 0, yaCompro: 0,
};

export type MassCluster = { tier: PriceTier; label: string; count: number };

export type MassAudience = {
  recipients: SmartFan[];
  clusters: MassCluster[];
  drops: AudienceDrop;
  /** Falta un dato para calcular: la audiencia no se da por buena. */
  missing: string[];
};

type RangeCheck = "si" | "no" | "sin-datos";

function isOpen(range: MassRange): boolean {
  return range.min == null && range.max == null;
}

function inRange(value: number | null | undefined, range: MassRange): RangeCheck {
  if (isOpen(range)) return "si";
  if (value == null || !Number.isFinite(value)) return "sin-datos";
  if (range.min != null && value < range.min) return "no";
  if (range.max != null && value > range.max) return "no";
  return "si";
}

export function monthsSubscribed(fan: Pick<SmartFan, "subscribedAt">, now: Date): number | null {
  if (!fan.subscribedAt) return null;
  const at = Date.parse(fan.subscribedAt);
  if (!Number.isFinite(at) || at > now.getTime()) return null;
  return Math.floor((now.getTime() - at) / MONTH_MS);
}

/** Por qué un fan no puede recibir otro masivo ahora: tope en la ventana o enfriamiento. */
export function limitBlock(times: readonly number[] | undefined, limits: MassLimits, nowMs: number): "limite" | "enfriamiento" | null {
  if (!times?.length) return null;
  const last = Math.max(...times);
  if (limits.cooldownHours > 0 && nowMs - last < limits.cooldownHours * HOUR_MS) return "enfriamiento";
  const inWindow = times.filter((at) => nowMs - at < limits.windowHours * HOUR_MS).length;
  if (inWindow >= limits.maxPerFan) return "limite";
  return null;
}

/** Medios PPV de todo el masivo (todas las piezas). */
export function ppvItemsOf(wizard: Pick<MassWizard, "messages">): string[] {
  return [...new Set(wizard.messages.flatMap((piece) => piece.ppvVaultIds))];
}

/**
 * Fans de las listas pedidas. Las listas de OnlyFans (`of:`) salen de of_list_member y solo valen si la última
 * lectura llegó hasta el final (syncedLists); si no, la lista es «sin datos» y no aporta a nadie.
 */
function fansOfLists(fans: readonly SmartFan[], ids: readonly MassListId[], options: SmartOptions, missing: string[] | null): SmartFan[] {
  const ofIds = ids.filter(isOfListGroup);
  const crmIds = ids.filter((id): id is MassGroupId => !isOfListGroup(id));
  const keys = new Set(audienceOf(fans, crmIds, options).map((fan) => fan.fanKey));
  for (const id of ofIds) {
    const key = id.slice(3);
    if (!options.syncedLists?.has(key)) {
      missing?.push(`La lista de OnlyFans «${key}» no se ha leído entera: sin datos.`);
      continue;
    }
    for (const fan of fans) if ((!options.onlyActive || fan.status === "active") && fan.ofLists?.has(key)) keys.add(fan.fanKey);
  }
  return fans.filter((fan) => keys.has(fan.fanKey));
}

/** Audiencia: incluye, resta exclusiones, aplica rangos, online, límite por fan y las dos mejoras de exclusión. */
export function computeAudience(fans: readonly SmartFan[], wizard: MassWizard, ctx: AudienceContext): MassAudience {
  const rule = wizard.audience;
  const priority = wizard.kind === "prioritario";
  const drops: AudienceDrop = { ...EMPTY_DROPS };
  const missing: string[] = [];
  const onlyActive = priority && rule.onlyActive;
  const options = { ...ctx.options, onlyActive };
  let pool: SmartFan[] = rule.all ? fans.filter((fan) => !onlyActive || fan.status === "active") : fansOfLists(fans, rule.include, options, missing);
  if (rule.exclude.length) {
    const unknown: string[] = [];
    const out = new Set(fansOfLists(fans, rule.exclude, { ...options, onlyActive: false }, unknown).map((fan) => fan.fanKey));
    // Excluir una lista que no se ha leído no se da por hecho: falta el dato.
    missing.push(...unknown);
    const before = pool.length;
    pool = pool.filter((fan) => !out.has(fan.fanKey));
    drops.excluded = before - pool.length;
  }
  const online = priority ? rule.online : "todos";
  if (online !== "todos") {
    if (!ctx.onlineKeys) {
      missing.push("Falta leer quién está en línea.");
      pool = [];
    } else {
      const before = pool.length;
      pool = pool.filter((fan) => ctx.onlineKeys!.has(fan.fanKey) === (online === "solo-online"));
      drops.online = before - pool.length;
    }
  }
  const ppv = ppvItemsOf(wizard);
  if (wizard.excludeBoughtPpv && ppv.length && !ctx.bought) missing.push("Falta leer quién compró ya esos PPV.");
  const nowMs = ctx.options.now.getTime();
  const months = priority ? rule.months : OPEN_RANGE;
  const limits = priority ? wizard.limits : DEFAULT_LIMITS;
  const recipients: SmartFan[] = [];
  for (const fan of pool) {
    const checks: Array<[RangeCheck, keyof AudienceDrop]> = [
      [inRange(fan.spentCents, rule.spendCents), "sinDatosGasto"],
      [inRange(fan.tipsCents ?? null, rule.tipsCents), "sinDatosPropinas"],
      [inRange(monthsSubscribed(fan, ctx.options.now), months), "sinDatosMeses"],
    ];
    const unknown = checks.find(([state]) => state === "sin-datos");
    if (unknown) {
      drops[unknown[1]] += 1;
      continue;
    }
    if (checks.some(([state]) => state === "no")) {
      drops.fueraDeRango += 1;
      continue;
    }
    if (wizard.skipAfterAutoHours > 0) {
      const autos = ctx.autoHistory.get(fan.fanKey);
      if (autos?.some((at) => nowMs - at < wizard.skipAfterAutoHours * HOUR_MS)) {
        drops.porAutomatico += 1;
        continue;
      }
    }
    if (wizard.excludeBoughtPpv && ppv.length && ctx.bought) {
      const bought = ctx.bought.get(fan.fanKey);
      if (bought && ppv.some((id) => bought.has(id))) {
        drops.yaCompro += 1;
        continue;
      }
    }
    const block = limitBlock(ctx.history.get(fan.fanKey), limits, nowMs);
    if (block === "limite") {
      drops.porLimite += 1;
      continue;
    }
    if (block === "enfriamiento") {
      drops.porEnfriamiento += 1;
      continue;
    }
    recipients.push(fan);
  }
  return { recipients, clusters: clustersOf(recipients), drops, missing: [...new Set(missing)] };
}

export function clustersOf(recipients: readonly SmartFan[]): MassCluster[] {
  const counts = new Map<PriceTier, number>();
  for (const fan of recipients) counts.set(priceTierOf(fan), (counts.get(priceTierOf(fan)) ?? 0) + 1);
  return TIER_ORDER.flatMap((tier) => (counts.get(tier) ? [{ tier, label: tierLabel(tier), count: counts.get(tier)! }] : []));
}

export type WizardStep = 1 | 2 | 3 | 4;
export const WIZARD_STEPS: ReadonlyArray<{ step: WizardStep; label: string }> = [
  { step: 1, label: "Enviar a" },
  { step: 2, label: "Mensaje" },
  { step: 3, label: "Opciones" },
  { step: 4, label: "Revisar" },
];

/** Lo que el asistente necesita de la audiencia: cuántos, por cluster, qué se quedó fuera y qué falta. */
export type AudienceSummary = { count: number; clusters: MassCluster[]; drops: AudienceDrop; missing: string[] };

export function summaryOf(audience: MassAudience): AudienceSummary {
  return { count: audience.recipients.length, clusters: audience.clusters, drops: audience.drops, missing: audience.missing };
}

export type StepContext = { now: Date; audience: AudienceSummary | null };

function rangeErrors(label: string, range: MassRange, max: number): string[] {
  const errors: string[] = [];
  for (const value of [range.min, range.max]) {
    if (value != null && (!Number.isFinite(value) || value < 0 || value > max)) errors.push(`${label}: valor fuera de rango.`);
  }
  if (range.min != null && range.max != null && range.min > range.max) errors.push(`${label}: el mínimo es mayor que el máximo.`);
  return [...new Set(errors)];
}

function intIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** Errores de un mensaje. `label` es «Mensaje 2» en una colección; vacío en un masivo de un solo mensaje. */
export function pieceErrors(piece: MassPiece, label: string, tiers: ReadonlySet<PriceTier> | null): string[] {
  const p = label ? `${label}: ` : "";
  const errors: string[] = [];
  if (!piece.body.trim() && piece.vaultIds.length === 0) errors.push(`${p}escribe el texto o añade un medio.`);
  if (piece.body.length > 2000) errors.push(`${p}el texto tiene más de 2000 caracteres.`);
  if (piece.vaultIds.length > MAX_MEDIA) errors.push(`${p}como mucho ${MAX_MEDIA} medios.`);
  if (piece.ppvVaultIds.some((id) => !piece.vaultIds.includes(id))) errors.push(`${p}un medio PPV tiene que estar en el mensaje.`);
  let priced = false;
  for (const [tier, cents] of Object.entries(piece.prices) as Array<[PriceTier, number | null | undefined]>) {
    if (!(TIER_ORDER as readonly string[]).includes(tier)) {
      errors.push(`${p}tipo de fan no válido.`);
      continue;
    }
    if (cents == null) continue;
    priced = true;
    if (!Number.isInteger(cents) || cents < PPV_MIN_CENTS || cents > PPV_MAX_CENTS) errors.push(`${p}${tierLabel(tier)}: un PPV va de 3 a 200 $.`);
    else if (cents % 100 !== 0) errors.push(`${p}${tierLabel(tier)}: el PPV va en dólares enteros.`);
    if (tiers && !tiers.has(tier)) errors.push(`${p}${tierLabel(tier)}: ese tipo de fan no está en la audiencia.`);
  }
  if (priced && piece.ppvVaultIds.length === 0) errors.push(`${p}un PPV necesita al menos un medio de la bóveda marcado como PPV.`);
  if (!priced && piece.ppvVaultIds.length > 0) errors.push(`${p}hay medios marcados como PPV sin precio.`);
  else if (piece.ppvVaultIds.length > 0 && tiers && tiers.size > 0) {
    const missing = [...tiers].filter((tier) => {
      const cents = piece.prices[tier];
      return cents == null || cents <= 0;
    });
    if (missing.length) errors.push(`${p}Falta el precio para ${joinEs(missing.map(tierLabel))}. Con medios de pago, todos los tipos de fan necesitan un precio (no se envía a 0 $).`);
  }
  return errors;
}

/** Errores de un paso. Revisar (4) junta los tres anteriores. */
export function validateStep(step: WizardStep, wizard: MassWizard, ctx: StepContext): string[] {
  if (step === 4) return [...new Set([1, 2, 3].flatMap((item) => validateStep(item as WizardStep, wizard, ctx)))];
  const errors: string[] = [];
  const priority = wizard.kind === "prioritario";
  if (step === 1) {
    const a = wizard.audience;
    if (!a.all && a.include.length === 0) errors.push("Elige al menos una lista o «Todos los fans».");
    if (a.include.some((id) => a.exclude.includes(id))) errors.push("Una lista no puede estar a la vez en incluir y excluir.");
    errors.push(...rangeErrors("Gasto", a.spendCents, 100_000_000), ...rangeErrors("Propinas", a.tipsCents, 100_000_000));
    if (priority) errors.push(...rangeErrors("Meses suscrito", a.months, 600));
    if (ctx.audience) {
      errors.push(...ctx.audience.missing);
      if (ctx.audience.missing.length === 0 && ctx.audience.count === 0) errors.push("Nadie cumple esa audiencia ahora.");
      if (priority && ctx.audience.count > PRIORITY_MAX_FANS) errors.push(`Un masivo prioritario llega como máximo a 5.000 fans (dato de Infloww, sin probar contra OnlyFans). Ahora son ${ctx.audience.count}.`);
    } else errors.push("Falta calcular la audiencia.");
  }
  if (step === 2) {
    if (!wizard.name.trim()) errors.push("Ponle un nombre al masivo.");
    if (wizard.name.trim().length > 80) errors.push("El nombre tiene más de 80 caracteres.");
    if (wizard.messages.length === 0) errors.push("Falta el mensaje.");
    if (!priority && wizard.messages.length > 1) errors.push("El masivo general lleva un solo mensaje.");
    if (wizard.messages.length > MAX_MESSAGES) errors.push(`Como mucho ${MAX_MESSAGES} mensajes en la colección.`);
    const tiers = ctx.audience ? new Set(ctx.audience.clusters.map((cluster) => cluster.tier)) : null;
    wizard.messages.forEach((piece, index) => {
      const label = wizard.messages.length > 1 ? `Mensaje ${index + 1}` : "";
      errors.push(...pieceErrors(piece, label, tiers));
      if (index > 0 && !intIn(piece.delayMinutes, 1, 10_080)) errors.push(`${label}: la espera va de 1 minuto a 7 días.`);
    });
    if (wizard.tagCreatorIds.length > MAX_TAGS) errors.push(`Como mucho ${MAX_TAGS} creadoras etiquetadas.`);
  }
  if (step === 3) {
    if (wizard.schedule.mode === "fecha") {
      const at = wizard.schedule.at ? Date.parse(wizard.schedule.at) : Number.NaN;
      if (!Number.isFinite(at)) errors.push("Elige fecha y hora.");
      else if (at <= ctx.now.getTime() + 60_000) errors.push("La hora programada tiene que ser futura.");
    }
    if (!intIn(wizard.skipAfterAutoHours, 0, 168)) errors.push("No pisar automáticos: de 0 a 168 horas.");
    if (priority) {
      const l = wizard.limits;
      if (!intIn(l.maxPerFan, 1, 10)) errors.push("Límite por fan: de 1 a 10 masivos.");
      if (!intIn(l.windowHours, 1, 168)) errors.push("Ventana del límite: de 1 a 168 horas.");
      if (!intIn(l.cooldownHours, 0, 168)) errors.push("Enfriamiento: de 0 a 168 horas.");
      const u = wizard.unsend;
      if (u.enabled) {
        if (!intIn(u.hours, 0, 720) || !intIn(u.minutes, 0, 59)) errors.push("Desenvío: horas de 0 a 720 y minutos de 0 a 59.");
        else if (u.hours * 60 + u.minutes < 1) errors.push("Desenvío: al menos 1 minuto.");
      }
    }
  }
  return errors;
}

export function hasPpv(wizard: Pick<MassWizard, "messages">): boolean {
  return wizard.messages.some((piece) => Object.values(piece.prices).some((cents) => cents != null));
}

function usd(cents: number): string {
  return `${Math.round(cents / 100)} $`;
}

function rangeText(range: MassRange, unit: (value: number) => string): string | null {
  if (range.min != null && range.max != null) return `entre ${unit(range.min)} y ${unit(range.max)}`;
  if (range.min != null) return `desde ${unit(range.min)}`;
  if (range.max != null) return `hasta ${unit(range.max)}`;
  return null;
}

function joinEs(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
}

export type SummaryContext = {
  audience: AudienceSummary | null;
  listLabel: (id: MassListId) => string;
  creatorLabel?: (id: string) => string;
  timeZone: string;
};

function pieceLine(piece: MassPiece, clusters: readonly MassCluster[]): string {
  const text = piece.body.trim();
  const media = piece.vaultIds.length ? ` con ${piece.vaultIds.length} ${piece.vaultIds.length === 1 ? "medio" : "medios"}${piece.ppvVaultIds.length ? ` (${piece.ppvVaultIds.length} PPV)` : ""}` : " sin medios";
  let line = `«${text.slice(0, 80)}${text.length > 80 ? "…" : ""}»${media}`;
  if (clusters.length) {
    const prices = clusters.map((cluster) => {
      const cents = piece.prices[cluster.tier];
      return `${cluster.label} (${cluster.count}) ${cents == null ? "gratis" : `PPV ${usd(cents)}`}`;
    });
    line += `. Precio: ${joinEs(prices)}`;
  }
  return line;
}

/** Resumen en lenguaje natural de lo que haría el masivo. Termina aclarando que guardar no envía. */
export function summarizeWizard(wizard: MassWizard, ctx: SummaryContext): string {
  const a = wizard.audience;
  const priority = wizard.kind === "prioritario";
  const parts: string[] = [`${MASS_KIND_LABELS[wizard.kind]}.`];
  const who = a.all ? "todos los fans" : `los fans de ${joinEs(a.include.map((id) => `«${ctx.listLabel(id)}»`))}`;
  const count = ctx.audience ? `${ctx.audience.count} ${ctx.audience.count === 1 ? "fan" : "fans"}` : "una audiencia sin calcular";
  let line = `Va a ${count}: ${who}`;
  if (a.exclude.length) line += `, sin ${joinEs(a.exclude.map((id) => `«${ctx.listLabel(id)}»`))}`;
  const monthUnit = (value: number) => `${value} ${value === 1 ? "mes" : "meses"}`;
  const filters = [
    rangeText(a.spendCents, usd) && `con un gasto ${rangeText(a.spendCents, usd)}`,
    rangeText(a.tipsCents, usd) && `con propinas ${rangeText(a.tipsCents, usd)}`,
    priority && rangeText(a.months, monthUnit) && `suscritos ${rangeText(a.months, monthUnit)}`,
    priority && a.online === "solo-online" ? "que estén en línea" : null,
    priority && a.online === "sin-online" ? "que no estén en línea" : null,
    priority && a.onlyActive ? "con la suscripción activa" : null,
  ].filter((item): item is string => Boolean(item));
  if (filters.length) line += `, ${joinEs(filters)}`;
  parts.push(`${line}.`);
  const clusters = ctx.audience?.clusters ?? [];
  if (wizard.messages.length === 1) parts.push(`Mensaje ${pieceLine(wizard.messages[0]!, clusters)}.`);
  else {
    wizard.messages.forEach((piece, index) => {
      const wait = index === 0 ? "" : ` (${piece.delayMinutes} min después)`;
      parts.push(`Mensaje ${index + 1}${wait}: ${pieceLine(piece, clusters)}.`);
    });
  }
  if (wizard.tagCreatorIds.length) parts.push(`Etiqueta a ${joinEs(wizard.tagCreatorIds.map((id) => ctx.creatorLabel?.(id) ?? id))}.`);
  if (wizard.schedule.mode === "inmediato") parts.push("Saldría en cuanto se lance.");
  else if (wizard.schedule.at && Number.isFinite(Date.parse(wizard.schedule.at))) {
    const when = new Intl.DateTimeFormat("es-ES", { timeZone: ctx.timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(wizard.schedule.at));
    parts.push(`Programado para el ${when} (${ctx.timeZone}).`);
  } else parts.push("Falta la fecha.");
  if (priority) {
    const l = wizard.limits;
    parts.push(`Como mucho ${l.maxPerFan} ${l.maxPerFan === 1 ? "masivo" : "masivos"} por fan cada ${l.windowHours} h${l.cooldownHours > 0 ? ` y ${l.cooldownHours} h de enfriamiento` : ""}.`);
    if (wizard.unsend.enabled) parts.push(`Retira lo gratis y los PPV sin comprar a las ${wizard.unsend.hours} h ${wizard.unsend.minutes} min.`);
    if (wizard.messages.length > 1) parts.push(wizard.stopOnReply ? "Si el fan responde, no recibe los mensajes que quedan." : "Sigue la secuencia aunque el fan responda.");
  }
  if (wizard.skipAfterAutoHours > 0) parts.push(`Se salta a quien recibió un automático en las últimas ${wizard.skipAfterAutoHours} h.`);
  if (wizard.excludeBoughtPpv && ppvItemsOf(wizard).length) parts.push("Quita a quien ya compró ese PPV.");
  if (ctx.audience) {
    const d = ctx.audience.drops;
    const out = [
      d.excluded && `${d.excluded} por exclusión`,
      d.online && `${d.online} por el filtro online`,
      d.fueraDeRango && `${d.fueraDeRango} fuera de rango`,
      d.sinDatosGasto + d.sinDatosPropinas + d.sinDatosMeses && `${d.sinDatosGasto + d.sinDatosPropinas + d.sinDatosMeses} sin datos`,
      d.porAutomatico && `${d.porAutomatico} por un automático reciente`,
      d.yaCompro && `${d.yaCompro} que ya compraron ese PPV`,
      d.porLimite && `${d.porLimite} por el límite`,
      d.porEnfriamiento && `${d.porEnfriamiento} por enfriamiento`,
    ].filter((item): item is string => Boolean(item));
    if (out.length) parts.push(`Se quedan fuera ${joinEs(out)}.`);
  }
  parts.push("Al guardar no se envía nada: queda como borrador o programado. Programado no sale solo a esa hora: hay que pulsar «Enviar ahora».");
  return parts.join(" ");
}

// ───────── Lista de mensajes ─────────

export type MassRowStatus = "borrador" | "programado" | "pausado" | "enviando" | "enviado" | "bloqueado" | "cancelado";
export const MASS_ROW_STATUS_LABELS: Record<MassRowStatus, string> = {
  borrador: "Borrador",
  /** Programado no sale solo a esa hora: hay que pulsar «Enviar ahora». */
  programado: "Programado (no sale solo)",
  pausado: "Pausado",
  enviando: "Enviando",
  enviado: "Enviado",
  bloqueado: "Bloqueado",
  cancelado: "Cancelado",
};

export type MassRow = {
  id: string;
  creatorId: string;
  name: string;
  body: string;
  /** Hora de envío programada o real. Null en un borrador inmediato. */
  sendAt: string | null;
  createdAt: string;
  senderName: string | null;
  attachments: number;
  /** PPV más bajo y más alto de los clusters. Null: gratis. */
  minPriceCents: number | null;
  maxPriceCents: number | null;
  status: MassRowStatus;
  kind: MassKind;
  priority: boolean;
  recipients: number;
  messages: number;
};

export type MassChip = "todos" | "generales" | "prioritarios" | "of";

export type MassListFilter = {
  chip: MassChip;
  search: string;
  status: MassRowStatus | "todos";
  sender: string | "todos";
  /** Dólares. */
  priceMin: number | null;
  priceMax: number | null;
  /** AAAA-MM-DD, en la zona indicada. */
  from: string | null;
  to: string | null;
};

export const EMPTY_FILTER: MassListFilter = { chip: "todos", search: "", status: "todos", sender: "todos", priceMin: null, priceMax: null, from: null, to: null };

function dayIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** Filtra la tabla. «Masivos de OF» no sale de aquí: esas filas no se leen todavía (ver MASIVOS_OF_PENDIENTE). */
export function filterMassRows(rows: readonly MassRow[], filter: MassListFilter, timeZone: string): MassRow[] {
  if (filter.chip === "of") return [];
  const q = filter.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.chip === "prioritarios" && row.kind !== "prioritario") return false;
    if (filter.chip === "generales" && row.kind !== "general") return false;
    if (q && !`${row.name} ${row.body}`.toLowerCase().includes(q)) return false;
    if (filter.status !== "todos" && row.status !== filter.status) return false;
    if (filter.sender !== "todos" && (row.senderName ?? "") !== filter.sender) return false;
    const low = row.minPriceCents == null ? 0 : row.minPriceCents / 100;
    const high = row.maxPriceCents == null ? 0 : row.maxPriceCents / 100;
    if (filter.priceMin != null && high < filter.priceMin) return false;
    if (filter.priceMax != null && low > filter.priceMax) return false;
    if (filter.from || filter.to) {
      const day = dayIn(row.sendAt ?? row.createdAt, timeZone);
      if (filter.from && day < filter.from) return false;
      if (filter.to && day > filter.to) return false;
    }
    return true;
  });
}

/** Los masivos hechos directamente en OnlyFans no se leen: no hay ruta comprobada en el repo. */
export const MASIVOS_OF_PENDIENTE = "SIN PROBAR CONTRA ONLYFANS: los masivos hechos en OnlyFans todavía no se leen en el CRM.";

// ───────── Seguimiento ─────────

/**
 * «enviando»: reservado por un lanzamiento justo antes del POST. «comprobar»: pudo salir (200 sin id, corte de red
 * o el proceso se cayó en «enviando»); no se reenvía solo, hay que mirarlo en OnlyFans.
 */
export type RecipientState = "pendiente" | "enviando" | "enviado" | "comprobar" | "fallido" | "omitido";
export const RECIPIENT_STATES: readonly RecipientState[] = ["pendiente", "enviando", "enviado", "comprobar", "fallido", "omitido"];
export type RunState = "listo" | "pausado" | "cancelado";

export type MassTracking = {
  total: number;
  enviados: number;
  pendientes: number;
  fallidos: number;
  omitidos: number;
  /** Reservados ahora mismo por un envío en curso. */
  enviando: number;
  /** Pudieron salir o no: hay que mirarlo en OnlyFans. Nunca se reenvían solos. */
  comprobar: number;
  /** Porcentaje entero de enviados sobre el total. Null sin destinatarios. */
  progress: number | null;
};

export function trackingOf(states: readonly RecipientState[]): MassTracking {
  const count = (state: RecipientState) => states.filter((item) => item === state).length;
  const enviados = count("enviado");
  return {
    total: states.length,
    enviados,
    pendientes: count("pendiente"),
    fallidos: count("fallido"),
    omitidos: count("omitido"),
    enviando: count("enviando"),
    comprobar: count("comprobar"),
    progress: states.length ? Math.floor((enviados * 100) / states.length) : null,
  };
}

/** Pausar o reanudar. Un masivo sin pendientes no se reanuda: no queda nada. */
export function nextRunState(current: RunState, action: "pausar" | "reanudar", pendientes: number): { ok: true; state: RunState } | { ok: false; reason: string } {
  if (current === "cancelado") return { ok: false, reason: "El masivo está cancelado." };
  if (action === "pausar") return current === "pausado" ? { ok: false, reason: "Ya está en pausa." } : { ok: true, state: "pausado" };
  if (current !== "pausado") return { ok: false, reason: "No está en pausa." };
  if (pendientes === 0) return { ok: false, reason: "No queda nadie pendiente." };
  return { ok: true, state: "listo" };
}

// ───────── Entrada del cliente ─────────

function num(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : Number.NaN;
}

function int(value: unknown, fallback: number): number {
  const n = num(value);
  return n == null ? fallback : n;
}

function range(value: unknown): MassRange {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return { min: num(raw.min), max: num(raw.max) };
}

function strings(input: unknown, max: number): string[] {
  return Array.isArray(input) ? [...new Set(input.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 200))].slice(0, max) : [];
}

function pricesOf(value: unknown): Partial<Record<PriceTier, number | null>> {
  const prices: Partial<Record<PriceTier, number | null>> = {};
  if (value && typeof value === "object") {
    for (const [tier, cents] of Object.entries(value as Record<string, unknown>)) {
      prices[tier as PriceTier] = cents == null || cents === "" ? null : Number(cents);
    }
  }
  return prices;
}

/** Rehace un mensaje que llega del navegador. Los PPV que no estén entre los medios se quedan y los marca validateStep. */
export function normalizePiece(value: unknown, index: number): MassPiece {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    body: typeof raw.body === "string" ? raw.body : "",
    vaultIds: strings(raw.vaultIds, MAX_MEDIA + 1),
    ppvVaultIds: strings(raw.ppvVaultIds, MAX_MEDIA + 1),
    prices: pricesOf(raw.prices),
    delayMinutes: index === 0 ? 0 : int(raw.delayMinutes, 60),
  };
}

/**
 * Rehace el asistente que llega del navegador con tipos seguros. Lo que no encaja queda vacío y lo marca validateStep.
 * Un masivo general sale siempre sin lo que es solo del prioritario (toGeneral).
 */
export function normalizeWizard(value: unknown): MassWizard {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const a = (raw.audience && typeof raw.audience === "object" ? raw.audience : {}) as Record<string, unknown>;
  const s = (raw.schedule && typeof raw.schedule === "object" ? raw.schedule : {}) as Record<string, unknown>;
  const l = (raw.limits && typeof raw.limits === "object" ? raw.limits : {}) as Record<string, unknown>;
  const u = (raw.unsend && typeof raw.unsend === "object" ? raw.unsend : {}) as Record<string, unknown>;
  const kind: MassKind = raw.kind === "prioritario" ? "prioritario" : "general";
  const messages = (Array.isArray(raw.messages) ? raw.messages : []).slice(0, MAX_MESSAGES + 1).map((piece, index) => normalizePiece(piece, index));
  const wizard: MassWizard = {
    kind,
    name: typeof raw.name === "string" ? raw.name : "",
    messages,
    tagCreatorIds: strings(raw.tagCreatorIds, MAX_TAGS + 1),
    audience: {
      include: strings(a.include, 200) as MassListId[],
      all: a.all === true,
      exclude: strings(a.exclude, 200) as MassListId[],
      spendCents: range(a.spendCents),
      tipsCents: range(a.tipsCents),
      months: range(a.months),
      online: a.online === "solo-online" || a.online === "sin-online" ? a.online : "todos",
      onlyActive: a.onlyActive === true,
    },
    schedule: s.mode === "fecha" ? { mode: "fecha", at: typeof s.at === "string" ? s.at : null } : { mode: "inmediato" },
    limits: {
      maxPerFan: int(l.maxPerFan, DEFAULT_LIMITS.maxPerFan),
      windowHours: int(l.windowHours, DEFAULT_LIMITS.windowHours),
      cooldownHours: int(l.cooldownHours, DEFAULT_LIMITS.cooldownHours),
    },
    unsend: { enabled: u.enabled === true, hours: int(u.hours, 24), minutes: int(u.minutes, 0) },
    stopOnReply: raw.stopOnReply !== false,
    skipAfterAutoHours: int(raw.skipAfterAutoHours, 6),
    excludeBoughtPpv: raw.excludeBoughtPpv !== false,
  };
  return kind === "general" && messages.length <= 1 ? toGeneral(wizard) : kind === "general" ? { ...toGeneral(wizard), messages } : wizard;
}
