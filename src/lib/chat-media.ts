import { clampVaultOffset } from "./vault-offset.ts";

/** Lo que se pinta cuando el CDN no deja la miniatura. Nunca es una URL. */
export const VAULT_THUMB_MISSING = "Sin miniatura";

/** URL del proxy autenticado. Nunca es una URL del CDN. */
export function chatMediaSrc(input: { creatorId: string; threadKey: string; messageKey: string; index: number; variant?: "full" | "preview" }): string {
  const params = new URLSearchParams({
    creatorId: input.creatorId,
    threadKey: input.threadKey,
    messageKey: input.messageKey,
    index: String(input.index),
    variant: input.variant ?? "full",
  });
  return `/api/chat-media?${params.toString()}`;
}

export function vaultMediaSrc(
  creatorId: string,
  mediaId: string,
  variant: "full" | "preview" | "clip" = "preview",
  page?: { list?: string | null; listId?: string | null; offset?: number | null; part?: "head" | null },
): string {
  const params = new URLSearchParams({ creatorId, mediaId, variant });
  const list = (page?.list ?? page?.listId)?.trim();
  if (list) params.set("list", list.slice(0, 80));
  if (page?.offset != null && Number.isFinite(page.offset) && page.offset > 0) {
    params.set("offset", String(clampVaultOffset(page.offset)));
  }
  if (page?.part === "head") params.set("part", "head");
  return `/api/vault-media?${params.toString()}`;
}

export function vaultPieceName(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  return !clean || clean === "Sin datos" ? "" : clean;
}
