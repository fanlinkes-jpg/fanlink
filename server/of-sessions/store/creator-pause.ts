/**
 * Pausa del CRM (Creator.status "pausa"), distinta de la pausa 429 de OnlyFans.
 * El registro vive en globalThis para que las dos copias del runtime del build lo compartan.
 * Se carga desde la base al arrancar (y lo refrescan las listas y desactivar/borrar);
 * netFetch lo consulta en sincrónico para no salir a la red.
 */

export const CREATOR_PAUSED_REASON = "La creadora está desactivada.";

export class CreatorPausedError extends Error {
  constructor(message = CREATOR_PAUSED_REASON) {
    super(message);
    this.name = "CreatorPausedError";
  }
}

const PAUSED_CREATORS_KEY = Symbol.for("fanlink.of.pausedCreatorIds");
const PAUSED_ACCOUNTS_KEY = Symbol.for("fanlink.of.pausedAccountIds");

type PauseGlobal = typeof globalThis & {
  [PAUSED_CREATORS_KEY]?: Set<string>;
  [PAUSED_ACCOUNTS_KEY]?: Set<string>;
};

function pausedCreatorIds(): Set<string> {
  const g = globalThis as PauseGlobal;
  g[PAUSED_CREATORS_KEY] ??= new Set<string>();
  return g[PAUSED_CREATORS_KEY];
}

function pausedAccountIds(): Set<string> {
  const g = globalThis as PauseGlobal;
  g[PAUSED_ACCOUNTS_KEY] ??= new Set<string>();
  return g[PAUSED_ACCOUNTS_KEY];
}

export function resetPausedCreators(): void {
  pausedCreatorIds().clear();
  pausedAccountIds().clear();
}

export function setPausedCreators(
  ids: Iterable<string>,
  accounts?: ReadonlyArray<{ id: string; creatorId?: string | null }>,
): void {
  pausedCreatorIds().clear();
  pausedAccountIds().clear();
  for (const id of ids) if (id) pausedCreatorIds().add(id);
  if (accounts) {
    for (const account of accounts) {
      if (account.creatorId && pausedCreatorIds().has(account.creatorId)) pausedAccountIds().add(account.id);
    }
  }
}

export function rememberAccountPause(accountId: string, creatorId: string | null | undefined, paused: boolean): void {
  if (paused) {
    pausedAccountIds().add(accountId);
    if (creatorId) pausedCreatorIds().add(creatorId);
    return;
  }
  pausedAccountIds().delete(accountId);
  if (creatorId) pausedCreatorIds().delete(creatorId);
}

export function isPausedCreator(creatorId: string | null | undefined): boolean {
  return Boolean(creatorId && pausedCreatorIds().has(creatorId));
}

export function isPausedAccount(accountId: string | null | undefined): boolean {
  return Boolean(accountId && pausedAccountIds().has(accountId));
}

export function creatorPausedGate(paused: boolean): { allowed: boolean; reason: string } {
  if (paused) return { allowed: false, reason: CREATOR_PAUSED_REASON };
  return { allowed: true, reason: "" };
}

/** fetch que no toca la red: lo usan netFetch y los tests de la puerta. */
export function pausedFetch(): typeof fetch {
  return (async () => {
    throw new CreatorPausedError();
  }) as typeof fetch;
}

export const NO_ACCOUNT_DIRECT_BLOCKED = "No hay sesión de OnlyFans para esta creadora. No se usa la IP del servidor.";

/**
 * Elige el fetch de una creadora. Con el supervisor encendido, sin cuenta no sale directa.
 * Si está en pausa, no hay petición.
 */
export function resolveCreatorFetch(input: {
  account: { id: string } | undefined;
  supervisor: boolean;
  paused: boolean;
  fetchFor: (accountId: string) => typeof fetch;
  directFor: () => typeof fetch;
  pausedFetch?: typeof fetch;
}): typeof fetch {
  if (input.paused) return input.pausedFetch ?? pausedFetch();
  if (input.account) return input.fetchFor(input.account.id);
  if (input.supervisor) {
    return (async () => {
      throw new Error(NO_ACCOUNT_DIRECT_BLOCKED);
    }) as typeof fetch;
  }
  return input.directFor();
}

/** La creadora está en pausa o ya se borró: no se escriben filas nuevas (hilos huérfanos). */
export async function creatorWriteAllowed(
  creatorId: string,
  query?: <T>(text: string, params?: unknown[]) => Promise<T[]>,
): Promise<boolean> {
  if (isPausedCreator(creatorId)) return false;
  if (!query) return true;
  try {
    const rows = await query("select 1 from of_deleted_creator where creator_id = $1 limit 1", [creatorId]);
    return rows.length === 0;
  } catch {
    // Tests o un esquema sin la tabla: la marca en memoria sigue valiendo.
    return true;
  }
}
