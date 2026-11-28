/**
 * Pantallas de Estadísticas de OnlyFans (Estado de cuenta, Resumen, Interacciones, Reach y Fanáticos).
 *
 * Se abren como las abre una persona, una detrás de otra y con pausa, solo en los cortes. No se pide
 * ninguna ruta por cuenta propia: se guarda lo que la propia pantalla pide (JSON de api2), sin claves
 * sensibles. De cada respuesta salen:
 * - `raw:<ruta>`: el JSON (recortado) para replicar la pantalla con sus mismos datos;
 * - cifras con nombre cuando la forma es conocida: neto y bruto por tipo del periodo, ranking «top X %»,
 *   saldos, visitantes de perfil (total / invitados / usuarios);
 * - `num:<ruta>:<clave>`: cada número suelto de primer nivel, para no perder ninguna cifra que la pantalla enseñe.
 * El periodo es el `startDate`/`endDate` que pidió la pantalla (días de la zona de la cuenta).
 */
import { chartKindOf, parsePerformerTop } from "./parse.ts";

export type StatRow = { key: string; startDay: string; endDay: string; value: number | null; payload: unknown | null };

/** URLs de las pantallas. Apagadas por defecto: abrir Estadísticas en el corte puede llevar al login y no debe tocar la sesión. `FANLINK_OF_STATS_PAGES=on` las enciende; `off` las apaga; una lista separada por comas las cambia. */
export const DEFAULT_STATS_PAGES = [
  "https://onlyfans.com/my/statistics/statements/earnings",
  "https://onlyfans.com/my/statistics/overview",
  "https://onlyfans.com/my/statistics/engagement",
  "https://onlyfans.com/my/statistics/reach",
  "https://onlyfans.com/my/statistics/fans",
] as const;

export function statsPagesFromEnv(raw: string | undefined): string[] {
  if (raw == null || raw.trim() === "") return [];
  if (/^(off|no|false|0)$/i.test(raw.trim())) return [];
  if (/^(on|yes|true|default|1)$/i.test(raw.trim())) return [...DEFAULT_STATS_PAGES];
  return raw.split(",").map((item) => item.trim()).filter((item) => /^https:\/\/onlyfans\.com\/my\//.test(item)).slice(0, 12);
}

const SECRET = /password|token|cookie|secret|sess|authorization|csrf|sign|x-bc|email|phone|card|iban|bank|address/i;
const DAY_RE = /(\d{4})-(\d{2})-(\d{2})/;

/** Ruta sin query y con los ids numéricos como :n. */
export function statPath(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith("/api2/")) return null;
    return parsed.pathname.replace(/\/\d+(?=\/|$)/g, "/:n").slice(0, 120);
  } catch {
    return null;
  }
}

/** Periodo pedido por la pantalla (startDate/endDate o from/to). Sin periodo: el día de lectura. */
export function periodOf(url: string, now: Date): { startDay: string; endDay: string; byHint: string | null } {
  let start: string | null = null;
  let end: string | null = null;
  let by: string | null = null;
  try {
    const params = new URL(url).searchParams;
    for (const [key, value] of params) {
      const lower = key.toLowerCase();
      const day = value.match(DAY_RE)?.[0] ?? null;
      if (!start && day && /^(startdate|start_date|start|from|datefrom|date_from)$/.test(lower)) start = day;
      if (!end && day && /^(enddate|end_date|end|to|dateto|date_to)$/.test(lower)) end = day;
      if (lower === "by" || lower === "type") by = value;
    }
  } catch {
    // URL rara: sin periodo.
  }
  const today = now.toISOString().slice(0, 10);
  return { startDay: start ?? end ?? today, endDay: end ?? start ?? today, byHint: by };
}

/** Copia sin claves sensibles, con listas y profundidad acotadas. */
export function sanitizeStats(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 300 ? value.slice(0, 300) : value;
  if (depth > 7) return null;
  if (Array.isArray(value)) return value.slice(0, 400).map((item) => sanitizeStats(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET.test(key)) continue;
      if (/avatar|header|thumb|url$/i.test(key) && typeof child === "string") continue;
      out[key] = sanitizeStats(child, depth + 1);
    }
    return out;
  }
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}

const cents = (value: unknown) => {
  const n = num(value);
  return n == null ? null : Math.round(n * 100);
};

/**
 * Bloques de gráfico de ganancias `{ total, gross, chartAmount }`, sueltos o por tipo. La clave es la de
 * OnlyFans en minúsculas (`subscribes`, `tips`, `tips_chat`, `chat_messages`…) para no fundir subtipos.
 */
function earningsBlocks(json: unknown, byHint: string | null): Array<{ kind: string; net: number | null; gross: number | null }> {
  if (!json || typeof json !== "object" || Array.isArray(json)) return [];
  const record = json as Record<string, unknown>;
  const out: Array<{ kind: string; net: number | null; gross: number | null }> = [];
  const isBlock = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value) && ("chartAmount" in (value as object) || ("total" in (value as object) && "gross" in (value as object)));
  if (isBlock(record)) {
    const hint = byHint && chartKindOf(byHint) ? byHint.trim().toLowerCase() : "total";
    out.push({ kind: hint, net: cents(record.total), gross: cents(record.gross) });
  }
  for (const [key, child] of Object.entries(record)) {
    if ((chartKindOf(key) || /stream/i.test(key)) && isBlock(child)) out.push({ kind: key.trim().toLowerCase().slice(0, 40), net: cents(child.total), gross: cents(child.gross) });
  }
  return out.filter((row) => row.net != null || row.gross != null);
}

function firstNumber(record: Record<string, unknown>, pattern: RegExp): number | null {
  for (const [key, value] of Object.entries(record)) {
    if (pattern.test(key)) {
      const n = num(value);
      if (n != null) return n;
    }
  }
  return null;
}

/** Números sueltos de primer y segundo nivel (no dentro de listas): «visitors.total», «balance»… */
function scalarLeaves(json: unknown): Array<{ key: string; value: number }> {
  const out: Array<{ key: string; value: number }> = [];
  const visit = (value: unknown, prefix: string, depth: number) => {
    if (out.length >= 80 || depth > 2 || !value || typeof value !== "object" || Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET.test(key)) continue;
      const name = prefix ? `${prefix}.${key}` : key;
      const n = num(child);
      if (n != null) out.push({ key: name, value: n });
      else visit(child, name, depth + 1);
    }
  };
  visit(json, "", 0);
  return out;
}

/** Saca las cifras de una respuesta de las pantallas de Estadísticas. */
export function extractStats(url: string, json: unknown, now: Date): StatRow[] {
  const path = statPath(url);
  if (!path) return [];
  const { startDay, endDay, byHint } = periodOf(url, now);
  const rows: StatRow[] = [];
  const add = (key: string, value: number | null, payload: unknown = null) => rows.push({ key, startDay, endDay, value, payload });
  const lower = path.toLowerCase();
  const query = (() => {
    try {
      return new URL(url).search.replace(/[?&](limit|offset|marker|skip_users|format)=[^&]*/gi, "").slice(0, 160);
    } catch {
      return "";
    }
  })();
  add(`raw:${path}${query ? `?${query.replace(/^[?&]/, "")}` : ""}`, null, sanitizeStats(json));
  const top = parsePerformerTop(json);
  if (top != null) add("of_ranking", top);
  for (const block of earningsBlocks(json, byHint)) {
    if (block.net != null) add(`earn.net.${block.kind}`, block.net);
    if (block.gross != null) add(`earn.gross.${block.kind}`, block.gross);
  }
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const record = json as Record<string, unknown>;
    if (/balance/.test(lower)) {
      const current = firstNumber(record, /^(current|currentBalance|available|availableBalance|balance)$/i);
      const pending = firstNumber(record, /^(pending|pendingBalance)$/i);
      if (current != null) add("balance.current", Math.round(current * 100));
      if (pending != null) add("balance.pending", Math.round(pending * 100));
    }
    if (/visitor/.test(lower)) {
      const leaves = scalarLeaves(record);
      const pick = (pattern: RegExp) => leaves.find((leaf) => pattern.test(leaf.key) && !/duration|time|delta|percent/i.test(leaf.key))?.value ?? null;
      const pickDuration = (pattern: RegExp) => leaves.find((leaf) => pattern.test(leaf.key) && /duration|time/i.test(leaf.key))?.value ?? null;
      const guests = pick(/guest/i);
      const users = pick(/(^|\.)users?($|\.|[A-Z_])|registered/i);
      const total = pick(/(^|\.)total|(^|\.)all|visitors$/i);
      if (guests != null) add("visitors.guest", guests);
      if (users != null) add("visitors.user", users);
      if (total != null) add("visitors.total", total);
      else if (guests != null && users != null) add("visitors.total", guests + users);
      const dGuest = pickDuration(/guest/i);
      const dUser = pickDuration(/user/i);
      const dTotal = pickDuration(/total|all/i);
      if (dGuest != null) add("visitors.duration.guest", dGuest);
      if (dUser != null) add("visitors.duration.user", dUser);
      if (dTotal != null) add("visitors.duration.total", dTotal);
    }
    if (/visitor|countr|geo/.test(lower)) {
      const countries = countriesOf(record);
      if (countries.length > 0) add("visitors.countries", countries.length, countries);
    }
    for (const leaf of scalarLeaves(record).slice(0, 60)) add(`num:${path}:${leaf.key}`, leaf.value);
  }
  return rows;
}

/** Línea de log por respuesta: ruta, periodo y claves de primer nivel. Sin valores ni datos sensibles. */
export function statsLogLine(creatorId: string, url: string, json: unknown, now: Date): string {
  const path = statPath(url) ?? "?";
  const { startDay, endDay, byHint } = periodOf(url, now);
  const keys = json && typeof json === "object" && !Array.isArray(json)
    ? Object.keys(json as Record<string, unknown>).filter((key) => !SECRET.test(key)).slice(0, 25).join("|")
    : Array.isArray(json) ? `lista(${json.length})` : typeof json;
  return `[fanlink:estadisticas] cuenta=${creatorId} ruta=${path} periodo=${startDay}..${endDay}${byHint ? ` by=${byHint}` : ""} claves=${keys}`;
}

/** Lista de países (`[{ country|name|code, guests, users, total }]`) en cualquier clave de la respuesta. */
export function countriesOf(record: Record<string, unknown>): Array<{ country: string; guest: number | null; user: number | null; total: number | null }> {
  const lists: unknown[][] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 3 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      lists.push(value);
      return;
    }
    for (const child of Object.values(value as Record<string, unknown>)) visit(child, depth + 1);
  };
  visit(record, 0);
  for (const list of lists) {
    const rows = list.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const row = item as Record<string, unknown>;
      const nameKey = Object.keys(row).find((key) => /^(country|countryName|name|title|code|countryCode)$/i.test(key) && typeof row[key] === "string");
      if (!nameKey) return [];
      const pick = (pattern: RegExp) => {
        const key = Object.keys(row).find((candidate) => pattern.test(candidate) && num(row[candidate]) != null);
        return key ? num(row[key]) : null;
      };
      const guest = pick(/guest/i);
      const user = pick(/^users?$|^users?Count$|registered/i);
      const total = pick(/^(total|count|all|visitors|value)$/i) ?? (guest != null && user != null ? guest + user : null);
      if (guest == null && user == null && total == null) return [];
      return [{ country: String(row[nameKey]).slice(0, 60), guest, user, total }];
    });
    if (rows.length > 0) return rows.slice(0, 60);
  }
  return [];
}
