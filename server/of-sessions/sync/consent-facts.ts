import { accountOnAllowlist, type SendAccount } from "../send/gate.ts";

/**
 * Datos de consentimiento de la cuenta que OnlyFans ya manda en GET /api2/v2/users/me.
 * La lectura de notificaciones ya pide ese JSON: aquí solo se guardan cinco campos, sin peticiones extra
 * y sin cookies ni tokens.
 *
 * Del bundle del cliente web (static/prod/f/202612031640-e740476ef0):
 * - `authUser.needConsent` (users/me) manda en los mensajes y posts con medios (que no sean solo audio):
 *   confirma «consent_confirmation_text» y el cuerpo lleva `isConsentAccepted: true`
 *   (MakeFeedPost: getDataObject y makeSubmitMessage; módulo 574303).
 * - `needConsentState` (NC o AL), `consentStatus` e `ivStatus` solo pintan el aviso de la cuenta.
 * - El modal de la web oficial (captura del dueño, 6 dic): «Doy mi consentimiento para la distribución de este
 *   contenido en OnlyFans. Si este Contenido incluye desnudos o actividad sexual, doy mi consentimiento a cada
 *   acto... Puedo retirar mi consentimiento...» con CANCELAR / SÍ. El bundle lo trae como `consent_confirmation_text`.
 * - En el cliente, `isConsentAccepted` es un ref del compositor: una vez aceptado se queda en true mientras dure
 *   ese compositor. No se sabe si OnlyFans lo guarda por cuenta, por medio o por sesión, así que NO se asume:
 *   el CRM manda `isConsentAccepted: true` en CADA envío con medios de una cuenta con needConsent.
 * Sin probar contra OnlyFans: los nombres de campo son los que lee el cliente web.
 */
export type ConsentFacts = {
  needConsent: boolean;
  needConsentState: string | null;
  consentStatus: string | null;
  ivStatus: string | null;
  isPerformer: boolean | null;
};

function shortLabel(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(value) ? value : null;
}

/** El objeto del usuario: el propio cuerpo o uno anidado, igual que lee `usersMeVerdict` la identidad. */
function meUser(row: Record<string, unknown>): Record<string, unknown> | null {
  const candidates: Record<string, unknown>[] = [row];
  for (const key of ["user", "me", "account", "profile", "data"]) {
    const nested = row[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) candidates.push(nested as Record<string, unknown>);
  }
  return candidates.find((item) => "needConsent" in item) ?? candidates.find((item) => item.id != null) ?? null;
}

/** users/me → los cinco campos. Sin cuerpo de objeto con `id` o `needConsent` (no es users/me) devuelve null. */
export function consentFactsOf(body: unknown): ConsentFacts | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const user = meUser(body as Record<string, unknown>);
  if (!user) return null;
  return {
    needConsent: user.needConsent === true,
    needConsentState: shortLabel(user.needConsentState),
    consentStatus: shortLabel(user.consentStatus),
    ivStatus: shortLabel(user.ivStatus),
    isPerformer: typeof user.isPerformer === "boolean" ? user.isPerformer : null,
  };
}

export function consentFactsLine(accountId: string, facts: ConsentFacts): string {
  return `[fanlink:consent] cuenta=${accountId} needConsent=${facts.needConsent} estado=${facts.needConsentState ?? "-"} consentStatus=${facts.consentStatus ?? "-"} ivStatus=${facts.ivStatus ?? "-"} performer=${facts.isPerformer ?? "-"}`;
}

const known = new Map<string, ConsentFacts>();

function sameFacts(a: ConsentFacts, b: ConsentFacts): boolean {
  return a.needConsent === b.needConsent && a.needConsentState === b.needConsentState
    && a.consentStatus === b.consentStatus && a.ivStatus === b.ivStatus && a.isPerformer === b.isPerformer;
}

/** Guarda lo último que dijo users/me de la cuenta. Solo escribe en el log si cambió. */
export function rememberConsentFacts(
  accountId: string | null | undefined,
  body: unknown,
  log: (line: string) => void = (line) => console.info(line),
): void {
  if (!accountId) return;
  const facts = consentFactsOf(body);
  if (!facts) return;
  const before = known.get(accountId);
  known.set(accountId, facts);
  if (!before || !sameFacts(before, facts)) log(consentFactsLine(accountId, facts));
}

export function consentFactsFor(accountId: string | null | undefined): ConsentFacts | null {
  return accountId ? known.get(accountId) ?? null : null;
}

/**
 * Cuentas que OnlyFans rechazó con «Consent not accepted» sin la marca: se recuerdan como needConsent
 * en memoria (hasta reiniciar), aunque users/me aún no se haya leído o diga otra cosa.
 */
const learned = new Set<string>();

export function rememberConsentRequired(
  accountId: string | null | undefined,
  log: (line: string) => void = (line) => console.info(line),
): void {
  if (!accountId || learned.has(accountId)) return;
  learned.add(accountId);
  log(`[fanlink:consent] cuenta=${accountId} needConsent=true origen=rechazo «Consent not accepted»`);
}

export function clearConsentFacts(): void {
  known.clear();
  learned.clear();
}

/** FANLINK_CONSENT_AUTO=false apaga el envío automático. Sin la variable, está encendido. */
export function consentAutoEnabled(env: NodeJS.ProcessEnv): boolean {
  return (env.FANLINK_CONSENT_AUTO ?? "").trim().toLowerCase() !== "false";
}

/**
 * ¿Va `isConsentAccepted: true` en el POST con medios? Como el cliente oficial: cuando la cuenta tiene
 * `needConsent` en users/me. Además, la lista FANLINK_CONSENT_ACCEPTED_ACCOUNTS fuerza el envío por cuenta
 * (sirve si users/me aún no se leyó tras un reinicio).
 */
export function consentAcceptedFor(env: NodeJS.ProcessEnv, account: SendAccount): boolean {
  if (accountOnAllowlist(env.FANLINK_CONSENT_ACCEPTED_ACCOUNTS, account)) return true;
  if (!consentAutoEnabled(env)) return false;
  if (consentFactsFor(account.accountId)?.needConsent === true) return true;
  return account.accountId != null && learned.has(account.accountId);
}
