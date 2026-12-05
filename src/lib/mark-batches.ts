/** Marcar una selección grande como leída: tandas de 50 (el máximo del servidor por llamada) hasta terminar o hasta el primer fallo. */

export const MARK_BATCH_SIZE = 50;

export type MarkBatchReply = { ok: boolean; marked: number; reason: string | null };

export function batchesOf<T>(items: readonly T[], size = MARK_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

/**
 * Manda las tandas una tras otra. Si una tanda falla, se corta y se cuenta lo marcado hasta ahí; el motivo de la
 * tanda que falló sale tal cual, con cuántos chats quedan sin marcar.
 */
export async function markInBatches(keys: readonly string[], send: (batch: string[]) => Promise<MarkBatchReply>, size = MARK_BATCH_SIZE): Promise<MarkBatchReply & { pending: number }> {
  const unique = [...new Set(keys)];
  let marked = 0;
  const batches = batchesOf(unique, size);
  for (const [index, batch] of batches.entries()) {
    const reply = await send(batch);
    marked += reply.marked;
    if (!reply.ok) {
      const pending = unique.length - marked;
      const base = reply.reason ?? "No se pudieron marcar todos.";
      return { ok: false, marked, pending, reason: index === 0 && batches.length === 1 ? base : `${base} Quedan ${pending} sin marcar.` };
    }
  }
  return { ok: true, marked, pending: 0, reason: null };
}
