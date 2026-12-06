import { dateSeparatorLabel } from "./chat-dates.ts";

export type MessageMenuAction =
  | "copy"
  | "like"
  | "unlike"
  | "reply"
  | "bookmark"
  | "pin"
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
 * Rutas confirmadas en documentación pública (theonlyapi / contrato OF de FansMetric):
 * - Me gusta: POST /api2/v2/messages/{id}/like
 * - Quitar me gusta: DELETE /api2/v2/messages/{id}/like
 * - Ocultar: PUT /api2/v2/messages/{id}/hide
 * Copiar y Contestar son locales. Pin, Marcador, Reportar y Cancelar envío no tienen
 * ruta de OnlyFans confirmada (los envoltorios no coinciden en el path): salen desactivadas.
 */
const COMING_SOON = "Próximamente";

export function messageMenuItems(input: { fromFan: boolean; liked: boolean | null }): MessageMenuItem[] {
  const liked = input.liked === true;
  const items: MessageMenuItem[] = [
    { action: "copy", label: "Copiar", enabled: true, hint: null },
    {
      action: liked ? "unlike" : "like",
      label: liked ? "Quitar me gusta" : "Me gusta",
      enabled: true,
      hint: null,
    },
    { action: "reply", label: "Contestar", enabled: true, hint: null },
    { action: "bookmark", label: "Marcador", enabled: false, hint: COMING_SOON },
    { action: "pin", label: "Pin", enabled: false, hint: COMING_SOON },
    { action: "hide", label: "Ocultar", enabled: true, hint: null, danger: true, separatorBefore: true },
    { action: "report", label: "Reportar", enabled: false, hint: COMING_SOON, danger: true },
  ];
  if (!input.fromFan) {
    items.push({ action: "unsend", label: "Cancelar envío", enabled: false, hint: COMING_SOON, danger: true });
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
