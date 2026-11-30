import type { ListCriteria, NumericField, OfListId } from "./fan-lists.ts";

/**
 * El editor de listas trabaja con «filtros»: cada uno es una frase en español con sus huecos.
 * Esto convierte entre las filas del editor y los criterios que guarda el servidor.
 */
export type FilterKind = "spend" | "subAge" | "sinceBuy" | "paid" | "idle" | "expiring" | "status" | "ofList" | "ppvNoTips";

export type FilterRow = { kind: FilterKind; a: string; b: string; sel: string };

export type FilterDef = {
  kind: FilterKind;
  /** Texto antes, entre y después de los huecos. Un hueco = un campo con su unidad. */
  parts: string[];
  unit: "$" | "días" | null;
  fields: 0 | 1 | 2;
  /** Campos que toca cada hueco en los criterios. */
  keys: [NumericField?, NumericField?];
  options?: Array<{ value: string; label: string }>;
};

export const FILTERS: FilterDef[] = [
  { kind: "spend", parts: ["Gasto total de más de", "$ y hasta", "$"], unit: "$", fields: 2, keys: ["spendOverCents", "spendUpToCents"] },
  { kind: "subAge", parts: ["Suscrito desde hace entre", "y", "días"], unit: "días", fields: 2, keys: ["subAgeMinDays", "subAgeMaxDays"] },
  { kind: "sinceBuy", parts: ["Última compra hace entre", "y", "días"], unit: "días", fields: 2, keys: ["sinceBuyMinDays", "sinceBuyMaxDays"] },
  { kind: "paid", parts: ["Pagó algo en los últimos", "días"], unit: "días", fields: 1, keys: ["paidWithinDays"] },
  { kind: "idle", parts: ["Sin escribir ni comprar desde hace", "días o más"], unit: "días", fields: 1, keys: ["idleMinDays"] },
  { kind: "expiring", parts: ["La suscripción caduca en menos de", "días"], unit: "días", fields: 1, keys: ["renewalDays"] },
  { kind: "status", parts: ["Suscripción"], unit: null, fields: 0, keys: [], options: [{ value: "active", label: "activa" }, { value: "expired", label: "caducada" }] },
  { kind: "ofList", parts: ["Está en la lista de OnlyFans"], unit: null, fields: 0, keys: [], options: [
    { value: "following", label: "Seguidos (Following)" },
    { value: "rebill_on", label: "Renew On (renovación activada)" },
    { value: "rebill_off", label: "Renew Off (renovación desactivada)" },
  ] },
  { kind: "ppvNoTips", parts: ["Ha comprado PPV y nunca ha dado una propina"], unit: null, fields: 0, keys: [] },
];

export const filterDef = (kind: FilterKind): FilterDef => FILTERS.find((item) => item.kind === kind)!;

const toInput = (field: NumericField | undefined, value: number | undefined) => (field && value !== undefined ? String(field.endsWith("Cents") ? value / 100 : value) : "");

/** Criterios → filas del editor (una por filtro que esté puesto). */
export function rowsFromCriteria(c: ListCriteria): FilterRow[] {
  const rows: FilterRow[] = [];
  for (const def of FILTERS) {
    if (def.fields > 0) {
      const [k1, k2] = def.keys;
      const a = toInput(k1, k1 ? c[k1] : undefined);
      const b = toInput(k2, k2 ? c[k2] : undefined);
      if (a !== "" || b !== "") rows.push({ kind: def.kind, a, b, sel: "" });
    } else if (def.kind === "status" && c.status) rows.push({ kind: "status", a: "", b: "", sel: c.status });
    else if (def.kind === "ofList" && c.ofList) rows.push({ kind: "ofList", a: "", b: "", sel: c.ofList });
    else if (def.kind === "ppvNoTips" && c.ppvNoTips) rows.push({ kind: "ppvNoTips", a: "", b: "", sel: "" });
  }
  return rows;
}

function num(text: string, cents: boolean): number | string | undefined {
  const clean = text.trim().replace(",", ".");
  if (clean === "") return undefined;
  const n = Number(clean);
  return Number.isFinite(n) ? (cents ? Math.round(n * 100) : n) : clean;
}

/** Filas del editor → criterios. Lo que no es número válido pasa tal cual y lo rechaza el servidor con su mensaje. */
export function criteriaFromRows(rows: readonly FilterRow[], base: ListCriteria = {}): ListCriteria {
  const out: Record<string, unknown> = { ...base };
  for (const row of rows) {
    const def = filterDef(row.kind);
    if (def.fields > 0) {
      const [k1, k2] = def.keys;
      if (k1) {
        const value = num(row.a, k1.endsWith("Cents"));
        if (value !== undefined) out[k1] = value;
      }
      if (k2) {
        const value = num(row.b, k2.endsWith("Cents"));
        if (value !== undefined) out[k2] = value;
      }
    } else if (row.kind === "status" && (row.sel === "active" || row.sel === "expired")) out.status = row.sel;
    else if (row.kind === "ofList" && row.sel) out.ofList = row.sel as OfListId;
    else if (row.kind === "ppvNoTips") out.ppvNoTips = true;
  }
  return out as ListCriteria;
}

export function newRow(kind: FilterKind): FilterRow {
  const def = filterDef(kind);
  return { kind, a: "", b: "", sel: def.options?.[0]?.value ?? "" };
}

/** Filtros que aún se pueden añadir (cada uno una vez). */
export function addableKinds(rows: readonly FilterRow[]): FilterKind[] {
  const used = new Set(rows.map((row) => row.kind));
  return FILTERS.filter((def) => !used.has(def.kind)).map((def) => def.kind);
}

export const KIND_TITLES: Record<FilterKind, string> = {
  spend: "Gasto total",
  subAge: "Antigüedad de la suscripción",
  sinceBuy: "Días desde la última compra",
  paid: "Pagó en los últimos días",
  idle: "Sin actividad",
  expiring: "Caducidad próxima",
  status: "Estado de la suscripción",
  ofList: "Lista de OnlyFans",
  ppvNoTips: "PPV sin propinas",
};
