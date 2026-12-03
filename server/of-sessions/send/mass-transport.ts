/**
 * Transporte del masivo: POST /api2/v2/chats/{fan}/messages, la misma ruta y el mismo cuerpo que el
 * broadcast de fans en línea (onlineMessageBody / buildPpvPost). No inventa una cola de masivos de OnlyFans.
 * Ojo: NO es el envío 1:1 del chat (ese guarda en `of_chat_outbound`; su texto sin medios usa este mismo POST
 * firmado vía deliverTextReplyPost, y los medios del chat siguen por su camino). El masivo va firmado desde Node
 * y su reserva por fan vive en `of_mass_recipient` (estado «enviando» antes del POST, migración 0084).
 *
 * `delivered` solo es true con HTTP 200 y un id de mensaje. Un 200 sin id, un corte de red o el corte de 20 s
 * quedan en «comprobar»: pudo salir y no se reenvía solo. 401 y 429 no cuentan como enviado y paran el lote.
 * Sin probar como masivo contra OnlyFans.
 */
import { PPV_NEEDS_MEDIA } from "../../../src/lib/composer-tools.ts";
import { onlineChatId, onlineMessageBody, onlineMessagePath } from "./online-broadcast.ts";
import { buildPpvPost, DRY_RUN_REASON, type PpvApiBody } from "./ppv-api.ts";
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
    const ppv = new Set(input.ppvVaultIds.map((id) => id.trim()).filter(Boolean));
    const previews = media.filter((id) => !ppv.has(id));
    // Con medios de pago, un fan sin precio no se envía a 0 $ (los vería gratis).
    if (ppv.size > 0 && !priced) return { ok: false, reason: "Falta el precio de este tipo de fan. No se envía a 0 $." };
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
  request: (path: string, body: PpvApiBody) => Promise<{ status: number; json: unknown; retryAfterMs: number }>;
}): Promise<MassPostResult> {
  const base = { delivered: false, messageId: null, stop: null, check: false, retryAfterMs: 0, dryRun: false } as const;
  if (input.dryRun) return { ...base, reason: DRY_RUN_REASON, dryRun: true };
  let response: { status: number; json: unknown; retryAfterMs: number };
  try {
    response = await input.request(input.path, input.body);
  } catch {
    return { ...base, reason: "Hay que comprobar si salió", stop: "red", check: true };
  }
  if (response.status === 401) return { ...base, reason: SESSION_EXPIRED_LABEL, stop: "401" };
  if (response.status === 429) {
    return { ...base, reason: "OnlyFans respondió 429", stop: "429", retryAfterMs: Math.max(0, response.retryAfterMs) };
  }
  if (response.status !== 200) return { ...base, reason: "No se envió" };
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
 * Tope de la prueba real: fans en total por cuenta (sumando todos los masivos), por defecto 3.
 * `0` u `off` quita SOLO este tope numérico, después de la primera prueba. Los demás bloqueos de la prueba
 * (Todos los fans, PPV, medios, varios mensajes, desenvío, parar si responde, etiquetas) no dependen de él.
 */
export function massTestMaxFans(raw: string | undefined): number | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "0" || value === "off") return null;
  if (value === "") return 3;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 3;
  return n;
}

export type MassLaunchShape = {
  audienceAll: boolean;
  /** Fans que quedan por enviar en este masivo. */
  recipients: number;
  priced: boolean;
  hasPpv: boolean;
  hasMedia: boolean;
  messages: number;
  unsend: boolean;
  /** «Parar si responde» del prioritario. */
  stopOnReply: boolean;
  tagged: number;
  maxFans: number | null;
  /** Fans de esta cuenta ya enviados, en curso o por comprobar, de cualquier masivo. */
  alreadyUsed: number;
};

/** Bloqueos de la prueba real, en español llano. Cada uno es independiente del tope de fans. */
export function massTestLaunchBlock(input: MassLaunchShape): string | null {
  if (input.audienceAll) return "La prueba no admite «Todos los fans». Elige 1 a 3 fans y vuelve a intentarlo.";
  if (input.priced || input.hasPpv) return "La prueba va gratis y sin PPV. Quita el precio.";
  if (input.hasMedia) return "La prueba es solo texto. Quita las fotos o vídeos.";
  if (input.messages > 1) return "La prueba manda un solo mensaje. Deja solo el primero.";
  if (input.unsend) return "La prueba no admite el desenvío automático. Desactívalo.";
  if (input.stopOnReply) return "La prueba no admite «Parar si responde». Usa un masivo general.";
  if (input.tagged > 0) return "La prueba no admite etiquetar creadoras. Quita las etiquetas.";
  if (input.recipients < 1) return "No queda nadie por enviar.";
  if (input.maxFans != null) {
    if (input.recipients > input.maxFans) return `La prueba admite como máximo ${input.maxFans} fans. Ahora son ${input.recipients}.`;
    if (input.alreadyUsed + input.recipients > input.maxFans) {
      return `La prueba admite ${input.maxFans} fans en total en esta cuenta y ya van ${input.alreadyUsed}.`;
    }
  }
  return null;
}
