/**
 * @ de una creadora. El único origen del @ real es el username que OnlyFans devuelve para la sesión
 * (`/api2/v2/users/me`), guardado como `identityHandle`. El CRM no inventa ninguno.
 */

/** Texto que el CRM puso antes cuando no había @ («@nueva»). No es un username de OnlyFans. */
const PLACEHOLDER = new Set(["", "nueva"]);

function bare(value: string | null | undefined): string {
  return (value ?? "").trim().replace(/^@+/, "").toLowerCase();
}

export function isPlaceholderHandle(value: string | null | undefined): boolean {
  return PLACEHOLDER.has(bare(value));
}

/** «@usuario» a partir del username de OnlyFans, o null si no hay dato. */
export function ofHandleLabel(identityHandle: string | null | undefined): string | null {
  const name = (identityHandle ?? "").trim().replace(/^@+/, "");
  return name ? `@${name}` : null;
}

/**
 * Lo que se guarda en la ficha: el @ real de OnlyFans si el de la ficha está vacío o es el de relleno.
 * Un @ que alguien escribió a mano distinto no se pisa.
 */
export function reconcileCreatorHandle(creatorHandle: string, identityHandle: string | null | undefined): string {
  const real = ofHandleLabel(identityHandle);
  if (real && isPlaceholderHandle(creatorHandle)) return real;
  return isPlaceholderHandle(creatorHandle) ? "" : creatorHandle;
}

export const NO_HANDLE_LABEL = "Sin datos";

/**
 * Columna «ID del Creador»: el @ de OnlyFans de la sesión; si no hay, el que alguien escribió a mano en la ficha
 * (nunca el «@nueva» de relleno); si tampoco, «Sin datos».
 */
export function creatorHandleCell(identityHandle: string | null | undefined, creatorHandle: string | null | undefined): string {
  const real = ofHandleLabel(identityHandle);
  if (real) return real;
  if (!isPlaceholderHandle(creatorHandle)) return ofHandleLabel(creatorHandle) ?? NO_HANDLE_LABEL;
  return NO_HANDLE_LABEL;
}
