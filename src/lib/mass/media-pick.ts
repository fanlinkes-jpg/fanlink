/**
 * Medios de un mensaje del masivo elegidos desde la bóveda (el mismo modal del chat).
 * Misma lógica que el compositor del chat: un precio por mensaje y cada medio va gratis o de pago.
 * Un medio nuevo entra de pago si el mensaje ya tiene precio, y gratis si no (attachVault del chat).
 * Pasar un medio a «de pago» sin precio pide el precio (toggleVaultOffer del chat).
 * Los gratis salen como vista previa; los de pago, bloqueados por el precio. Sin probar contra OnlyFans.
 */
import { TIER_ORDER } from "../mass-plan.ts";
import type { PriceTier } from "../smart-lists.ts";
import { acceptedVaultPieces } from "../vault-load.ts";
import { MAX_MEDIA, type MassPiece } from "./wizard.ts";

export type PickedVault = { id: string; title: string; creatorId?: string | null };

/** El mensaje ya lleva un precio (algún tipo de fan con importe). */
export function pieceHasPrice(piece: Pick<MassPiece, "prices">): boolean {
  return Object.values(piece.prices).some((cents) => cents != null && cents > 0);
}

export function isPaidMedia(piece: Pick<MassPiece, "ppvVaultIds">, id: string): boolean {
  return piece.ppvVaultIds.includes(id);
}

/** Sin medios de pago el precio no significa nada: se quita para no dejar un PPV huérfano. */
function settle(piece: MassPiece): MassPiece {
  return piece.ppvVaultIds.length === 0 && Object.keys(piece.prices).length > 0 ? { ...piece, prices: {} } : piece;
}

/** Añade lo elegido en la bóveda. Solo medios de la creadora del masivo, sin repetir y hasta MAX_MEDIA. */
export function addPickedMedia(piece: MassPiece, creatorId: string, picks: readonly PickedVault[]): MassPiece {
  const accepted = acceptedVaultPieces(creatorId, picks);
  const priced = pieceHasPrice(piece);
  const vaultIds = [...piece.vaultIds];
  const ppvVaultIds = [...piece.ppvVaultIds];
  for (const pick of accepted) {
    if (vaultIds.includes(pick.id) || vaultIds.length >= MAX_MEDIA) continue;
    vaultIds.push(pick.id);
    if (priced) ppvVaultIds.push(pick.id);
  }
  return { ...piece, vaultIds, ppvVaultIds };
}

export function removeMedia(piece: MassPiece, id: string): MassPiece {
  return settle({
    ...piece,
    vaultIds: piece.vaultIds.filter((item) => item !== id),
    ppvVaultIds: piece.ppvVaultIds.filter((item) => item !== id),
  });
}

/** De gratis a de pago (hace falta precio antes: ver mediaNeedsPrice) o de pago a gratis. */
export function setMediaPaid(piece: MassPiece, id: string, paid: boolean): MassPiece {
  if (!piece.vaultIds.includes(id)) return piece;
  const rest = piece.ppvVaultIds.filter((item) => item !== id);
  return settle({ ...piece, ppvVaultIds: paid ? [...rest, id] : rest });
}

/** Pasar a «de pago» sin precio en el mensaje: el editor abre el diálogo de precio, como el chat. */
export function mediaNeedsPrice(piece: MassPiece): boolean {
  return !pieceHasPrice(piece);
}

/** Tipos de fan que reciben el precio elegido: los de la audiencia, o todos si no hay audiencia por tipos. */
export function tiersToPrice(clusters: ReadonlyArray<{ tier: PriceTier }> | null): PriceTier[] {
  if (!clusters) return [...TIER_ORDER];
  return clusters.map((cluster) => cluster.tier);
}

/** Pone el mismo precio a esos tipos de fan y marca el medio como de pago. Después cada tipo se puede ajustar. */
export function priceAndMarkPaid(piece: MassPiece, id: string, cents: number, tiers: readonly PriceTier[]): MassPiece {
  const prices = { ...piece.prices };
  for (const tier of tiers) prices[tier] = cents;
  return setMediaPaid({ ...piece, prices }, id, true);
}
