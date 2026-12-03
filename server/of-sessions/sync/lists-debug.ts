/**
 * Diagnóstico seguro de la lectura de listas de OnlyFans. Apagado salvo FANLINK_LISTS_DEBUG=true.
 * Solo sale la FORMA de la respuesta: tipo de la raíz, nombres de clave, longitudes, hasMore y cuántos elementos se descartan y por qué.
 * Nunca un valor: ni nombres, ni ids, ni usernames, ni importes. Las claves que no parecen un identificador salen como «<otra>».
 */
export function listsDebugEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.FANLINK_LISTS_DEBUG?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

const KEY_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const KNOWN_LIST_TYPES = new Set(["fans", "following", "rebill_on", "rebill_off", "recent", "tagged", "purchased", "custom"]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function keyNames(value: Record<string, unknown>, cap = 40): string {
  const names = Object.keys(value).slice(0, cap).map((key) => (KEY_NAME.test(key) ? key : "<otra>"));
  return names.length > 0 ? names.join("|") : "ninguna";
}

export function rootKind(body: unknown): string {
  if (body === null) return "null";
  if (Array.isArray(body)) return `array(${body.length})`;
  return typeof body === "object" ? "objeto" : typeof body;
}

/** Forma de un nivel: nombres de clave y longitud de cada array de primer nivel. Sin valores. */
export function shapeOf(body: unknown): { root: string; keys: string; arrays: string; hasMore: string } {
  const root = rootKind(body);
  const top = record(body);
  if (!top) return { root, keys: "ninguna", arrays: "ninguno", hasMore: "ausente" };
  const arrays = Object.entries(top)
    .filter(([, value]) => Array.isArray(value))
    .slice(0, 20)
    .map(([key, value]) => `${KEY_NAME.test(key) ? key : "<otra>"}:${(value as unknown[]).length}`);
  const flag = top.hasMore;
  return {
    root,
    keys: keyNames(top, 30),
    arrays: arrays.length > 0 ? arrays.join(",") : "ninguno",
    hasMore: typeof flag === "boolean" ? String(flag) : flag === undefined ? "ausente" : `no-booleano(${flag === null ? "null" : typeof flag})`,
  };
}

/** Nombres de clave del primer elemento y de sus objetos anidados de un nivel. Sin valores. */
export function itemShape(items: readonly unknown[]): string {
  const first = record(items[0]);
  if (!first) return "ninguno";
  const nested = Object.entries(first)
    .filter(([, value]) => record(value))
    .slice(0, 6)
    .map(([key, value]) => `${KEY_NAME.test(key) ? key : "<otra>"}(${keyNames(value as Record<string, unknown>, 25)})`);
  return `${keyNames(first)}${nested.length > 0 ? ` anidados=${nested.join(";")}` : ""}`;
}

export type ItemVerdict = "ok" | "no-objeto" | "isAuth" | "isPerformer" | "sin-identidad";

/** Por qué un elemento no da fila. Solo cuenta; no guarda nada del elemento. */
export function verdictOf(item: unknown, parsed: boolean): ItemVerdict {
  if (parsed) return "ok";
  const row = record(item);
  if (!row) return "no-objeto";
  if (row.isAuth === true) return "isAuth";
  if (row.isPerformer === true) return "isPerformer";
  return "sin-identidad";
}

export function verdictCounts(verdicts: readonly ItemVerdict[]): string {
  const counts: Record<ItemVerdict, number> = { ok: 0, "no-objeto": 0, isAuth: 0, isPerformer: 0, "sin-identidad": 0 };
  for (const verdict of verdicts) counts[verdict] += 1;
  return Object.entries(counts).map(([name, count]) => `${name}:${count}`).join(",");
}

/** Ruta sin query. Solo rutas de lista de OnlyFans; el id de las listas del sistema es el de la propia lista, no el de un usuario. */
export function pathNoQuery(path: string): string {
  return path.split("?")[0]!.slice(0, 80);
}

export function pageDebugLine(input: {
  key: string;
  page: number;
  path: string;
  status: number | null;
  body: unknown;
  items: readonly unknown[] | null;
  verdicts: readonly ItemVerdict[];
}): string {
  const shape = shapeOf(input.body);
  const items = input.items;
  return [
    `[fanlink:listas-of:debug] lista=${input.key} pagina=${input.page}`,
    `ruta=${pathNoQuery(input.path)}`,
    `status=${input.status ?? "sin-estado"}`,
    `raiz=${shape.root}`,
    `claves=${shape.keys}`,
    `arrays=${shape.arrays}`,
    `hasMore=${shape.hasMore}`,
    items ? `elementos=${items.length} filas=${input.verdicts.filter((verdict) => verdict === "ok").length} veredicto=${verdictCounts(input.verdicts)} elemento=${itemShape(items)}` : "elementos=sin-lista",
  ].join(" ");
}

export function failureDebugLine(input: { key: string; page: number; path: string; status: number | null }): string {
  return `[fanlink:listas-of:debug] lista=${input.key} pagina=${input.page} ruta=${pathNoQuery(input.path)} status=${input.status ?? "sin-estado"} sin-cuerpo`;
}

/** Respuesta de /lists: cuántas listas hay y de qué tipo (solo tipos del sistema; el resto cuenta como «otro»). */
export function indexDebugLine(input: { path: string; status: number | null; body: unknown; ids: Partial<Record<string, string>> }): string {
  const shape = shapeOf(input.body);
  const list = record(input.body)?.list;
  const types = new Map<string, number>();
  if (Array.isArray(list)) {
    for (const item of list) {
      const type = record(item)?.type;
      const name = typeof type === "string" && KNOWN_LIST_TYPES.has(type) ? type : type === undefined ? "sin-tipo" : "otro";
      types.set(name, (types.get(name) ?? 0) + 1);
    }
  }
  const typeText = [...types].map(([name, count]) => `${name}:${count}`).join(",") || "ninguno";
  return `[fanlink:listas-of:debug] indice ruta=${pathNoQuery(input.path)} status=${input.status ?? "sin-estado"} raiz=${shape.root} claves=${shape.keys} arrays=${shape.arrays} hasMore=${shape.hasMore} tipos=${typeText} id_rebill_on=${input.ids.rebill_on ? "si" : "no"} id_rebill_off=${input.ids.rebill_off ? "si" : "no"}`;
}
