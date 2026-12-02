/**
 * Transporte del masivo: POST /api2/v2/chats/{fan}/messages, la misma ruta y el
 * mismo cuerpo que el envío 1:1 y el broadcast en línea (onlineMessageBody / buildPpvPost).
 * No inventa una cola de masivos de OnlyFans.
 *
 * `delivered` solo es true con HTTP 200 y un id de mensaje. 401 y 429 no cuentan
 * como enviado y piden parar el lote. Sin probar como masivo contra OnlyFans.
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
  if (input.dryRun) return { delivered: false, messageId: null, reason: DRY_RUN_REASON, stop: null, dryRun: true };
  let response: { status: number; json: unknown; retryAfterMs: number };
  try {
    response = await input.request(input.path, input.body);
  } catch {
    return { delivered: false, messageId: null, reason: "Hay que comprobar si salió", stop: "red", dryRun: false };
  }
  if (response.status === 401) {
    return { delivered: false, messageId: null, reason: SESSION_EXPIRED_LABEL, stop: "401", dryRun: false };
  }
  if (response.status === 429 || response.retryAfterMs > 0) {
    return { delivered: false, messageId: null, reason: "OnlyFans respondió 429", stop: "429", dryRun: false };
  }
  if (response.status !== 200) {
    return { delivered: false, messageId: null, reason: "No se envió", stop: null, dryRun: false };
  }
  const messageId = messageIdOf(response.json);
  if (!messageId) {
    return { delivered: false, messageId: null, reason: "Pendiente de confirmar", stop: null, dryRun: false };
  }
  return { delivered: true, messageId, reason: null, stop: null, dryRun: false };
}

function messageIdOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const direct = (value as Record<string, unknown>).id;
  if (typeof direct === "number" && Number.isFinite(direct)) return String(Math.trunc(direct));
  if (typeof direct === "string" && /^\d{1,18}$/.test(direct.trim())) return direct.trim();
  return null;
}

/**
 * Tope de la prueba real. Por defecto 3 fans; no admite «Todos los fans».
 * `0` u `off` lo quita (solo cuando el dueño lo ponga en el servidor, después de la primera prueba).
 */
export function massTestMaxFans(raw: string | undefined): number | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "0" || value === "off") return null;
  if (value === "") return 3;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 3;
  return n;
}

export function massTestLaunchBlock(input: {
  audienceAll: boolean;
  recipients: number;
  priced: boolean;
  hasPpv: boolean;
  maxFans: number | null;
}): string | null {
  if (input.maxFans == null) return null;
  if (input.audienceAll) return "La prueba real no admite «Todos los fans». Elige 1 a 3 fans (o la propia cuenta) y vuelve a lanzar.";
  if (input.recipients < 1) return "No hay destinatarios.";
  if (input.recipients > input.maxFans) {
    return `La prueba real admite como máximo ${input.maxFans} fans. Ahora son ${input.recipients}.`;
  }
  if (input.priced || input.hasPpv) return "La primera prueba va gratis y sin PPV.";
  return null;
}
