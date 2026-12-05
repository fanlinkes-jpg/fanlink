export type NoticeBadgeMark = { unread: number; epoch: number };

/**
 * Une el recuento del servidor con las marcas locales posteriores al inicio de esa lectura.
 * Así un listado en vuelo no vuelve a subir el 6 después de abrir el panel.
 */
export function mergeNoticeBadges(
  remote: ReadonlyArray<{ creatorId: string; unread: number | null }>,
  marks: ReadonlyMap<string, NoticeBadgeMark>,
  pullStartedEpoch: number,
): Record<string, number> {
  const next: Record<string, number> = {};
  for (const row of remote) {
    const local = marks.get(row.creatorId);
    const unread = local && local.epoch > pullStartedEpoch ? local.unread : row.unread;
    if (unread != null && unread > 0) next[row.creatorId] = unread;
  }
  for (const [id, local] of marks) {
    if (local.epoch <= pullStartedEpoch) continue;
    if (local.unread > 0) next[id] = local.unread;
    else delete next[id];
  }
  return next;
}
