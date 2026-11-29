import { dateSeparatorLabel } from "./chat-dates.ts";

export type MessageMenuAction =
  | "copy"
  | "like"
  | "unlike"
  | "reply"
  | "bookmark"
  | "unbookmark"
  | "pin"
  | "unpin"
  | "hide"
  | "report"
  | "unsend";

export type MessageMenuItem = {
  action: MessageMenuAction;
  label: string;
  enabled: boolean;
  /** Si no está habilitada, el tooltip dice por qué. */
  hint: string | null;
  danger?: boolean;
  separatorBefore?: boolean;
};

/**
 * Rutas confirmadas en el JS público de OnlyFans (bundle 202611271546-053fafb120).
 * Copiar y Contestar son locales. Reportar abre un diálogo de confirmación antes de llamar.
 */
export function messageMenuItems(input: {
  fromFan: boolean;
  liked: boolean | null;
  pinned?: boolean | null;
  bookmarked?: boolean | null;
  unsended?: boolean | null;
}): MessageMenuItem[] {
  const liked = input.liked === true;
  const pinned = input.pinned === true;
  const bookmarked = input.bookmarked === true;
  const unsended = input.unsended === true;
  const writeHint = unsended ? "Este mensaje está anulado." : null;
  const items: MessageMenuItem[] = [
    { action: "copy", label: "Copiar", enabled: true, hint: null },
    {
      action: liked ? "unlike" : "like",
      label: liked ? "Quitar me gusta" : "Me gusta",
      enabled: !unsended,
      hint: writeHint,
    },
    { action: "reply", label: "Contestar", enabled: !unsended, hint: writeHint },
    {
      action: bookmarked ? "unbookmark" : "bookmark",
      label: bookmarked ? "Eliminar marcador" : "Marcador",
      enabled: !unsended,
      hint: writeHint,
    },
    {
      action: pinned ? "unpin" : "pin",
      label: pinned ? "Desanclar" : "Pin",
      enabled: !unsended,
      hint: writeHint,
    },
  ];
  if (input.fromFan) {
    items.push({ action: "hide", label: "Ocultar", enabled: !unsended, hint: writeHint, danger: true, separatorBefore: true });
    items.push({ action: "report", label: "Reportar", enabled: !unsended, hint: writeHint, danger: true });
  } else {
    items.push({
      action: "unsend",
      label: "Cancelar envío",
      enabled: !unsended,
      hint: unsended ? "Este mensaje ya está anulado." : null,
      danger: true,
      separatorBefore: true,
    });
  }
  return items;
}

export function madridClock(iso: string, timeZone = "Europe/Madrid"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(date);
}

/** «Hoy 16:39», «Ayer 09:01» o «20 nov 16:39». */
export function replyQuoteWhen(iso: string, nowMs: number, timeZone = "Europe/Madrid"): string {
  const day = dateSeparatorLabel(iso, nowMs) ?? "";
  const clock = madridClock(iso, timeZone);
  if (!day && !clock) return "";
  if (!day) return clock;
  if (!clock) return day;
  return `${day} ${clock}`;
}

/** Primera línea de la barra de respuesta, como en OnlyFans. */
export function replyBarTitle(name: string, iso: string, nowMs: number): string {
  const who = name.trim() || "Fan";
  const when = replyQuoteWhen(iso, nowMs);
  return when ? `${who}, ${when}` : who;
}

export function replyQuoteText(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  return text ? `“${text}` : "“";
}

export type ReplyTarget = {
  messageKey: string;
  name: string;
  body: string;
  sentAt: string;
};
