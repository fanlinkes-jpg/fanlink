/**
 * Compuerta del envío real de masivos (barrera «solo cuentas de prueba»).
 * Cerrada salvo que se cumplan las tres cosas:
 *  - FANLINK_ENABLE_SEND=true (el mismo criterio que el envío 1:1, leído con sendFlagEnabled),
 *  - FANLINK_ENABLE_MASS_SEND=true (exactamente "true"),
 *  - la cuenta está en FANLINK_MASS_TEST_ACCOUNTS.
 * FANLINK_MASS_TEST_ACCOUNTS es una lista propia de masivos, separada de la allowlist del 1:1.
 * Solo vale el id de la sesión de OnlyFans (`of_session_account.id` / Account.id), un UUID entero:
 * «*», «all», «true», handles, el creator_id del CRM o trozos de id no abren nada. Por defecto no
 * hay ninguna cuenta. Este módulo no abre red ni firma peticiones.
 */
import { sendFlagEnabled } from "../../../server/of-sessions/send/gate.ts";

export const SEND_FLAG = "FANLINK_ENABLE_SEND";
export const MASS_SEND_FLAG = "FANLINK_ENABLE_MASS_SEND";
export const MASS_TEST_ACCOUNTS = "FANLINK_MASS_TEST_ACCOUNTS";

export type MassEnv = {
  FANLINK_ENABLE_SEND?: string;
  FANLINK_ENABLE_MASS_SEND?: string;
  FANLINK_MASS_TEST_ACCOUNTS?: string;
};

export type MassGate = { open: true } | { open: false; reason: string };

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function massSendEnabled(env: MassEnv): boolean {
  return env.FANLINK_ENABLE_MASS_SEND === "true";
}

/** Cuentas de prueba de masivos. Solo entra un UUID completo; lo demás se ignora. */
export function massTestAccounts(env: MassEnv): ReadonlySet<string> {
  const out = new Set<string>();
  for (const raw of (env.FANLINK_MASS_TEST_ACCOUNTS ?? "").split(",")) {
    const id = raw.trim().toLowerCase();
    if (ACCOUNT_ID.test(id)) out.add(id);
  }
  return out;
}

export function massSendGate(accountId: string | null | undefined, env: MassEnv): MassGate {
  if (!sendFlagEnabled(env.FANLINK_ENABLE_SEND)) {
    return { open: false, reason: "FANLINK_ENABLE_SEND está apagado. El envío real no se ejecuta." };
  }
  if (!massSendEnabled(env)) {
    return { open: false, reason: "FANLINK_ENABLE_MASS_SEND está apagado. El envío real no se ejecuta." };
  }
  const id = typeof accountId === "string" ? accountId.trim().toLowerCase() : "";
  if (!ACCOUNT_ID.test(id) || !massTestAccounts(env).has(id)) {
    return { open: false, reason: "La cuenta no está en FANLINK_MASS_TEST_ACCOUNTS. Solo las cuentas de prueba pueden enviar masivos." };
  }
  return { open: true };
}
