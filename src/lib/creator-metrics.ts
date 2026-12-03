export type MetricPeriod = "day" | "week" | "month";

export type MetricTx = {
  occurredAt: string;
  grossCents: number;
  netCents: number | null;
  kind: string;
};

export type MetricEarning = {
  day: string;
  kind: string;
  amountCents: number;
  /** Cuándo se guardó la fila (of_earning.synced_at). El gráfico cubre solo hasta esa hora. */
  syncedAt?: string | null;
};

export type MetricFan = {
  status: "active" | "expired";
  subscribedAt: string | null;
  renewAuto: boolean | null;
};

export type CreatorMetricReport = {
  grossCents: number | null;
  netCents: number | null;
  previousGrossCents: number | null;
  previousNetCents: number | null;
  byKind: Array<{ kind: string; grossCents: number }>;
  series: Array<{ label: string; grossCents: number; netCents: number | null }>;
  activeFans: number | null;
  newFans: number | null;
  expiredFans: number | null;
  renewalRatio: number | null;
  arpuCents: number | null;
};

const PART_KINDS = new Set(["subscription", "tip", "message", "post", "renewal", "stream", "referral"]);

export type AgencyEarningsRead = {
  transactions?: MetricTx[] | null;
  earnings?: MetricEarning[] | null;
  earningsSyncedAt?: string | null;
  /** Creadora borrada o archivada: no puede dejar la agencia en «Sin datos». */
  archived?: boolean;
  /** Cuenta en pausa: no puede dejar la agencia en «Sin datos». */
  paused?: boolean;
  /**
   * Espera temporal por límite o bloqueo de OnlyFans (429, firma rechazada…), sin pausa manual.
   * Sigue sin dejar la agencia en «Sin datos», pero cuenta como fallo: sin datos del periodo, la cifra es «Parcial».
   */
  waiting?: boolean;
  /** last_status de la última lectura (p. ej. "error"). */
  lastStatus?: string | null;
  /** Sesión caducada o no disponible (login_required, expired). */
  unavailable?: boolean;
};

/**
 * El gráfico cubre el periodo solo si hay filas de of_earning con día dentro.
 * No se usa earnings_synced_at: la lectura pasiva también lo escribe cuando
 * solo capta movimientos, y un sello de hoy no significa que el gráfico cubra hoy.
 */
export function chartCoversPeriod(input: {
  now: Date;
  period: MetricPeriod;
  earnings: MetricEarning[];
  earningsSyncedAt?: string | null;
  range?: { start: Date; end: Date };
}): boolean {
  if (input.earnings.length === 0) return false;
  const { start, end } = input.range ?? bounds(input.now, input.period);
  return lastChartDayInRange(input.earnings, start, end) != null;
}

function lastChartDayInRange(earnings: MetricEarning[], start: Date, end: Date): string | null {
  const first = madridDay(start.toISOString());
  const last = madridDay(new Date(end.getTime() - 1).toISOString());
  let latest: string | null = null;
  for (const row of earnings) {
    if (row.day >= first && row.day <= last && (latest == null || row.day > latest)) latest = row.day;
  }
  return latest;
}

function dayAfter(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return madridMidnight(year ?? 2026, month ?? 1, (date ?? 1) + 1);
}

function dayStartOf(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return madridMidnight(year ?? 2026, month ?? 1, date ?? 1);
}

/**
 * Hasta qué instante cuenta el gráfico. Su último día solo vale hasta la hora a la que se guardó (of_earning.synced_at):
 * lo que entra después, en movimientos, se suma. Sin hora guardada, el día entero.
 */
function chartCutoff(earnings: MetricEarning[], lastDay: string, chartEnd: Date): Date {
  const stamps = earnings
    .filter((row) => row.day === lastDay && row.syncedAt)
    .map((row) => Date.parse(row.syncedAt ?? ""))
    .filter((value) => Number.isFinite(value));
  if (stamps.length === 0) return chartEnd;
  const synced = Math.max(...stamps);
  return new Date(Math.min(Math.max(synced, dayStartOf(lastDay).getTime()), chartEnd.getTime()));
}

type PeriodMoney = {
  grossCents: number | null;
  netCents: number | null;
  byKind: Array<{ kind: string; grossCents: number }>;
  series: Array<{ label: string; grossCents: number; netCents: number | null }>;
  /** El periodo está cubierto sin huecos: gráfico día a día. Solo con movimientos no se puede saber, y no cuenta. */
  complete: boolean;
};

/** Gráfico hasta su último día cubierto (y hasta su hora de guardado) y movimientos después, sin contar doble. */
function periodMoney(earnings: MetricEarning[], transactions: MetricTx[], start: Date, end: Date): PeriodMoney {
  const lastDay = lastChartDayInRange(earnings, start, end);
  const txs = transactions.filter((row) => inRange(row.occurredAt, start, end));
  if (lastDay) {
    const dayEnd = dayAfter(lastDay);
    const chartEnd = dayEnd.getTime() < end.getTime() ? dayEnd : end;
    const cut = chartCutoff(earnings, lastDay, chartEnd);
    // Si el corte es la hora de guardado del gráfico, un movimiento justo en ese milisegundo ya pudo entrar en el gráfico:
    // solo cuenta lo estrictamente posterior. Si el corte es el fin del día del gráfico, ese instante ya es del día siguiente.
    const stampCut = cut.getTime() < chartEnd.getTime();
    const later = transactions.filter((row) => inRange(row.occurredAt, cut, end) && (!stampCut || Date.parse(row.occurredAt) > cut.getTime()));
    const grossCents = chartGross(earnings, start, chartEnd) + sum(later, (row) => row.grossCents);
    const chartParts = chartKindBreakdown(earnings, start, chartEnd);
    let byKind: Array<{ kind: string; grossCents: number }>;
    if (chartParts.length > 0) {
      byKind = mergeKindBreakdowns([chartParts, kindBreakdown(later)]);
    } else {
      // El gráfico solo trae el total: los tipos salen de los movimientos, y solo si cuadran con ese total.
      const fromTxs = kindBreakdown(txs);
      byKind = sum(fromTxs, (row) => row.grossCents) === grossCents ? fromTxs : [];
    }
    const series = mergeSeries([seriesFromEarnings(earnings, start, chartEnd), later.length > 0 ? seriesFrom(later, cut, end) : []]);
    const have = new Set(earnings.map((row) => row.day));
    const complete = fillDays(start, dayEnd).every((day) => have.has(day));
    return { grossCents, netCents: null, byKind, series, complete };
  }
  if (txs.length > 0) {
    return {
      grossCents: sum(txs, (row) => row.grossCents),
      netCents: periodNet(txs),
      byKind: kindBreakdown(txs),
      series: seriesFrom(txs, start, end),
      // Sin gráfico no se sabe si los movimientos guardados tienen huecos (la lectura pasiva capta lo que cargue la página;
      // un movimiento anterior al inicio no prueba que el periodo esté entero). No es completo: sin %.
      complete: false,
    };
  }
  return { grossCents: null, netCents: null, byKind: [], series: [], complete: false };
}

export function creatorReport(input: {
  now: Date;
  period: MetricPeriod;
  transactions: MetricTx[];
  earnings: MetricEarning[];
  fans: MetricFan[];
  earningsSynced: boolean;
  fansSynced: boolean;
  earningsSyncedAt?: string | null;
}): CreatorMetricReport {
  const { start, end, previousStart } = bounds(input.now, input.period);
  const current = periodMoney(input.earnings, input.transactions, start, end);
  const previous = periodMoney(input.earnings, input.transactions, previousStart, start);
  // Sin % si el periodo anterior no está completo (sin gráfico día a día que lo cubra).
  const previousGrossCents = previous.complete ? previous.grossCents : null;
  const previousNetCents = previousGrossCents == null ? null : previous.netCents;
  const activeFans = input.fansSynced ? input.fans.filter((fan) => fan.status === "active").length : null;
  const expiredFans = input.fansSynced ? input.fans.filter((fan) => fan.status === "expired").length : null;
  const newFans = input.fansSynced
    ? input.fans.filter((fan) => fan.subscribedAt != null && inRange(fan.subscribedAt, start, end)).length
    : null;
  const knownRenew = input.fans.filter((fan) => fan.renewAuto != null);
  const renewalRatio = input.fansSynced && knownRenew.length > 0
    ? knownRenew.filter((fan) => fan.renewAuto === true).length / knownRenew.length
    : null;
  const arpuCents = current.grossCents != null && activeFans != null && activeFans > 0 ? Math.round(current.grossCents / activeFans) : null;
  return {
    grossCents: current.grossCents,
    netCents: current.netCents,
    previousGrossCents,
    previousNetCents,
    byKind: current.byKind,
    series: current.series,
    activeFans,
    newFans,
    expiredFans,
    renewalRatio,
    arpuCents,
  };
}

/**
 * Una cuenta tiene datos de ingresos en el periodo si el gráfico cubre ese
 * periodo (aunque sea de ceros) o hay movimientos en él. En el total de la
 * agencia, si alguna cuenta exigida no los tiene, no se publica un 0 $ (es «Sin datos»).
 */
export function accountHasEarningsData(input: {
  now: Date;
  period: MetricPeriod;
  transactions: MetricTx[];
  earnings: MetricEarning[];
  earningsSyncedAt?: string | null;
  /** Rango propio (p. ej. el del Resumen). Sin él, el del periodo. */
  range?: { start: Date; end: Date };
}): boolean {
  const { start, end } = input.range ?? bounds(input.now, input.period);
  if (chartCoversPeriod({ now: input.now, period: input.period, earnings: input.earnings, range: { start, end } })) return true;
  return input.transactions.some((row) => inRange(row.occurredAt, start, end));
}

/**
 * No se exige gráfico ni movimientos a cuentas borradas/archivadas, en pausa,
 * o que no se pueden leer (error persistente, sesión caducada). Sí pueden
 * sumar si traen datos del periodo, pero no dejan la agencia en «Sin datos».
 */
export function skipAgencyEarningsReady(row: AgencyEarningsRead): boolean {
  if (row.archived || row.paused || row.unavailable) return true;
  const status = (row.lastStatus ?? "").toLowerCase();
  return status === "error";
}

function rowHasEarningsData(now: Date, period: MetricPeriod, row: AgencyEarningsRead): boolean {
  return accountHasEarningsData({
    now,
    period,
    transactions: row.transactions ?? [],
    earnings: row.earnings ?? [],
  });
}

/** Las cuentas exigidas del agregado tienen datos de ingresos en el periodo. Sin lecturas, no. */
export function agencyEarningsReady(
  now: Date,
  period: MetricPeriod,
  reads: AgencyEarningsRead[],
): boolean {
  const required = reads.filter((row) => !skipAgencyEarningsReady(row));
  if (required.length === 0) return reads.some((row) => rowHasEarningsData(now, period, row));
  return required.every((row) => rowHasEarningsData(now, period, row));
}

/**
 * Cuenta que falla de verdad (error, sesión no disponible o espera por límite).
 * Borradas, archivadas y en pausa manual no cuentan como fallo.
 */
export function readFailing(row: AgencyEarningsRead): boolean {
  if (row.archived) return false;
  if (row.waiting === true) return true;
  if (row.paused) return false;
  return row.unavailable === true || (row.lastStatus ?? "").toLowerCase() === "error";
}

/** Cuenta en error o no disponible, sin datos del periodo: la cifra de la agencia es parcial. */
export function agencyEarningsPartial(
  now: Date,
  period: MetricPeriod,
  reads: AgencyEarningsRead[],
): boolean {
  return reads.some((row) => readFailing(row) && !rowHasEarningsData(now, period, row));
}

export type AgencyMetricReport = CreatorMetricReport & { partial: boolean };

/** Total de la agencia: por creadora, gráfico hasta su último día cubierto y movimientos después. */
export function agencyReport(input: {
  now: Date;
  period: MetricPeriod;
  reads: AgencyEarningsRead[];
  fans?: MetricFan[];
  fansSynced?: boolean;
}): AgencyMetricReport {
  const ready = agencyEarningsReady(input.now, input.period, input.reads);
  const reports = input.reads.map((row) =>
    creatorReport({
      now: input.now,
      period: input.period,
      transactions: row.transactions ?? [],
      earnings: row.earnings ?? [],
      earningsSynced: Boolean(row.earningsSyncedAt) || (row.earnings ?? []).length > 0,
      earningsSyncedAt: row.earningsSyncedAt,
      fans: [],
      fansSynced: false,
    }),
  );
  const counted = reports.filter((_, index) => {
    const row = input.reads[index];
    if (!row) return false;
    if (skipAgencyEarningsReady(row) && !rowHasEarningsData(input.now, input.period, row)) return false;
    return true;
  });
  const grossCents = ready ? reports.reduce((total, row) => total + (row.grossCents ?? 0), 0) : null;
  const previousGrossCents =
    ready && counted.every((row) => row.previousGrossCents != null)
      ? counted.reduce((total, row) => total + (row.previousGrossCents ?? 0), 0)
      : null;
  const netCents =
    ready && reports.every((row) => row.grossCents == null || row.netCents != null)
      ? reports.reduce((total, row) => total + (row.netCents ?? 0), 0)
      : null;
  const previousNetCents =
    previousGrossCents != null && counted.every((row) => row.previousNetCents != null)
      ? counted.reduce((total, row) => total + (row.previousNetCents ?? 0), 0)
      : null;
  const byKind = ready ? mergeKindBreakdowns(reports.map((row) => row.byKind)) : [];
  const series = ready ? mergeSeries(reports.map((row) => row.series)) : [];
  const fans = creatorReport({
    now: input.now,
    period: input.period,
    transactions: [],
    earnings: [],
    fans: input.fans ?? [],
    earningsSynced: false,
    fansSynced: input.fansSynced ?? false,
  });
  return {
    grossCents,
    netCents,
    previousGrossCents,
    previousNetCents,
    byKind,
    series,
    activeFans: fans.activeFans,
    newFans: fans.newFans,
    expiredFans: fans.expiredFans,
    renewalRatio: fans.renewalRatio,
    arpuCents: grossCents != null && fans.activeFans != null && fans.activeFans > 0 ? Math.round(grossCents / fans.activeFans) : null,
    partial: ready && agencyEarningsPartial(input.now, input.period, input.reads),
  };
}

export function changeRatio(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return (current - previous) / previous;
}

/**
 * Bruto de un tipo ya sincronizado: sale del mismo cálculo que el total del periodo (gráfico hasta su hora de guardado
 * y movimientos después). Si el gráfico solo trae el total y los tipos de los movimientos no cuadran con él, no hay
 * desglose. Sin fila del tipo, null: un cero no se inventa.
 */
export function syncedKindGross(input: {
  now: Date;
  period: MetricPeriod;
  kind: string;
  transactions: MetricTx[];
  earnings: MetricEarning[];
  earningsSynced: boolean;
  earningsSyncedAt?: string | null;
}): number | null {
  const { start, end } = bounds(input.now, input.period);
  const money = periodMoney(input.earnings, input.transactions, start, end);
  return money.byKind.find((row) => row.kind === input.kind)?.grossCents ?? null;
}

export function agencySyncedKindGross(input: {
  now: Date;
  period: MetricPeriod;
  kind: string;
  reads: AgencyEarningsRead[];
}): number | null {
  if (!agencyEarningsReady(input.now, input.period, input.reads)) return null;
  let total = 0;
  let any = false;
  for (const row of input.reads) {
    const value = syncedKindGross({
      now: input.now,
      period: input.period,
      kind: input.kind,
      transactions: row.transactions ?? [],
      earnings: row.earnings ?? [],
      earningsSynced: Boolean(row.earningsSyncedAt) || (row.earnings ?? []).length > 0,
      earningsSyncedAt: row.earningsSyncedAt,
    });
    if (value != null) {
      total += value;
      any = true;
    }
  }
  return any ? total : null;
}

function mergeKindBreakdowns(
  lists: Array<Array<{ kind: string; grossCents: number }>>,
): Array<{ kind: string; grossCents: number }> {
  const map = new Map<string, number>();
  for (const list of lists) {
    for (const row of list) {
      map.set(row.kind, (map.get(row.kind) ?? 0) + row.grossCents);
    }
  }
  return [...map.entries()].map(([kind, grossCents]) => ({ kind, grossCents })).sort((a, b) => b.grossCents - a.grossCents);
}

function mergeSeries(
  lists: Array<Array<{ label: string; grossCents: number; netCents: number | null }>>,
): Array<{ label: string; grossCents: number; netCents: number | null }> {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const point of list) {
      if (seen.has(point.label)) continue;
      seen.add(point.label);
      labels.push(point.label);
    }
  }
  return labels.map((label) => {
    const points = lists.flatMap((list) => list.filter((point) => point.label === label));
    const grossCents = points.reduce((total, point) => total + point.grossCents, 0);
    const netCents = points.length > 0 && points.every((point) => point.netCents != null)
      ? points.reduce((total, point) => total + (point.netCents ?? 0), 0)
      : null;
    return { label, grossCents, netCents };
  });
}

const MADRID = "Europe/Madrid";

function bounds(now: Date, period: MetricPeriod): { start: Date; end: Date; previousStart: Date } {
  const end = new Date(now);
  const today = madridParts(now);
  if (period === "day") {
    const start = madridMidnight(today.year, today.month, today.day);
    const previous = madridParts(new Date(start.getTime() - 86_400_000));
    return { start, end, previousStart: madridMidnight(previous.year, previous.month, previous.day) };
  }
  if (period === "week") {
    const start = madridMidnight(today.year, today.month, today.day - 6);
    const previous = madridParts(new Date(start.getTime() - 7 * 86_400_000));
    return { start, end, previousStart: madridMidnight(previous.year, previous.month, previous.day) };
  }
  const start = madridMidnight(today.year, today.month, 1);
  const previous = madridParts(new Date(start.getTime() - 86_400_000));
  return { start, end, previousStart: madridMidnight(previous.year, previous.month, 1) };
}

function madridParts(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: MADRID,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}

function madridOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: MADRID,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"), pick("second"));
  return asUtc - utcMs;
}

function madridMidnight(year: number, month: number, day: number): Date {
  const guess = Date.UTC(year, month - 1, day);
  return new Date(guess - madridOffsetMs(guess));
}

function madridDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: MADRID, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function periodNet(rows: MetricTx[]): number | null {
  if (rows.length === 0 || rows.some((row) => row.netCents == null)) return null;
  return sum(rows, (row) => row.netCents ?? 0);
}

function inRange(iso: string, start: Date, end: Date): boolean {
  const time = Date.parse(iso);
  return Number.isFinite(time) && time >= start.getTime() && time < end.getTime();
}

function sum<T>(rows: T[], pick: (row: T) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}

function chartGross(rows: MetricEarning[], start: Date, end: Date): number {
  const first = madridDay(start.toISOString());
  const last = madridDay(new Date(end.getTime() - 1).toISOString());
  const inside = (day: string) => day >= first && day <= last;
  const parts = rows.filter((row) => row.kind !== "total" && inside(row.day));
  const totals = rows.filter((row) => row.kind === "total" && inside(row.day));
  const source = parts.length > 0 ? parts : totals;
  return source.reduce((total, row) => total + row.amountCents, 0);
}

function kindBreakdown(rows: MetricTx[]): Array<{ kind: string; grossCents: number }> {
  const map = new Map<string, number>();
  for (const row of rows) {
    if (!PART_KINDS.has(row.kind)) continue;
    map.set(row.kind, (map.get(row.kind) ?? 0) + row.grossCents);
  }
  return [...map.entries()].map(([kind, grossCents]) => ({ kind, grossCents })).sort((a, b) => b.grossCents - a.grossCents);
}

/** Desglose por tipo del gráfico (solo los tipos de las partes; `total` no es un tipo). Sin partes, vacío: no se inventa. */
function chartKindBreakdown(rows: MetricEarning[], start: Date, end: Date): Array<{ kind: string; grossCents: number }> {
  const first = madridDay(start.toISOString());
  const last = madridDay(new Date(end.getTime() - 1).toISOString());
  const map = new Map<string, number>();
  for (const row of rows) {
    if (!PART_KINDS.has(row.kind) || row.day < first || row.day > last) continue;
    map.set(row.kind, (map.get(row.kind) ?? 0) + row.amountCents);
  }
  return [...map.entries()].map(([kind, grossCents]) => ({ kind, grossCents })).sort((a, b) => b.grossCents - a.grossCents);
}

function seriesFrom(rows: MetricTx[], start: Date, end: Date): Array<{ label: string; grossCents: number; netCents: number | null }> {
  const buckets = new Map<string, MetricTx[]>();
  for (const row of rows) {
    const label = madridDay(row.occurredAt);
    const list = buckets.get(label) ?? [];
    list.push(row);
    buckets.set(label, list);
  }
  return fillDays(start, end).map((label) => {
    const list = buckets.get(label) ?? [];
    return {
      label,
      grossCents: list.reduce((total, row) => total + row.grossCents, 0),
      netCents: periodNet(list),
    };
  });
}

function seriesFromEarnings(rows: MetricEarning[], start: Date, end: Date): Array<{ label: string; grossCents: number; netCents: number | null }> {
  return fillDays(start, end).map((label) => ({
    label,
    grossCents: chartGross(rows.filter((row) => row.day === label), start, end),
    netCents: null,
  }));
}

function fillDays(start: Date, end: Date): string[] {
  const days: string[] = [];
  const last = madridDay(new Date(end.getTime() - 1).toISOString());
  let cursor = madridDay(start.toISOString());
  while (cursor <= last && days.length < 40) {
    days.push(cursor);
    const [year, month, day] = cursor.split("-").map(Number);
    cursor = madridDay(madridMidnight(year ?? 2026, month ?? 1, (day ?? 1) + 1).toISOString());
  }
  return days;
}
