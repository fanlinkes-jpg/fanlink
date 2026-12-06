/**
 * Transporte del masivo: POST /api2/v2/chats/{fan}/messages, la misma ruta y el mismo cuerpo que el
 * broadcast de fans en línea (onlineMessageBody / buildPpvPost). No inventa una cola de masivos de OnlyFans.
 * Ojo: NO es el envío 1:1 del chat (ese guarda en `of_chat_outbound`; su texto sin medios usa este mismo POST
 * firmado vía deliverTextReplyPost, y los medios del chat siguen por su camino). El masivo va firmado desde Node
 * y su reserva por fan vive en `of_mass_recipient` (estado «enviando» antes del POST, migración 0084).
 *
 * `delivered` solo es true con HTTP 200 y un id de mensaje. Un 200 sin id, un corte de red o el corte de 20 s
 * quedan en «comprobar»: pudo salir y no se reenvía solo. 401 y 429 no cuentan como enviado y paran el lote.
 * Un rechazo «Consent not accepted» es de la cuenta (no del fan): sale en español y también para el lote.
 * Cada mensaje lleva precio, medios y vistas previas como el envío 1:1 con medios (mismo cuerpo, ppv-api.ts).
 * Sin probar como masivo contra OnlyFans.
 */
import { PPV_NEEDS_MEDIA } from "../../../src/lib/composer-tools.ts";
import { onlineChatId, onlineMessageBody, onlineMessagePath } from "./online-broadcast.ts";
import { buildPpvPost, DRY_RUN_REASON, type PpvApiBody } from "./ppv-api.ts";
import { isConsentReason, rejectLogLine, rejectReason } from "./reject-body.ts";
import { SESSION_EXPIRED_LABEL } from "../sync/session-link.ts";

export type MassPost = { ok: true; path: string; body: PpvApiBody } | { ok: false; reason: string };

export type MassPostResult = {
  delivered: boolean;
  messageId: string | null;
  reason: string | null;
  /** Parar el lote: no seguir con el siguiente fan. */
  stop: "401" | "429" | "red" | null;
  /** Pudo salir (200 sin id o la red se cortó tras mandar): «comprobar», nunca se reenvía solo. */
  check: boolean;
  /** Espera que pide OnlyFans (Retry-After) en un 429. 0 si no la pide. */
  retryAfterMs: number;
  dryRun: boolean;
  /** OnlyFans rechazó por consentimiento (Release forms) de la cuenta: con el siguiente fan pasará lo mismo. */
  consent: boolean;
};

export function buildMassMessagePost(input: {
  fanKey: string;
  text: string;
  mediaIds: readonly string[];
  ppvVaultIds: readonly string[];
  priceCents: number | null;
}): MassPost {
  const fanId = onlineChatId(input.fanKey);
  if (!fanId) return { ok: false, reason: "Sin datos" };
  const text = input.text.replace(/\s+/g, " ").trim();
  const media = input.mediaIds.map((id) => id.trim()).filter(Boolean);
  const priced = input.priceCents != null && input.priceCents > 0;
  if (priced && media.length === 0) return { ok: false, reason: PPV_NEEDS_MEDIA };
  if (media.length > 0) {
    const ppv = new Set(input.ppvVaultIds.map((id) => id.trim()).filter((id) => id && media.includes(id)));
    // Con medios de pago, un fan sin precio no se envía a 0 $ (los vería gratis).
    if (ppv.size > 0 && !priced) return { ok: false, reason: "Falta el precio de este tipo de fan. No se envía a 0 $." };
    // Con precio, tiene que haber algún medio de pago: si no, todo saldría como vista previa gratis.
    if (priced && ppv.size === 0) return { ok: false, reason: "Falta marcar qué medios son de pago (PPV). No se envía." };
    // Sin precio no hay vistas previas (igual que el 1:1: `previews: []`). Con precio, los medios que no son PPV salen gratis.
    const previews = priced ? media.filter((id) => !ppv.has(id)) : [];
    return buildPpvPost({
      fanId,
      text,
      priceCents: priced ? input.priceCents : null,
      mediaIds: media,
      previewIds: previews,
    });
  }
  return {
    ok: true,
    path: onlineMessagePath(fanId),
    body: onlineMessageBody({ text, mediaIds: [], price: 0 }),
  };
}

export async function postMassMessage(input: {
  path: string;
  body: PpvApiBody;
  dryRun: boolean;
  request: (path: string, body: PpvApiBody) => Promise<{ status: number; json: unknown; retryAfterMs: number; errorText?: string }>;
  log?: (line: string) => void;
}): Promise<MassPostResult> {
  const base = { delivered: false, messageId: null, stop: null, check: false, retryAfterMs: 0, dryRun: false, consent: false } as const;
  if (input.dryRun) return { ...base, reason: DRY_RUN_REASON, dryRun: true };
  let response: { status: number; json: unknown; retryAfterMs: number; errorText?: string };
  try {
    response = await input.request(input.path, input.body);
  } catch {
    return { ...base, reason: "Hay que comprobar si salió", stop: "red", check: true };
  }
  if (response.status === 401) return { ...base, reason: SESSION_EXPIRED_LABEL, stop: "401" };
  if (response.status === 429) {
    return { ...base, reason: "OnlyFans respondió 429", stop: "429", retryAfterMs: Math.max(0, response.retryAfterMs) };
  }
  if (response.status !== 200) {
    (input.log ?? console.info)(`[fanlink:masivo] rechazado ${rejectLogLine(response.status, response.errorText)}`);
    const reason = rejectReason(response.errorText);
    return { ...base, reason: reason ?? "No se envió", consent: reason != null && isConsentReason(reason) };
  }
  const messageId = messageIdOf(response.json);
  if (!messageId) return { ...base, reason: "Pendiente de confirmar", check: true };
  return { ...base, delivered: true, messageId, reason: null };
}

function messageIdOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const direct = (value as Record<string, unknown>).id;
  if (typeof direct === "number" && Number.isFinite(direct)) return String(Math.trunc(direct));
  if (typeof direct === "string" && /^\d{1,18}$/.test(direct.trim())) return direct.trim();
  return null;
}

/**
 * Tope de fans por cuenta (sumando todos los masivos), por defecto 3: es el cinturón de seguridad de la primera
 * prueba real. `0` u `off` lo quita (producción). Solo limita cuántos fans; no bloquea ningún tipo de masivo.
 */
export function massTestMaxFans(raw: string | undefined): number | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "0" || value === "off") return null;
  if (value === "") return 3;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 3;
  return n;
}

/** Lo que el transporte real NO hace todavía. Mismo texto en el aviso previo y al abrir el transporte. */
export const MASS_UNSUPPORTED = {
  messages: "Todavía solo se envía un mensaje por masivo. Deja solo el primero (las colecciones de varios mensajes no están conectadas).",
  unsend: "El desenvío automático todavía no está conectado. Desactívalo; «Anular envío» del informe sí funciona a mano.",
  tags: "Etiquetar creadoras todavía no está conectado. Quita las etiquetas.",
} as const;

export type MassLaunchShape = {
  /** Fans que quedan por enviar en este masivo. */
  recipients: number;
  messages: number;
  /** Desenvío automático (no el «Anular envío» manual del informe). */
  unsend: boolean;
  tagged: number;
  maxFans: number | null;
  /** Fans de esta cuenta ya enviados, en curso o por comprobar, de cualquier masivo. */
  alreadyUsed: number;
};

/**
 * Motivos por los que un masivo no sale, en español llano. Solo lo que el transporte no implementa
 * (varios mensajes, desenvío automático, etiquetas) y el tope de fans si está puesto.
 * «Todos los fans», precio o PPV, medios de la bóveda y «Parar si responde» (solo afecta a mensajes siguientes,
 * y con un solo mensaje no hay siguientes) ya no se bloquean aquí.
 */
export function massLaunchBlock(input: MassLaunchShape): string | null {
  if (input.messages > 1) return MASS_UNSUPPORTED.messages;
  if (input.unsend) return MASS_UNSUPPORTED.unsend;
  if (input.tagged > 0) return MASS_UNSUPPORTED.tags;
  if (input.recipients < 1) return "No queda nadie por enviar.";
  if (input.maxFans != null) {
    if (input.recipients > input.maxFans) return `El servidor admite como máximo ${input.maxFans} fans por masivo. Ahora son ${input.recipients}.`;
    if (input.alreadyUsed + input.recipients > input.maxFans) {
      return `El servidor admite ${input.maxFans} fans en total en esta cuenta y ya van ${input.alreadyUsed}.`;
    }
  }
  return null;
}
