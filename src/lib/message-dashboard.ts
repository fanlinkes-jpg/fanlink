/**
 * Dashboard de mensajes (como el «Message dashboard» de Infloww): los mensajes directos que enviaron
 * chatters y creadoras, con el último mensaje del fan al que responden y el tiempo de respuesta.
 * Solo datos de los chats sincronizados. Los tipos y formatos son comunes a servidor y navegador.
 */
import { toCsv } from "./dashboard-format.ts";

export const MESSAGE_PAGE_SIZE = 50;
export const MESSAGE_EXPORT_LIMIT = 5000;

export type MessageStatus = "read" | "unread" | "unknown";
export type MessageType = "text" | "media" | "ppv";

export const STATUS_LABELS: Record<MessageStatus, string> = { read: "Leído", unread: "No leído", unknown: "Sin dato" };
export const TYPE_LABELS: Record<MessageType, string> = { text: "Texto", media: "Media", ppv: "PPV" };

/** Lo que pide la pantalla. Fechas «YYYY-MM-DDTHH:mm» en hora de Madrid. Dinero en dólares. */
export type MessageQuery = {
  from: string;
  to: string;
  text: string;
  /** «all», «creator» (lo envió la creadora) o el id del chatter. */
  senderId: string;
  creatorId: string;
  /** «all» o «creadora|fan». */
  fan: string;
  priceMin: number | null;
  priceMax: number | null;
  purchased: "all" | "yes" | "no";
  status: "all" | MessageStatus;
  type: "all" | MessageType;
  offset: number;
  limit: number;
};

export type MessageRow = {
  creatorId: string;
  creatorName: string;
  creatorAvatar: string | null;
  messageKey: string;
  threadKey: string;
  fanKey: string | null;
  fanName: string | null;
  /** Chatter que lo envió; null si lo envió la creadora. */
  senderId: string | null;
  senderName: string;
  text: string;
  mediaCount: number;
  priceCents: number | null;
  purchased: boolean | null;
  status: MessageStatus;
  type: MessageType;
  sentAt: string;
  /** Último mensaje del fan antes de este. */
  replyTo: { text: string; at: string } | null;
  /** Segundos desde el mensaje del fan hasta esta primera respuesta. Null si no hay mensaje del fan o ya se había respondido. */
  responseSeconds: number | null;
};

export type MessageDashboardView = {
  rows: MessageRow[];
  total: number;
  offset: number;
  hasMore: boolean;
  /** Si la persona ve todos los mensajes (dueña, Admin, Supervisor) o solo los suyos. */
  agency: boolean;
  creators: Array<{ id: string; name: string; avatar: string | null }>;
  /** Chatters que han enviado mensajes. Null para el chatter (solo ve lo suyo). */
  senders: Array<{ id: string; name: string }> | null;
  fans: Array<{ value: string; label: string; creatorName: string }>;
  updatedAt: string;
  newestAt: string | null;
};

export const DEFAULT_MESSAGE_QUERY: Omit<MessageQuery, "from" | "to"> = {
  text: "",
  senderId: "all",
  creatorId: "all",
  fan: "all",
  priceMin: null,
  priceMax: null,
  purchased: "all",
  status: "all",
  type: "all",
  offset: 0,
  limit: MESSAGE_PAGE_SIZE,
};

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** «YYYY-MM-DDTHH:mm» de Madrid para un instante. */
export function madridLocal(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(date)
    .reduce<Record<string, string>>((acc, part) => ({ ...acc, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Por defecto los últimos 7 días, de las 00:00 de hace 6 días hasta las 23:59 de hoy. */
export function defaultMessageQuery(now: Date): MessageQuery {
  const today = madridLocal(now).slice(0, 10);
  const start = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000);
  return { ...DEFAULT_MESSAGE_QUERY, from: `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}T00:00`, to: `${today}T23:59` };
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback);

function priceOf(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n <= 100_000 ? n : null;
}

const idOf = (value: unknown): string => (typeof value === "string" && value.length <= 200 && ![...value].some((ch) => ch.charCodeAt(0) < 32) && value.trim() ? value.trim() : "all");

/** Limpia lo que llega del navegador. Todo lo raro vuelve a su valor por defecto. */
export function normalizeMessageQuery(input: Partial<Record<keyof MessageQuery, unknown>> | null | undefined, now: Date): MessageQuery {
  const base = defaultMessageQuery(now);
  let from = typeof input?.from === "string" && DATETIME_RE.test(input.from) ? input.from : base.from;
  let to = typeof input?.to === "string" && DATETIME_RE.test(input.to) ? input.to : base.to;
  if (from > to) [from, to] = [to, from];
  const limit = Math.min(Math.max(Math.trunc(Number(input?.limit)) || MESSAGE_PAGE_SIZE, 1), MESSAGE_EXPORT_LIMIT);
  const offset = Math.max(Math.trunc(Number(input?.offset)) || 0, 0);
  let priceMin = priceOf(input?.priceMin);
  let priceMax = priceOf(input?.priceMax);
  if (priceMin != null && priceMax != null && priceMin > priceMax) [priceMin, priceMax] = [priceMax, priceMin];
  return {
    from,
    to,
    text: typeof input?.text === "string" ? input.text.trim().slice(0, 100) : "",
    senderId: idOf(input?.senderId),
    creatorId: idOf(input?.creatorId),
    fan: idOf(input?.fan),
    priceMin,
    priceMax,
    purchased: oneOf(input?.purchased, ["all", "yes", "no"] as const, "all"),
    status: oneOf(input?.status, ["all", "read", "unread", "unknown"] as const, "all"),
    type: oneOf(input?.type, ["all", "text", "media", "ppv"] as const, "all"),
    offset,
    limit,
  };
}

/** Texto plano de un mensaje de OnlyFans (sin etiquetas ni espacios de más). */
export function plainText(body: string | null | undefined): string {
  return (body ?? "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000);
}

export function typeOf(priceCents: number | null | undefined, mediaCount: number | null | undefined): MessageType {
  if ((priceCents ?? 0) > 0) return "ppv";
  return (mediaCount ?? 0) > 0 ? "media" : "text";
}

export function statusOf(seen: boolean | null | undefined): MessageStatus {
  return seen === true ? "read" : seen === false ? "unread" : "unknown";
}

/** Segundos entre el mensaje del fan y la primera respuesta. Null si no hay mensaje previo o ya se había respondido. */
export function responseSecondsOf(fanAt: string | null, answeredBefore: boolean, sentAt: string): number | null {
  if (!fanAt || answeredBefore) return null;
  const seconds = Math.round((Date.parse(sentAt) - Date.parse(fanAt)) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** «45 s», «12 min», «3 h 05 min», «2 d 04 h». Sin dato: «--». */
export function formatResponse(seconds: number | null): string {
  if (seconds == null) return "--";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${pad(minutes % 60)} min`;
  return `${Math.floor(hours / 24)} d ${pad(hours % 24)} h`;
}

/** «28/11/2026 21:05» en hora de Madrid. */
export function formatSentAt(iso: string): string {
  const local = madridLocal(new Date(iso));
  return `${local.slice(8, 10)}/${local.slice(5, 7)}/${local.slice(0, 4)} ${local.slice(11, 16)}`;
}

/** Texto a mostrar de un mensaje: el cuerpo, o «(solo media)» si solo lleva archivos. */
export function messageText(row: Pick<MessageRow, "text" | "mediaCount">): string {
  if (row.text) return row.text;
  return row.mediaCount > 0 ? "(solo media)" : "--";
}

/** Una celda de CSV que no se ejecuta como fórmula al abrirla en una hoja de cálculo. */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function messagesCsv(rows: MessageRow[]): string {
  return toCsv(
    ["Remitente", "Creadora", "Fan", "Mensaje del fan", "Mensaje enviado", "Archivos", "Tipo", "Precio", "Comprado", "Estado", "Hora de envío", "Tiempo de respuesta"],
    rows.map((row) => [
      safeCell(row.senderName),
      safeCell(row.creatorName),
      safeCell(row.fanName ?? ""),
      safeCell(row.replyTo?.text ?? ""),
      safeCell(row.text),
      row.mediaCount,
      TYPE_LABELS[row.type],
      row.priceCents == null ? null : (row.priceCents / 100).toFixed(2).replace(".", ","),
      row.priceCents && row.priceCents > 0 ? (row.purchased ? "Sí" : "No") : null,
      STATUS_LABELS[row.status],
      formatSentAt(row.sentAt),
      row.responseSeconds == null ? null : formatResponse(row.responseSeconds),
    ]),
  );
}
