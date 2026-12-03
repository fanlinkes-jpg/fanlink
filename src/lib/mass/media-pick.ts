/**
 * Medios de un mensaje del masivo elegidos desde la bóveda (el mismo modal del chat).
 * Misma lógica que el compositor del chat: un precio por mensaje y cada medio va gratis o de pago.
 * Un medio nuevo entra de pago si el mensaje ya tiene precio, y gratis si no (attachVault del chat).
 * Pasar un medio a «de pago» sin precio pide el precio (toggleVaultOffer del chat).
 * Los gratis salen como vista previa; los de pago, bloqueados por el precio. Sin probar contra OnlyFans.
 */
import { messagePriceCents, type MessagePrice } from "../composer-tools.ts";
import { TIER_ORDER } from "../mass-plan.ts";
import { PPV_MAX_CENTS } from "../ppv-suggest.ts";
import type { PriceTier } from "../smart-lists.ts";
import { acceptedVaultPieces } from "../vault-load.ts";
import { MAX_MEDIA, type MassPiece } from "./wizard.ts";

export type PickedVault = { id: string; title: string; creatorId?: string | null };

export type MediaChange = { piece: MassPiece; clearedPrice: boolean };
export type AddMediaChange = { piece: MassPiece; skippedLimit: number; skippedOther: number };

/** El mensaje ya lleva un precio (algún tipo de fan con importe). */
export function pieceHasPrice(piece: Pick<MassPiece, "prices">): boolean {
  return Object.values(piece.prices).some((cents) => cents != null && cents > 0);
}

export function isPaidMedia(piece: Pick<MassPiece, "ppvVaultIds">, id: string): boolean {
  return piece.ppvVaultIds.includes(id);
}

/** Sin medios de pago el precio no significa nada: se quita para no dejar un PPV huérfano. El editor avisa. */
function settle(piece: MassPiece): MediaChange {
  const clearedPrice = piece.ppvVaultIds.length === 0 && Object.values(piece.prices).some((cents) => cents != null && cents > 0);
  return { piece: clearedPrice ? { ...piece, prices: {} } : piece, clearedPrice };
}

/** Añade lo elegido en la bóveda. Solo medios de la creadora del masivo, sin repetir y hasta MAX_MEDIA. */
export function addPickedMedia(piece: MassPiece, creatorId: string, picks: readonly PickedVault[]): AddMediaChange {
  const accepted = acceptedVaultPieces(creatorId, picks);
  const skippedOther = picks.length - accepted.length;
  const priced = pieceHasPrice(piece);
  const vaultIds = [...piece.vaultIds];
  const ppvVaultIds = [...piece.ppvVaultIds];
  let skippedLimit = 0;
  for (const pick of accepted) {
    if (vaultIds.includes(pick.id)) continue;
    if (vaultIds.length >= MAX_MEDIA) {
      skippedLimit += 1;
      continue;
    }
    vaultIds.push(pick.id);
    if (priced) ppvVaultIds.push(pick.id);
  }
  return { piece: { ...piece, vaultIds, ppvVaultIds }, skippedLimit, skippedOther };
}

export function removeMedia(piece: MassPiece, id: string): MediaChange {
  return settle({
    ...piece,
    vaultIds: piece.vaultIds.filter((item) => item !== id),
    ppvVaultIds: piece.ppvVaultIds.filter((item) => item !== id),
  });
}

/** De gratis a de pago (hace falta precio antes: ver mediaNeedsPrice) o de pago a gratis. */
export function setMediaPaid(piece: MassPiece, id: string, paid: boolean): MediaChange {
  if (!piece.vaultIds.includes(id)) return { piece, clearedPrice: false };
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
  return setMediaPaid({ ...piece, prices }, id, true).piece;
}

/** Precio común de los tipos de fan, o mixed si ya hay importes distintos (no se pisan sin avisar). */
export function sharedTierPrice(piece: Pick<MassPiece, "prices">, tiers: readonly PriceTier[]): { cents: number | null; mixed: boolean } {
  const values = tiers.map((tier) => {
    const cents = piece.prices[tier];
    return cents != null && cents > 0 ? cents : null;
  });
  if (values.length === 0) return { cents: null, mixed: false };
  const first = values[0] ?? null;
  const mixed = values.some((value) => value !== first);
  return { cents: mixed ? null : first, mixed };
}

export function priceDialogInitial(cents: number | null): string {
  if (cents == null || cents <= 0) return "";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/**
 * Precio del masivo: las mismas reglas que el chat (mínimo 3 $ o gratis) y, además,
 * dólares enteros y tope de 200 $ (el chat admite céntimos y no recorta a 200 en el diálogo).
 */
export function massMessagePriceCents(raw: string): MessagePrice {
  const parsed = messagePriceCents(raw);
  if (!parsed.ok) return parsed;
  if (parsed.cents == null) return parsed;
  if (parsed.cents % 100 !== 0) return { ok: false };
  if (parsed.cents > PPV_MAX_CENTS) return { ok: false };
  return parsed;
}

/** Error al guardar un medio que ya no está en la bóveda de la creadora. */
export function missingVaultMediaError(missing: readonly string[]): string {
  if (missing.length === 0) return "Un medio no está en la bóveda de esta creadora.";
  if (missing.length === 1) return `El medio ${missing[0]} no está en la bóveda de esta creadora.`;
  return `Estos medios no están en la bóveda de esta creadora: ${missing.join(", ")}.`;
}
