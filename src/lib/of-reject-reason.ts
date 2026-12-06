/**
 * Motivos de rechazo de OnlyFans que el chatter no debe ver en inglés crudo.
 * Vale en servidor y en cliente (también para filas viejas ya guardadas con el texto en inglés).
 */

/** OnlyFans responde 400 «Consent not accepted» cuando la cuenta pide confirmar el consentimiento y el POST no lo lleva. */
export const CONSENT_REJECTED_REASON =
  "OnlyFans no deja enviar esto: falta confirmar el consentimiento de la creadora. Avisa al responsable, es un ajuste de la cuenta.";

const CONSENT_NOT_ACCEPTED = /\bconsent\s+not\s+accepted\b/i;

export function isConsentRejected(text: string | null | undefined): boolean {
  return CONSENT_NOT_ACCEPTED.test(text ?? "");
}

/** Cambia el texto en inglés conocido por uno claro. El resto pasa igual. */
export function friendlyOfReason(text: string): string {
  return isConsentRejected(text) ? CONSENT_REJECTED_REASON : text;
}
