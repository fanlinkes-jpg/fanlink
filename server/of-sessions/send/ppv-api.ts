import { ppvSendProblem } from "../../../src/lib/composer-tools.ts";
import { rejectLogLine, rejectReason } from "./reject-body.ts";
import { onlineChatId, onlineMessageBody, onlineMessagePath } from "./online-broadcast.ts";
import { friendlyOfReason, isConsentRejected } from "../../../src/lib/of-reject-reason.ts";
import { releaseFormFields, type ReleaseFormRef, type ReleaseFormsLoad } from "./release-forms.ts";

export { ppvSendProblem };

export type PpvApiBody = ReturnType<typeof onlineMessageBody>;

/**
 * POST /api2/v2/chats/{fan}/messages. El precio va en dólares.
 * `previews` son los ids que el fan ve gratis (opcional: vacío = todo de pago,
 * como lo manda la web de OnlyFans). El resto queda de pago.
 */
export function buildPpvPost(input: {
  fanId: string;
  text: string;
  priceCents: number | null;
  mediaIds: readonly string[];
  previewIds: readonly string[];
  replyToMessageId?: string | null;
  /** Release forms de los medios (rfTag, rfGuest, rfPartner). Sin probar contra OnlyFans. */
  releaseForms?: readonly ReleaseFormRef[];
  /** `isConsentAccepted: true` en el cuerpo. Solo si el responsable lo activó para la cuenta. */
  consentAccepted?: boolean;
}): { ok: true; path: string; body: PpvApiBody } | { ok: false; reason: string } {
  const fanId = onlineChatId(input.fanId);
  if (!fanId) return { ok: false, reason: "Sin datos" };
  const mediaFiles = numericIds(input.mediaIds);
  if (!mediaFiles || mediaFiles.length === 0) return { ok: false, reason: "Sin datos" };
  const previews = numericIds(input.previewIds);
  if (!previews) return { ok: false, reason: "No está la vista previa" };
  const media = new Set(mediaFiles);
  if (previews.some((id) => !media.has(id))) return { ok: false, reason: "No está la vista previa" };
  const price = input.priceCents != null && input.priceCents > 0 ? input.priceCents / 100 : 0;
  const problem = ppvSendProblem(input.priceCents, mediaFiles.length);
  if (problem) return { ok: false, reason: problem };
  const text = input.text.replace(/\s+/g, " ").trim();
  return {
    ok: true,
    path: onlineMessagePath(fanId),
    body: {
      ...onlineMessageBody({
        text,
        mediaIds: mediaFiles,
        price,
        replyToMessageId: input.replyToMessageId,
        releaseForms: input.releaseForms,
        consentAccepted: input.consentAccepted,
      }),
      previews,
    },
  };
}

/**
 * Añade a un cuerpo ya armado (el del masivo) las etiquetas de los medios y el consentimiento.
 * Un cuerpo sin medios queda igual.
 */
export function withPpvExtras(body: PpvApiBody, extras: { releaseForms?: readonly ReleaseFormRef[]; consentAccepted?: boolean }): PpvApiBody {
  if (body.mediaFiles.length === 0) return body;
  const out: PpvApiBody = { ...body, ...releaseFormFields(extras.releaseForms ?? []) };
  if (extras.consentAccepted === true) out.isConsentAccepted = true;
  return out;
}

/** Tope del POST de envío. Menor que los 45 s tras los que la burbuja del chat pasa a «Pendiente de confirmar». */
export const SEND_POST_TIMEOUT_MS = 30_000;

export const DRY_RUN_REASON = "Envío en seco";

export function ppvDryRun(env: NodeJS.ProcessEnv): boolean {
  const raw = env.FANLINK_SEND_DRY_RUN?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

/** Arma el cuerpo y, en seco, lo anota sin hacer el POST. */
export async function deliverPpvPost(input: {
  fanId: string;
  text: string;
  priceCents: number | null;
  mediaIds: readonly string[];
  previewIds: readonly string[];
  replyToMessageId?: string | null;
  releaseForms?: readonly ReleaseFormRef[];
  consentAccepted?: boolean;
  /** Si está, lee los release forms de los medios antes de armar el cuerpo. Si falla, no se envía. */
  loadReleaseForms?: (mediaIds: readonly string[]) => Promise<ReleaseFormsLoad>;
  /**
   * Si OnlyFans rechaza con «Consent not accepted» y el POST no llevaba isConsentAccepted, se reintenta UNA vez
   * con la marca y se avisa aquí para recordar la cuenta. Sin esta función no hay reintento.
   * Es seguro frente a duplicados: ese rechazo es un 4xx, el mensaje no se creó, y el reintento va dentro de
   * esta misma llamada (misma reserva). Sin probar contra OnlyFans.
   */
  onConsentRequired?: () => void;
  dryRun: boolean;
  request: (path: string, body: PpvApiBody) => Promise<{ status: number; json: unknown; retryAfterMs: number; errorText?: string }>;
  log?: (line: string) => void;
}): Promise<{ messageId: string | null; reason: string | null; dryRun: boolean }> {
  let built = buildPpvPost(input);
  if (!built.ok) return { messageId: null, reason: built.reason, dryRun: false };
  if (input.loadReleaseForms) {
    const loaded = await input.loadReleaseForms(input.mediaIds);
    if (!loaded.ok) return { messageId: null, reason: loaded.reason, dryRun: false };
    built = buildPpvPost({ ...input, releaseForms: [...(input.releaseForms ?? []), ...loaded.forms] });
    if (!built.ok) return { messageId: null, reason: built.reason, dryRun: false };
  }
  const line = ppvLogLine(built.body);
  if (input.dryRun) {
    (input.log ?? console.info)(`[fanlink:send] dry-run ${line}`);
    return { messageId: null, reason: DRY_RUN_REASON, dryRun: true };
  }
  let response: Awaited<ReturnType<typeof input.request>>;
  try {
    response = await input.request(built.path, built.body);
  } catch {
    // El POST pudo salir (corte, tiempo agotado): no se sabe si llegó. No se reintenta.
    return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  }
  if (consentRetryWanted(input, built.body, response)) {
    (input.log ?? console.info)(`[fanlink:send] ppv rechazado ${rejectLogLine(response.status, response.errorText)}; se reintenta una vez con isConsentAccepted`);
    input.onConsentRequired?.();
    try {
      response = await input.request(built.path, { ...built.body, isConsentAccepted: true });
    } catch {
      return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
    }
  }
  if (response.status === 429 || response.retryAfterMs > 0) {
    (input.log ?? console.info)(`[fanlink:send] ppv rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: "OnlyFans respondió 429", dryRun: false };
  }
  if (response.status >= 500) {
    (input.log ?? console.info)(`[fanlink:send] ppv rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  }
  if (response.status < 200 || response.status >= 300) {
    (input.log ?? console.info)(`[fanlink:send] ppv rechazado ${rejectLogLine(response.status, response.errorText)}`);
    return { messageId: null, reason: friendlyOfReason(rejectReason(response.errorText) ?? "No se envió"), dryRun: false };
  }
  const messageId = messageIdOf(response.json);
  if (!messageId) return { messageId: null, reason: "Pendiente de confirmar", dryRun: false };
  return { messageId, reason: null, dryRun: false };
}

/** Un 4xx «Consent not accepted» a un POST con medios que no llevaba la marca. */
function consentRetryWanted(
  input: { onConsentRequired?: () => void },
  body: PpvApiBody,
  response: { status: number; errorText?: string },
): boolean {
  return input.onConsentRequired != null
    && body.isConsentAccepted !== true
    && body.mediaFiles.length > 0
    && response.status >= 400 && response.status < 500 && response.status !== 429
    && isConsentRejected(response.errorText);
}

export function ppvLogLine(body: PpvApiBody): string {
  return `price=${body.price} mediaFiles=${body.mediaFiles.join(",")} previews=${body.previews.join(",")} rf=${body.rfTag.length}/${body.rfGuest.length}/${body.rfPartner.length} consent=${body.isConsentAccepted === true}`;
}

function numericIds(ids: readonly string[]): number[] | null {
  const out: number[] = [];
  for (const raw of ids) {
    if (!/^\d{1,18}$/.test(raw)) return null;
    out.push(Number(raw));
  }
  return out;
}

function messageIdOf(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const direct = record.id;
  if (typeof direct === "number" && Number.isFinite(direct)) return String(Math.trunc(direct));
  if (typeof direct === "string" && /^\d{1,18}$/.test(direct.trim())) return direct.trim();
  return null;
}
