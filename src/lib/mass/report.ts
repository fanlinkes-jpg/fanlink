/**
 * Informe de masivos: filtros, resumen, orden, CSV y reglas de cancelar/duplicar.
 * Vistos, comprados e ingresos no se leen de OnlyFans: van como «Sin datos».
 * Sin probar contra OnlyFans.
 */
import { dollars } from "../ppv-suggest.ts";
import { templateOf, type AutoTrigger } from "./auto.ts";
import {
  MASS_KIND_LABELS,
  MASS_ROW_STATUS_LABELS,
  type MassKind,
  type MassRowStatus,
} from "./wizard.ts";

export const REPORT_PAGE_SIZE = 25;
export const SIN_DATOS = "Sin datos";
export const OF_METRIC_NOTE = "Aún no podemos ver quién lo abrió, quién lo compró ni los ingresos.";

export const OF_LIST_NAMES: Record<string, string> = {
  fans: "Fans",
  following: "Following",
  rebill_on: "Renew On",
  rebill_off: "Renew Off",
  tagged: "Tagged",
};

export type ReportTab = "prioritarios" | "generales" | "automaticos";

export type MassReportStatus = MassRowStatus | "guardado";

export const REPORT_STATUS_LABELS: Record<MassReportStatus, string> = {
  ...MASS_ROW_STATUS_LABELS,
  cancelado: "Cancelado",
  guardado: "Guardado",
};

export type ReportMessage = { body: string; attachments: number; delayMinutes: number };

export type MassReportRow = {
  id: string;
  source: "masivo" | "automatico";
  kind: MassKind | "automatico";
  creatorId: string;
  name: string;
  body: string;
  messages: ReportMessage[];
  sendAt: string | null;
  createdAt: string;
  startsAt: string | null;
  endsAt: string | null;
  senderName: string | null;
  attachments: number;
  status: MassReportStatus;
  trigger: string | null;
  triggerId: AutoTrigger | null;
  minPriceCents: number | null;
  maxPriceCents: number | null;
  enviados: number;
  vistos: number | null;
  comprados: number | null;
  ingresosCents: number | null;
  sentTo: string;
  recipients: number;
  canceledBy: string | null;
  canceledAt: string | null;
  /** Fans en «enviado» con id de mensaje de OnlyFans y aún sin anular: los que «Anular envío» puede retirar. */
  anulables: number;
  /** Fans con el mensaje ya retirado en OnlyFans (OnlyFans lo confirmó). */
  anulados: number;
};

export type ReportFilter = {
  tab: ReportTab;
  search: string;
  status: MassReportStatus | "todos";
  sender: string | "todos";
  creatorId: string | "todas";
  priceMin: number | null;
  priceMax: number | null;
  from: string | null;
  to: string | null;
};

export const EMPTY_REPORT_FILTER: ReportFilter = {
  tab: "prioritarios",
  search: "",
  status: "todos",
  sender: "todos",
  creatorId: "todas",
  priceMin: null,
  priceMax: null,
  from: null,
  to: null,
};

export type ReportSortKey =
  | "mensaje"
  | "sendAt"
  | "sender"
  | "attachments"
  | "status"
  | "trigger"
  | "price"
  | "enviados"
  | "comprados"
  | "ingresos"
  | "sentTo"
  | "startsAt"
  | "endsAt"
  | "createdAt";

export type ReportSort = { key: ReportSortKey; dir: "asc" | "desc" };

export const DEFAULT_REPORT_SORT: ReportSort = { key: "createdAt", dir: "desc" };

export type ReportSummary = {
  enviados: number;
  vistos: number | null;
  comprados: number | null;
  ingresosCents: number | null;
  openRate: number | null;
  buyRate: number | null;
  revenuePerSent: number | null;
};

export type CreatorAverage = {
  n: number;
  enviados: number | null;
  vistos: number | null;
  comprados: number | null;
  ingresosCents: number | null;
};

const CANCELABLE: ReadonlySet<MassReportStatus> = new Set(["borrador", "programado", "enviando", "pausado"]);

/** Cancelar solo para pendientes, programados o en curso. Un masivo ya enviado no se deshace en OnlyFans. */
export function canCancelReportRow(row: Pick<MassReportRow, "source" | "status">): boolean {
  return row.source === "masivo" && CANCELABLE.has(row.status);
}

/** «Anular envío»: solo masivos con algún mensaje ya enviado y con su id de OnlyFans guardado. */
export function canUnsendReportRow(row: Pick<MassReportRow, "source" | "anulables">): boolean {
  return row.source === "masivo" && row.anulables > 0;
}

/** Texto de la confirmación de «Anular envío», en español llano. */
export function unsendConfirmText(row: Pick<MassReportRow, "anulables" | "status">): string {
  const fans = row.anulables === 1 ? "1 fan" : `${row.anulables} fans`;
  const stop = row.status === "enviando" || row.status === "pausado" || row.status === "programado"
    ? " También se para el envío: quienes aún no lo hayan recibido no lo recibirán."
    : "";
  return `Se borra en OnlyFans el mensaje que ya recibieron ${fans}. Quien ya lo haya leído lo ha visto. Si ha pasado mucho tiempo, puede que OnlyFans no deje anular alguno; te diremos cuáles.${stop}`;
}

/** Resumen del resultado de «Anular envío» para el aviso. */
export function unsendResultText(result: { anulados: number; fallidos: number; pendientes: number; sinId?: number; enCurso?: number }): string {
  const parts = [`Anulados en OnlyFans: ${result.anulados}.`];
  if (result.fallidos) parts.push(`No anulados: ${result.fallidos}.`);
  if (result.pendientes) parts.push(`Faltan ${result.pendientes}: pulsa «Anular envío» otra vez.`);
  if (result.sinId) parts.push(`Sin id de mensaje de OnlyFans (no se pueden anular desde aquí): ${result.sinId}.`);
  if (result.enCurso) parts.push(`Otra persona está anulando ${result.enCurso} ahora mismo: espera y mira el informe.`);
  return parts.join(" ");
}

export function canDuplicateReportRow(row: Pick<MassReportRow, "source">): boolean {
  return row.source === "masivo";
}

export function statusLabel(row: Pick<MassReportRow, "status" | "canceledBy">): string {
  const base = REPORT_STATUS_LABELS[row.status];
  if (row.status === "cancelado" && row.canceledBy?.trim()) return `${base} | por ${row.canceledBy.trim()}`;
  return base;
}

export function priceLabel(row: Pick<MassReportRow, "minPriceCents" | "maxPriceCents">): string {
  if (row.minPriceCents == null && row.maxPriceCents == null) return "Gratis";
  const min = row.minPriceCents ?? row.maxPriceCents ?? 0;
  const max = row.maxPriceCents ?? min;
  if (min === max) return dollars(min);
  return `${dollars(min)}–${dollars(max)}`;
}

export function sentToLabel(audience: { all: boolean; include: readonly string[] }, listName?: (id: string) => string): string {
  if (audience.all) return "Todos los fans";
  if (!audience.include.length) return "Sin destinatarios";
  return audience.include.map((id) => (listName ?? defaultListName)(id)).join(", ");
}

export function defaultListName(id: string): string {
  if (id.startsWith("of:")) return OF_LIST_NAMES[id.slice(3)] ?? id.slice(3);
  if (id.startsWith("list:")) return "Lista del CRM";
  return id;
}

export function triggerLabel(id: AutoTrigger | null): string | null {
  return id ? templateOf(id).label : null;
}

function dayIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export function filterReportRows(rows: readonly MassReportRow[], filter: ReportFilter, timeZone: string): MassReportRow[] {
  const q = filter.search.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.tab === "prioritarios" && row.kind !== "prioritario") return false;
    if (filter.tab === "generales" && row.kind !== "general") return false;
    if (filter.tab === "automaticos" && row.kind !== "automatico") return false;
    if (q && !`${row.name} ${row.body} ${row.sentTo} ${row.trigger ?? ""}`.toLowerCase().includes(q)) return false;
    if (filter.status !== "todos" && row.status !== filter.status) return false;
    if (filter.sender !== "todos" && (row.senderName ?? "") !== filter.sender) return false;
    if (filter.creatorId !== "todas" && row.creatorId !== filter.creatorId) return false;
    const low = row.minPriceCents == null ? 0 : row.minPriceCents / 100;
    const high = row.maxPriceCents == null ? 0 : row.maxPriceCents / 100;
    if (filter.priceMin != null && high < filter.priceMin) return false;
    if (filter.priceMax != null && low > filter.priceMax) return false;
    if (filter.from || filter.to) {
      const day = dayIn(row.sendAt ?? row.createdAt, timeZone);
      if (filter.from && day < filter.from) return false;
      if (filter.to && day > filter.to) return false;
    }
    return true;
  });
}

function sortValue(row: MassReportRow, key: ReportSortKey): string | number | null {
  switch (key) {
    case "mensaje":
      return row.body;
    case "sendAt":
      return row.sendAt;
    case "sender":
      return row.senderName;
    case "attachments":
      return row.attachments;
    case "status":
      return row.status;
    case "trigger":
      return row.trigger;
    case "price":
      return row.minPriceCents;
    case "enviados":
      return row.enviados;
    case "comprados":
      return row.comprados;
    case "ingresos":
      return row.ingresosCents;
    case "sentTo":
      return row.sentTo;
    case "startsAt":
      return row.startsAt;
    case "endsAt":
      return row.endsAt;
    case "createdAt":
      return row.createdAt;
    default: {
      const exhaustive: never = key;
      return exhaustive;
    }
  }
}

export function sortReportRows(rows: readonly MassReportRow[], sort: ReportSort): MassReportRow[] {
  const copy = [...rows];
  copy.sort((a, b) => {
    const av = sortValue(a, sort.key);
    const bv = sortValue(b, sort.key);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), "es");
    return sort.dir === "asc" ? cmp : -cmp;
  });
  return copy;
}

export function paginateReportRows<T>(rows: readonly T[], page: number, size = REPORT_PAGE_SIZE): { rows: T[]; page: number; pages: number; total: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * size;
  return { rows: rows.slice(start, start + size), page: current, pages, total: rows.length };
}

/** Resumen del filtro actual. Las métricas que OnlyFans no ata al masivo quedan en null («Sin datos»). */
export function summarizeReport(rows: readonly MassReportRow[]): ReportSummary {
  const enviados = rows.reduce((sum, row) => sum + row.enviados, 0);
  const vistos = sumOrNull(rows.map((row) => row.vistos));
  const comprados = sumOrNull(rows.map((row) => row.comprados));
  const ingresosCents = sumOrNull(rows.map((row) => row.ingresosCents));
  return {
    enviados,
    vistos,
    comprados,
    ingresosCents,
    openRate: rate(vistos, enviados),
    buyRate: rate(comprados, enviados),
    revenuePerSent: ingresosCents == null || enviados === 0 ? null : ingresosCents / enviados,
  };
}

function sumOrNull(values: Array<number | null>): number | null {
  if (values.some((value) => value == null)) return null;
  return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function rate(part: number | null, total: number): number | null {
  if (part == null || total <= 0) return null;
  return part / total;
}

/** Media de los masivos de esa creadora. Vistos/compras/ingresos: Sin datos si falta el dato de OnlyFans. */
export function creatorAverage(rows: readonly MassReportRow[], creatorId: string): CreatorAverage {
  const mine = rows.filter((row) => row.creatorId === creatorId && row.source === "masivo");
  if (mine.length === 0) return { n: 0, enviados: null, vistos: null, comprados: null, ingresosCents: null };
  const summary = summarizeReport(mine);
  return {
    n: mine.length,
    enviados: mine.length ? summary.enviados / mine.length : null,
    vistos: summary.vistos == null ? null : summary.vistos / mine.length,
    comprados: summary.comprados == null ? null : summary.comprados / mine.length,
    ingresosCents: summary.ingresosCents == null ? null : summary.ingresosCents / mine.length,
  };
}

export function formatMetric(value: number | null, kind: "int" | "money" | "pct" = "int"): string {
  if (value == null) return SIN_DATOS;
  if (kind === "money") return dollars(Math.round(value));
  if (kind === "pct") return `${Math.round(value * 1000) / 10} %`;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(1);
}

/**
 * Celda de CSV. Lo que empieza por = + - @, tabulador o retorno se abre en Excel/Sheets como fórmula:
 * se le antepone un apóstrofo para que quede como texto.
 */
export function csvEscape(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

/** CSV del filtro actual. Las métricas sin leer de OnlyFans salen como «Sin datos», no como cero. */
export function reportCsv(rows: readonly MassReportRow[]): string {
  const header = [
    "Mensaje",
    "Nombre",
    "Tipo",
    "Fecha de envío",
    "Remitente",
    "Adjuntos",
    "Estado",
    "Cancelado por",
    "Fecha cancelación",
    "Disparador",
    "Precio",
    "Enviados",
    "Vistos",
    "Comprados",
    "Ingresos",
    "Enviado a",
    "Fecha inicio",
    "Fecha fin",
    "Fecha creación",
  ];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push([
      csvEscape(row.body),
      csvEscape(row.name),
      row.kind === "automatico" ? "Automático" : MASS_KIND_LABELS[row.kind],
      row.sendAt ?? "",
      csvEscape(row.senderName ?? SIN_DATOS),
      String(row.attachments),
      csvEscape(statusLabel(row)),
      csvEscape(row.canceledBy ?? ""),
      row.canceledAt ?? "",
      csvEscape(row.trigger ?? ""),
      priceLabel(row),
      String(row.enviados),
      row.vistos == null ? SIN_DATOS : String(row.vistos),
      row.comprados == null ? SIN_DATOS : String(row.comprados),
      row.ingresosCents == null ? SIN_DATOS : dollars(row.ingresosCents),
      csvEscape(row.sentTo),
      row.startsAt ?? "",
      row.endsAt ?? "",
      row.createdAt,
    ].join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function copyNameOf(name: string): string {
  const base = name.trim() || "Masivo";
  return base.startsWith("Copia de ") ? base : `Copia de ${base}`.slice(0, 80);
}
