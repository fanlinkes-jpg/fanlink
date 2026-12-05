import type { ReadSql } from "./store.ts";

/** Lo máximo que espera una bóveda sin ninguna carpeta guardada (primera vez) antes de contestar. Con copia, no espera nada. */
export const VAULT_COLD_WAIT_MS = 3_000;
/** Entre dos refrescos de la misma creadora: abrir carpetas o filtrar no vuelve a leer OnlyFans cada vez. */
export const VAULT_REFRESH_MIN_GAP_MS = 20_000;

const running = new Map<string, Promise<void>>();
const finishedAt = new Map<string, number>();

/** Hay un refresco de esta creadora en curso: el espejo puede cambiar y el panel lo vuelve a pedir. */
export function vaultRefreshBusy(creatorId: string): boolean {
  return running.has(creatorId);
}

export function clearVaultRefresh(): void {
  running.clear();
  finishedAt.clear();
}

/** ¿Hay alguna carpeta guardada de esta creadora? Una consulta barata, sin cargar los medios. */
export async function vaultHasMirrorLists(sql: ReadSql, creatorId: string): Promise<boolean> {
  const rows = await sql.query<{ list_key: string }>("select list_key from of_vault_list where creator_id = $1 limit 1", [creatorId]);
  return rows.length > 0;
}

/**
 * Lanza el refresco en segundo plano y no lo espera: las carpetas salen de la copia al momento.
 * Solo la primera vez (sin copia) se espera hasta `coldWaitMs`. Un refresco en curso no se duplica.
 */
export async function refreshVaultInBackground(input: {
  creatorId: string;
  run: () => Promise<void>;
  hasMirror: () => Promise<boolean>;
  now?: () => number;
  coldWaitMs?: number;
  minGapMs?: number;
}): Promise<{ started: boolean; waited: boolean }> {
  const now = input.now ?? (() => Date.now());
  const gap = input.minGapMs ?? VAULT_REFRESH_MIN_GAP_MS;
  const last = finishedAt.get(input.creatorId);
  let job = running.get(input.creatorId);
  let started = false;
  if (!job && (last === undefined || now() - last >= gap)) {
    started = true;
    job = input.run().catch(() => undefined).finally(() => {
      running.delete(input.creatorId);
      finishedAt.set(input.creatorId, now());
    });
    running.set(input.creatorId, job);
  }
  if (!job) return { started: false, waited: false };
  let warm = true;
  try {
    warm = await input.hasMirror();
  } catch {
    warm = true;
  }
  if (warm) return { started, waited: false };
  const wait = input.coldWaitMs ?? VAULT_COLD_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([job, new Promise<void>((resolve) => { timer = setTimeout(resolve, wait); })]);
  if (timer) clearTimeout(timer);
  return { started, waited: true };
}
