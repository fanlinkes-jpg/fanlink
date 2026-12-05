/**
 * Offset de las páginas de la bóveda. Antes se recortaba a 2 000 en seis sitios: una bóveda mayor pedía
 * el mismo offset una y otra vez (duplicados) y acababa en hasMore=false sin haber llegado al final.
 * Ahora el offset solo se sanea (entero, no negativo) y el tope es una cota de cordura de 1 000 000,
 * muy por encima de cualquier bóveda real; no es un límite de OnlyFans.
 * Que OnlyFans acepte offsets altos: Sin probar contra OnlyFans.
 */
export const VAULT_OFFSET_MAX = 1_000_000;

export function clampVaultOffset(offset: number | null | undefined): number {
  if (typeof offset !== "number" || !Number.isFinite(offset) || offset <= 0) return 0;
  return Math.min(VAULT_OFFSET_MAX, Math.floor(offset));
}
