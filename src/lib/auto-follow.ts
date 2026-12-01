import { madridDay } from "./chat-dates.ts";

/** La ejecución real en OnlyFans queda apagada hasta un OK explícito del dueño. No hay flag que la encienda. */
export const AUTOFOLLOW_EXECUTION = false;

export const MADRID_ZONE = "Europe/Madrid";

export type AutofollowFilter = "all" | "on" | "off";

/** `null` = Sin datos (la cifra no es fiable o no hay lectura). Un `0` es un cero real. */
export type FollowCounts = {
  total: number | null;
  today: number | null;
  yesterday: number | null;
  days7: number | null;
  days30: number | null;
  lastFollowedAt: string | null;
  followingSyncedAt: string | null;
  datesComplete: boolean;
};

export type AutofollowRow = {
  creatorId: string;
  enabled: boolean;
  canChange: boolean;
  counts: FollowCounts;
};

export type AutofollowBoard = {
  canChange: boolean;
  executionEnabled: false;
  rows: AutofollowRow[];
};

function dayNumber(day: { year: number; month: number; day: number }): number {
  return Date.UTC(day.year, day.month - 1, day.day) / 86_400_000;
}

/** Días de calendario en Europe/Madrid entre `iso` y `now` (0 = hoy). Null si la fecha no vale o es futura. */
export function madridDaysAgo(iso: string, now: Date): number | null {
  const then = madridDay(iso);
  const today = madridDay(now.toISOString());
  if (!then || !today) return null;
  const days = dayNumber(today) - dayNumber(then);
  return days >= 0 ? days : null;
}

export function emptyCounts(followingSyncedAt: string | null = null): FollowCounts {
  return {
    total: null,
    today: null,
    yesterday: null,
    days7: null,
    days30: null,
    lastFollowedAt: null,
    followingSyncedAt,
    datesComplete: false,
  };
}

/**
 * Cifras de «Seguidos» ya leídos de OnlyFans.
 * Sin lectura completa: todo «Sin datos».
 * Con lectura completa: el total es real (puede ser 0).
 * Hoy / ayer / 7 días / 30 días y «último seguido» solo si todos los fans seguidos tienen fecha de follow
 * (`subscribedByData.subscribeAt`). Si falta alguna, esas columnas son «Sin datos», no un 0 inventado.
 */
export function followCountsOf(input: {
  complete: boolean;
  total: number;
  followedAt: Array<string | null | undefined>;
  followingSyncedAt?: string | null;
  now?: Date;
}): FollowCounts {
  const followingSyncedAt = input.followingSyncedAt ?? null;
  if (!input.complete) return emptyCounts(followingSyncedAt);
  const total = Number.isFinite(input.total) && input.total >= 0 ? Math.floor(input.total) : 0;
  const stamps = input.followedAt.map((value) => (typeof value === "string" && Date.parse(value) ? value : null));
  const known = stamps.filter((value): value is string => value != null);
  const datesComplete = stamps.length === total && known.length === total;
  if (total === 0) {
    return { total: 0, today: 0, yesterday: 0, days7: 0, days30: 0, lastFollowedAt: null, followingSyncedAt, datesComplete: true };
  }
  if (!datesComplete) {
    return { total, today: null, yesterday: null, days7: null, days30: null, lastFollowedAt: null, followingSyncedAt, datesComplete: false };
  }
  const now = input.now ?? new Date();
  let today = 0;
  let yesterday = 0;
  let days7 = 0;
  let days30 = 0;
  let lastMs = 0;
  let lastFollowedAt: string | null = null;
  for (const iso of known) {
    const days = madridDaysAgo(iso, now);
    if (days == null) continue;
    if (days === 0) today += 1;
    if (days === 1) yesterday += 1;
    if (days < 7) days7 += 1;
    if (days < 30) days30 += 1;
    const ms = Date.parse(iso);
    if (ms > lastMs) {
      lastMs = ms;
      lastFollowedAt = new Date(ms).toISOString();
    }
  }
  return { total, today, yesterday, days7, days30, lastFollowedAt, followingSyncedAt, datesComplete: true };
}

export function formatFollowCount(value: number | null | undefined): string {
  return value == null ? "Sin datos" : new Intl.NumberFormat("es-ES").format(value);
}

/** Fecha y hora en Europe/Madrid, p. ej. «30/11/2026, 23:43». */
export function formatMadridDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: MADRID_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(time));
}

export function formatLastFollowed(iso: string | null | undefined): string {
  return formatMadridDateTime(iso) ?? "Sin datos";
}

export function matchesCreatorQuery(name: string, handle: string | null | undefined, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase("es");
  if (!needle) return true;
  const hay = `${name} ${handle ?? ""}`.toLocaleLowerCase("es");
  return hay.includes(needle);
}

export function matchesAutofollowFilter(enabled: boolean, filter: AutofollowFilter): boolean {
  if (filter === "on") return enabled;
  if (filter === "off") return !enabled;
  return true;
}

export type AutofollowSortKey = "creator" | "total" | "today" | "yesterday" | "days7" | "days30" | "last";

export function compareAutofollowRows(
  a: { name: string; enabled: boolean; counts: FollowCounts },
  b: { name: string; enabled: boolean; counts: FollowCounts },
  key: AutofollowSortKey,
  dir: "asc" | "desc",
): number {
  const sign = dir === "asc" ? 1 : -1;
  const num = (value: number | null) => (value == null ? Number.NEGATIVE_INFINITY : value);
  let delta = 0;
  switch (key) {
    case "total":
      delta = num(a.counts.total) - num(b.counts.total);
      break;
    case "today":
      delta = num(a.counts.today) - num(b.counts.today);
      break;
    case "yesterday":
      delta = num(a.counts.yesterday) - num(b.counts.yesterday);
      break;
    case "days7":
      delta = num(a.counts.days7) - num(b.counts.days7);
      break;
    case "days30":
      delta = num(a.counts.days30) - num(b.counts.days30);
      break;
    case "last": {
      const aMs = a.counts.lastFollowedAt ? Date.parse(a.counts.lastFollowedAt) : Number.NEGATIVE_INFINITY;
      const bMs = b.counts.lastFollowedAt ? Date.parse(b.counts.lastFollowedAt) : Number.NEGATIVE_INFINITY;
      delta = aMs - bMs;
      break;
    }
    default:
      delta = a.name.localeCompare(b.name, "es", { sensitivity: "base" });
  }
  if (delta === 0 && key !== "creator") delta = a.name.localeCompare(b.name, "es", { sensitivity: "base" });
  return delta * (key === "creator" ? sign : sign);
}

/** Suma solo las cifras conocidas. Si ninguna fila tiene dato, el total es «Sin datos». */
export function sumKnown(values: Array<number | null | undefined>): number | null {
  const known = values.filter((value): value is number => value != null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}
