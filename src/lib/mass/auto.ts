/**
 * Mensajes automáticos (fase 1): las 7 plantillas de Infloww y su editor. Se guardan; NO hay motor que los dispare.
 * Los disparadores vienen de Infloww y están SIN PROBAR CONTRA ONLYFANS. Este módulo no abre red ni envía.
 */
import { emptyPiece, MAX_MESSAGES, normalizePiece, pieceErrors, type MassPiece, type MassUnsend } from "./wizard.ts";

export const AUTO_TRIGGERS = ["online", "bienvenida", "compra_ppv", "caduca_pronto", "caducado", "resuscripcion", "cumpleanos"] as const;
export type AutoTrigger = (typeof AUTO_TRIGGERS)[number];

export type AutoTemplate = {
  trigger: AutoTrigger;
  label: string;
  detail: string;
  /** Texto de partida del primer mensaje. */
  body: string;
  /** De dónde sacaría el motor el disparo. Ninguno está comprobado contra OnlyFans. */
  source: string;
};

export const AUTO_TEMPLATES: readonly AutoTemplate[] = [
  { trigger: "online", label: "Online", detail: "Cuando el fan se conecta.", body: "Hola {name}, te he visto conectado 😘", source: "Lista de fans en línea de OnlyFans. Sin probar contra OnlyFans." },
  { trigger: "bienvenida", label: "Bienvenida", detail: "Cuando el fan se suscribe.", body: "¡Bienvenido {name}! 💕", source: "Suscripción nueva en el sync. Sin probar contra OnlyFans." },
  { trigger: "compra_ppv", label: "Compra PPV", detail: "Seguimiento cuando compra un PPV.", body: "Gracias {name}, ¿te ha gustado? 🔥", source: "Compra de un PPV en el sync. Sin probar contra OnlyFans." },
  { trigger: "caduca_pronto", label: "Caduca pronto", detail: "Unos días antes de que caduque la suscripción.", body: "{name}, tu suscripción caduca pronto 🥺", source: "Fecha de caducidad y renovación automática del fan. Sin probar contra OnlyFans." },
  { trigger: "caducado", label: "Caducado", detail: "Cuando la suscripción ya ha caducado.", body: "Te echo de menos {name} 💔", source: "Fan que pasa a caducado en el sync. Sin probar contra OnlyFans." },
  { trigger: "resuscripcion", label: "Resuscripción", detail: "Cuando el fan vuelve a suscribirse.", body: "¡Has vuelto {name}! 😍", source: "Fan caducado que vuelve a activo. Sin probar contra OnlyFans." },
  { trigger: "cumpleanos", label: "Cumpleaños", detail: "El día del cumpleaños del fan.", body: "¡Feliz cumpleaños {name}! 🎂", source: "El CRM no lee hoy el cumpleaños del fan. Sin probar contra OnlyFans." },
];

export function templateOf(trigger: AutoTrigger): AutoTemplate {
  return AUTO_TEMPLATES.find((item) => item.trigger === trigger)!;
}

export function isAutoTrigger(value: unknown): value is AutoTrigger {
  return typeof value === "string" && (AUTO_TRIGGERS as readonly string[]).includes(value);
}

export type AutoFrequency = "una" | "siempre";
export const AUTO_FREQUENCY_LABELS: Record<AutoFrequency, string> = { una: "Una vez por fan", siempre: "Siempre que ocurra" };

export type AutoMessage = {
  id: string | null;
  creatorId: string;
  trigger: AutoTrigger;
  name: string;
  frequency: AutoFrequency;
  /** ISO. Null: desde que se active. */
  startsAt: string | null;
  /** ISO. Null: sin fin. */
  endsAt: string | null;
  /** Solo «caduca pronto»: días antes de caducar. */
  daysBefore: number | null;
  /** Colección de mensajes. Los precios van sin tipo de fan: un automático no calcula clusters. */
  messages: MassPiece[];
  unsend: MassUnsend;
  stopOnReply: boolean;
};

export function newAuto(creatorId: string, trigger: AutoTrigger): AutoMessage {
  const template = templateOf(trigger);
  return {
    id: null,
    creatorId,
    trigger,
    name: template.label,
    frequency: trigger === "online" || trigger === "compra_ppv" ? "siempre" : "una",
    startsAt: null,
    endsAt: null,
    daysBefore: trigger === "caduca_pronto" ? 3 : null,
    messages: [{ ...emptyPiece(), body: template.body }],
    unsend: { enabled: false, hours: 24, minutes: 0 },
    stopOnReply: true,
  };
}

export function validateAuto(auto: AutoMessage): string[] {
  const errors: string[] = [];
  if (!isAutoTrigger(auto.trigger)) errors.push("Disparador no válido.");
  if (!auto.name.trim()) errors.push("Ponle un nombre.");
  if (auto.name.trim().length > 80) errors.push("El nombre tiene más de 80 caracteres.");
  if (auto.frequency !== "una" && auto.frequency !== "siempre") errors.push("Frecuencia no válida.");
  const start = auto.startsAt ? Date.parse(auto.startsAt) : null;
  const end = auto.endsAt ? Date.parse(auto.endsAt) : null;
  if (start != null && !Number.isFinite(start)) errors.push("Fecha de inicio no válida.");
  if (end != null && !Number.isFinite(end)) errors.push("Fecha de fin no válida.");
  if (start != null && end != null && Number.isFinite(start) && Number.isFinite(end) && end <= start) errors.push("El fin tiene que ser después del inicio.");
  if (auto.trigger === "caduca_pronto" && (auto.daysBefore == null || !Number.isInteger(auto.daysBefore) || auto.daysBefore < 1 || auto.daysBefore > 30)) {
    errors.push("Caduca pronto: de 1 a 30 días antes.");
  }
  if (auto.messages.length === 0) errors.push("Falta el mensaje.");
  if (auto.messages.length > MAX_MESSAGES) errors.push(`Como mucho ${MAX_MESSAGES} mensajes en la colección.`);
  auto.messages.forEach((piece, index) => {
    const label = auto.messages.length > 1 ? `Mensaje ${index + 1}` : "";
    errors.push(...pieceErrors(piece, label, null));
    if (index > 0 && (!Number.isInteger(piece.delayMinutes) || piece.delayMinutes < 1 || piece.delayMinutes > 10_080)) errors.push(`${label}: la espera va de 1 minuto a 7 días.`);
  });
  const u = auto.unsend;
  if (u.enabled) {
    if (!Number.isInteger(u.hours) || u.hours < 0 || u.hours > 720 || !Number.isInteger(u.minutes) || u.minutes < 0 || u.minutes > 59) errors.push("Desenvío: horas de 0 a 720 y minutos de 0 a 59.");
    else if (u.hours * 60 + u.minutes < 1) errors.push("Desenvío: al menos 1 minuto.");
  }
  return [...new Set(errors)];
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : value;
}

function intOr(value: unknown, fallback: number): number {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : Number.NaN;
}

/** Rehace el automático que llega del navegador. Lo que no encaja lo marca validateAuto. */
export function normalizeAuto(value: unknown): AutoMessage {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const u = (raw.unsend && typeof raw.unsend === "object" ? raw.unsend : {}) as Record<string, unknown>;
  const trigger = isAutoTrigger(raw.trigger) ? raw.trigger : ("" as AutoTrigger);
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : null,
    creatorId: typeof raw.creatorId === "string" ? raw.creatorId : "",
    trigger,
    name: typeof raw.name === "string" ? raw.name : "",
    frequency: raw.frequency === "siempre" ? "siempre" : raw.frequency === "una" ? "una" : ("" as AutoFrequency),
    startsAt: isoOrNull(raw.startsAt),
    endsAt: isoOrNull(raw.endsAt),
    daysBefore: trigger === "caduca_pronto" ? intOr(raw.daysBefore, 3) : null,
    messages: (Array.isArray(raw.messages) ? raw.messages : []).slice(0, MAX_MESSAGES + 1).map((piece, index) => normalizePiece(piece, index)),
    unsend: { enabled: u.enabled === true, hours: intOr(u.hours, 24), minutes: intOr(u.minutes, 0) },
    stopOnReply: raw.stopOnReply !== false,
  };
}
