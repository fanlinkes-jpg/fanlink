/** Lógica del selector de rango (estilo Infloww): atajos, rejilla de meses con lunes primero y textos en español. */
import { shiftDay } from "./dashboard-insights.ts";

export const MONTHS_ES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"] as const;
export const MONTHS_SHORT_ES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"] as const;
export const WEEKDAYS_ES = ["lu", "ma", "mi", "ju", "vi", "sá", "do"] as const;

export type RangeShortcut = { id: string; label: string; from: string; to: string };

const pad = (value: number) => String(value).padStart(2, "0");
export const dayOf = (year: number, month: number, day: number) => `${year}-${pad(month + 1)}-${pad(day)}`;
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const minDay = (a: string, b: string) => (a < b ? a : b);

/**
 * Atajos: «Últimos N días» igual que OnlyFans (hoy y los N días anteriores), el año en curso y cada mes
 * hacia atrás (12 meses), sin pasar de hoy.
 */
export function rangeShortcuts(today: string): RangeShortcut[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const list: RangeShortcut[] = [
    { id: "7", label: "Últimos 7 días", from: shiftDay(today, -7), to: today },
    { id: "30", label: "Últimos 30 días", from: shiftDay(today, -30), to: today },
    { id: "90", label: "Últimos 90 días", from: shiftDay(today, -90), to: today },
    { id: "365", label: "Últimos 365 días", from: shiftDay(today, -365), to: today },
    { id: `y${year}`, label: String(year), from: `${year}-01-01`, to: today },
  ];
  for (let back = 0; back < 12; back += 1) {
    const total = year * 12 + month - back;
    const y = Math.floor(total / 12);
    const m = total % 12;
    list.push({
      id: `m${y}-${pad(m + 1)}`,
      label: y === year ? MONTHS_ES[m]! : `${MONTHS_ES[m]} ${y}`,
      from: dayOf(y, m, 1),
      to: minDay(dayOf(y, m, daysIn(y, m)), today),
    });
  }
  return list;
}

/** Id del atajo que coincide exactamente con el rango, o «custom» (Personalizado). */
export function shortcutFor(from: string, to: string, today: string): string {
  return rangeShortcuts(today).find((item) => item.from === from && item.to === to)?.id ?? "custom";
}

/** Semanas de un mes empezando en lunes; null = hueco antes del día 1 o después del último. */
export function monthGrid(year: number, month: number): Array<Array<string | null>> {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const offset = (first + 6) % 7;
  const cells: Array<string | null> = Array.from({ length: offset }, () => null);
  for (let day = 1; day <= daysIn(year, month); day += 1) cells.push(dayOf(year, month, day));
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: Array<Array<string | null>> = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

/** Mes desplazado: { year, month } con month 0-11. */
export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + month + delta;
  return { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}

/** «29 oct 2026». */
export function shortDayLabel(day: string): string {
  return `${Number(day.slice(8, 10))} ${MONTHS_SHORT_ES[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
}

/** Clic en un día: el primero fija el inicio; el segundo cierra el rango (en orden). */
export function pickDay(pending: string | null, day: string): { pending: string | null; range: { from: string; to: string } | null } {
  if (!pending) return { pending: day, range: null };
  return { pending: null, range: pending <= day ? { from: pending, to: day } : { from: day, to: pending } };
}
