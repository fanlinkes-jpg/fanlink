import type { WorkspaceSlice } from "./access-policy.ts";

const FIELDS = [
  "agency",
  "creators",
  "fans",
  "messages",
  "vault",
  "scripts",
  "lists",
  "campaigns",
  "employees",
  "links",
  "automations",
  "history",
  "stopWords",
  "copilot",
  "translate",
  "adaptPrices",
  "notifyShifts",
  "dashboardConfig",
] as const satisfies readonly (keyof WorkspaceSlice)[];

export type WorkspaceSaveOutcome =
  | { ok: true; version: number }
  | { ok: false; reason: "conflict"; version: number; state: WorkspaceSlice | null; updatedBy: string | null }
  | { ok: false; reason: "forbidden"; message: string };

export function sameWorkspaceValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

type Bag = Record<string, unknown>;

function isPlainObject(value: unknown): value is Bag {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function recordId(value: unknown): string | null {
  if (!isPlainObject(value)) return null;
  const id = value.id;
  if (typeof id === "string" && id) return id;
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  return null;
}

/** Lista de fichas: todos los elementos son objetos con id único. */
function idList(value: unknown): Map<string, unknown> | null {
  if (!Array.isArray(value)) return null;
  const map = new Map<string, unknown>();
  for (const item of value) {
    const id = recordId(item);
    if (!id || map.has(id)) return null;
    map.set(id, item);
  }
  return map;
}

function primitiveList(value: unknown): unknown[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((item) => item === null || ["string", "number", "boolean"].includes(typeof item)) ? value : null;
}

/**
 * Mezcla a tres bandas de un valor. Lo que solo cambió un lado se queda; si los dos cambiaron:
 * - fichas con id: se mezclan ficha a ficha y, dentro de cada ficha, campo a campo;
 * - objetos sueltos: campo a campo;
 * - listas de textos o números: se suman los altas y se aplican las bajas de los dos lados;
 * - el mismo campo de la misma ficha cambiado por los dos: gana `tie` («local» o «remote»).
 * Una ficha borrada por un lado y editada por el otro se conserva con la edición.
 */
export function mergeValue(base: unknown, local: unknown, remote: unknown, tie: "local" | "remote"): unknown {
  if (sameWorkspaceValue(local, remote)) return remote;
  if (sameWorkspaceValue(base, local)) return remote;
  if (sameWorkspaceValue(base, remote)) return local;
  const localIds = idList(local);
  const remoteIds = idList(remote);
  if (localIds && remoteIds) {
    const baseIds = idList(base) ?? new Map<string, unknown>();
    return mergeIdLists(baseIds, localIds, remoteIds, local as unknown[], remote as unknown[], tie);
  }
  if (isPlainObject(local) && isPlainObject(remote)) {
    const baseBag = isPlainObject(base) ? base : {};
    const out: Bag = {};
    const keys = new Set([...Object.keys(remote), ...Object.keys(local)]);
    for (const key of keys) {
      const value = mergeValue(baseBag[key], local[key], remote[key], tie);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }
  const localList = primitiveList(local);
  const remoteList = primitiveList(remote);
  if (localList && remoteList) {
    const baseList = primitiveList(base) ?? [];
    const removedLocally = baseList.filter((item) => !localList.includes(item));
    const added = localList.filter((item) => !baseList.includes(item) && !remoteList.includes(item));
    return [...remoteList.filter((item) => !removedLocally.includes(item)), ...added];
  }
  return tie === "local" ? local : remote;
}

function mergeIdLists(
  base: Map<string, unknown>,
  local: Map<string, unknown>,
  remote: Map<string, unknown>,
  localOrder: unknown[],
  remoteOrder: unknown[],
  tie: "local" | "remote",
): unknown[] {
  const out: unknown[] = [];
  const done = new Set<string>();
  const pick = (id: string): unknown => {
    const b = base.get(id);
    const l = local.get(id);
    const r = remote.get(id);
    if (l === undefined && r === undefined) return undefined;
    if (l === undefined) {
      // Borrada aquí: si el otro lado no la tocó, se borra; si la editó, se conserva su edición.
      return b !== undefined && sameWorkspaceValue(b, r) ? undefined : r;
    }
    if (r === undefined) {
      return b !== undefined && sameWorkspaceValue(b, l) ? undefined : l;
    }
    return mergeValue(b, l, r, tie);
  };
  // Orden del servidor y, al final, las fichas nuevas de esta pestaña en su orden.
  for (const item of remoteOrder) {
    const id = recordId(item)!;
    done.add(id);
    const value = pick(id);
    if (value !== undefined) out.push(value);
  }
  for (const item of localOrder) {
    const id = recordId(item)!;
    if (done.has(id)) continue;
    done.add(id);
    const value = pick(id);
    if (value !== undefined) out.push(value);
  }
  return out;
}

/**
 * Mezcla a tres bandas de todo el espacio compartido, ficha a ficha (por id) cuando se puede.
 * Si las dos copias cambiaron exactamente el mismo campo de la misma ficha: con el mismo usuario
 * gana esta pestaña (es lo último que escribió); con otro usuario gana el servidor, que es lo que
 * la otra persona ya guardó, para no pisarla.
 */
export function mergeWorkspaceFields(
  base: WorkspaceSlice,
  local: WorkspaceSlice,
  remote: WorkspaceSlice,
  sameUser: boolean,
): WorkspaceSlice {
  const merged = { ...remote };
  const bag = merged as Record<keyof WorkspaceSlice, unknown>;
  const tie = sameUser ? "local" : "remote";
  for (const key of FIELDS) {
    const value = mergeValue(base[key], local[key], remote[key], tie);
    if (value === undefined) delete (bag as Partial<Record<keyof WorkspaceSlice, unknown>>)[key];
    else bag[key] = value;
  }
  return merged;
}

/**
 * CDF-48: varias personas pueden escribir a la vez. El conflicto de versión se mezcla en silencio,
 * así que ya no hay aviso amarillo. Se deja la firma para no romper llamadas.
 */
export function conflictNotice(_updatedBy: string | null, _userId: string | null): string | null {
  return null;
}

export function createWorkspaceSaver(deps: {
  save: (input: { state: WorkspaceSlice; expectedVersion: number }) => Promise<WorkspaceSaveOutcome>;
  userId: () => string | null;
  /** `localBase` es la copia local que entró en la mezcla: lo escrito después se reaplica encima. */
  apply: (state: WorkspaceSlice, version: number, notice: string | null, localBase: WorkspaceSlice) => void;
  notice: (message: string | null) => void;
  forbid: (message: string) => void;
}) {
  let known = 0;
  let base: WorkspaceSlice | null = null;
  let flight = false;
  let applying = false;
  let pending: WorkspaceSlice | null = null;
  let chain: Promise<void> = Promise.resolve();

  async function saveOne(state: WorkspaceSlice): Promise<void> {
    const expected = known;
    const savedBase = base ?? state;
    const saved = await deps.save({ state, expectedVersion: expected });
    if (saved.ok) {
      known = saved.version;
      base = state;
      return;
    }
    if (saved.reason === "forbidden") {
      deps.forbid(saved.message);
      return;
    }
    if (!saved.state) return;
    const userId = deps.userId();
    const same = Boolean(userId && saved.updatedBy === userId);
    // CDF-48: antes, con un cambio local en cola, se tiraba la mezcla y se reintentaba la copia local
    // entera con la versión nueva, que pisaba lo que la otra persona acababa de guardar.
    const latest = pending;
    const localState = latest ?? state;
    const merged = mergeWorkspaceFields(savedBase, localState, saved.state, same);
    known = saved.version;
    base = saved.state;
    pending = sameWorkspaceValue(merged, saved.state) ? null : merged;
    applying = true;
    deps.apply(merged, saved.version, conflictNotice(saved.updatedBy, userId), localState);
    applying = false;
  }

  async function run(state: WorkspaceSlice): Promise<void> {
    try {
      await saveOne(state);
      while (pending) {
        const next = pending;
        pending = null;
        await saveOne(next);
      }
    } finally {
      flight = false;
      if (pending) {
        const next = pending;
        pending = null;
        flight = true;
        chain = chain.then(() => run(next)).catch(() => {
          flight = false;
        });
      }
    }
  }

  return {
    knownVersion(): number {
      return known;
    },
    /** Última copia del servidor que esta pestaña conoce. */
    baseState(): WorkspaceSlice | null {
      return base;
    },
    /** Hay un guardado en vuelo o en cola. */
    busy(): boolean {
      return flight || pending != null;
    },
    reset(version: number, state: WorkspaceSlice | null) {
      known = version;
      base = state;
    },
    push(state: WorkspaceSlice) {
      // Durante apply el guardado sigue en vuelo: lo que la pantalla escribió mientras tanto queda en
      // cola (no se descarta) y lo guarda el bucle de run() al terminar.
      if (applying) {
        pending = state;
        return;
      }
      if (flight) {
        pending = state;
        return;
      }
      flight = true;
      chain = chain.then(() => run(state)).catch(() => {
        flight = false;
      });
    },
    idle(): Promise<void> {
      return chain;
    },
  };
}


let workspaceReloader: (() => Promise<void>) | null = null;

export function registerWorkspaceReload(fn: (() => Promise<void>) | null): void {
  workspaceReloader = fn;
}

export async function reloadSharedWorkspace(): Promise<void> {
  if (!workspaceReloader) return;
  await workspaceReloader();
}
