import { canManageOfSessions, canSeeAgencyEarnings } from "../../../src/lib/access-policy.ts";
import { agencyReport, changeRatio, creatorReport, type AgencyEarningsRead, type MetricEarning, type MetricFan, type MetricTx } from "../../../src/lib/creator-metrics.ts";
import { dashboardCreatorIds } from "../../../src/lib/dashboard-config.ts";

import { isLiveChromeFailedError, isProxyRequiredError, isSupervisorStoppedError, LIVE_CHROME_FAILED_LABEL, PROXY_REQUIRED_LABEL, SUPERVISOR_STOPPED_LABEL } from "../sessions/browser-supervisor.ts";

export type DashboardAlert = { kind: "session" | "sync" | "whale" | "drop" | "proxy"; text: string };

export type DashboardFan = MetricFan & {
  fanKey: string;
  handle: string | null;
  displayName: string | null;
  spentCents: number | null;
};

export type DashboardCreatorRead = {
  creatorId: string;
  earningsSyncedAt: string | null;
  fansSyncedAt: string | null;
  lastStatus: string;
  lastReason: string | null;
  earnings: MetricEarning[];
  fans: DashboardFan[];
  transactions: MetricTx[];
};

/** La vista que arma listDashboardView. Una cuenta fuera de las asignadas no entra. */
export function dashboardViewFor(input: {
  access: { role: "owner" | "member"; creatorIds: string[]; perms?: readonly string[]; roles?: readonly string[]; level?: string | null };
  accounts: Array<{ id: string; creatorId: string | null; label: string; status: string; connection: string; lastError?: string | null; paused?: boolean }>;
  reads: DashboardCreatorRead[];
  pauses: Array<{ accountId: string; reason: string }>;
  now: Date;
  /** Creadoras borradas cuya facturación histórica sigue en el panel. */
  archivedCreatorIds?: string[];
}): {
  role: "owner" | "member";
  dayGrossCents: number | null;
  monthGrossCents: number | null;
  /** La cifra no incluye alguna cuenta en error o no disponible. */
  dayGrossPartial: boolean;
  monthGrossPartial: boolean;
  activeFans: number | null;
  alerts: DashboardAlert[];
} {
  const ids = [...new Set([...dashboardCreatorIds(input.access, input.accounts), ...(input.archivedCreatorIds ?? [])])];
  const visible = input.accounts.filter((account) => account.creatorId && ids.includes(account.creatorId));
  const reads = input.reads.filter((row) => ids.includes(row.creatorId));
  const byCreator = new Map(reads.map((row) => [row.creatorId, row]));
  const owner = canSeeAgencyEarnings(input.access);
  const pausedAccountIds = new Set(input.pauses.map((row) => row.accountId));
  const archived = new Set(input.archivedCreatorIds ?? []);
  const agencyReads: AgencyEarningsRead[] = owner
    ? reads.map((row) => {
        const account = input.accounts.find((item) => item.creatorId === row.creatorId);
        const manual = account?.paused === true;
        const waiting = Boolean(account && pausedAccountIds.has(account.id));
        return {
          transactions: row.transactions,
          earnings: row.earnings,
          earningsSyncedAt: row.earningsSyncedAt,
          lastStatus: row.lastStatus,
          archived: archived.has(row.creatorId),
          paused: manual || waiting,
          // Espera por límite (sin pausa manual): sigue contando como fallo y deja la cifra «Parcial».
          waiting: waiting && !manual,
          unavailable: account?.connection === "login_required" || account?.status === "expired",
        };
      })
    : [];
  const fans = reads.flatMap((row) => row.fans);
  const fansSynced = reads.some((row) => row.fansSyncedAt);
  // Por creadora se prefiere el gráfico que cubre el periodo; archivadas, pausadas o que siempre fallan no bloquean «Sin datos».
  const day = agencyReport({ now: input.now, period: "day", reads: agencyReads, fans, fansSynced });
  const month = agencyReport({ now: input.now, period: "month", reads: agencyReads, fans, fansSynced });
  const whales = reads.flatMap((row) =>
    row.fans
      .filter((fan) => fan.renewAuto === false && fan.spentCents != null && fan.spentCents >= 10_000)
      .map((fan) => fan.displayName ?? fan.handle ?? fan.fanKey),
  );
  const drops = owner
    ? visible.flatMap((account) => {
        const read = account.creatorId ? byCreator.get(account.creatorId) : undefined;
        if (!read) return [];
        const report = creatorReport({
          now: input.now,
          period: "month",
          earningsSynced: Boolean(read.earningsSyncedAt),
          earningsSyncedAt: read.earningsSyncedAt,
          fansSynced: Boolean(read.fansSyncedAt),
          transactions: read.transactions,
          earnings: read.earnings,
          fans: read.fans,
        });
        const ratio = changeRatio(report.grossCents, report.previousGrossCents);
        if (ratio == null || ratio >= 0) return [];
        return [{ name: account.label }];
      })
    : [];
  const alerts = dashboardAlerts({
      includeSessionAlerts: canManageOfSessions(input.access),
      sessions: visible.map((account) => ({ name: account.label, status: account.status, connection: account.connection, lastError: account.lastError })),
      syncs: visible.flatMap((account) => {
        const read = account.creatorId ? byCreator.get(account.creatorId) : undefined;
        if (!read) return [];
        return [{ name: account.label, status: read.lastStatus, reason: read.lastReason }];
      }),
      whalesAtRisk: owner ? whales : [],
      drops,
      pauses: input.pauses.flatMap((pause) => {
        const account = visible.find((item) => item.id === pause.accountId);
        return account ? [{ name: account.label, reason: pause.reason }] : [];
      }),
    });
  const partial = owner && (day.partial || month.partial);
  if (partial) alerts.unshift({ kind: "sync", text: "Cifra parcial: falta alguna cuenta" });
  return {
    role: input.access.role,
    dayGrossCents: owner ? day.grossCents : null,
    monthGrossCents: owner ? month.grossCents : null,
    dayGrossPartial: owner && day.partial,
    monthGrossPartial: owner && month.partial,
    // El chatter ve el recuento. Los euros y el resto de agregados quedan en la dueña.
    activeFans: month.activeFans,
    alerts,
  };
}

export function dashboardAlerts(input: {
  sessions: Array<{ name: string; status: string; connection: string; lastError?: string | null }>;
  syncs: Array<{ name: string; status: string; reason: string | null }>;
  whalesAtRisk: string[];
  drops: Array<{ name: string }>;
  pauses?: Array<{ name: string; reason: string }>;
  includeSessionAlerts?: boolean;
}): DashboardAlert[] {
  const alerts: DashboardAlert[] = [];
  if (input.includeSessionAlerts !== false) {
    for (const session of input.sessions) {
      if (isProxyRequiredError(session.lastError)) {
        alerts.push({ kind: "proxy", text: `${session.name}: ${PROXY_REQUIRED_LABEL}` });
      }
      if (isSupervisorStoppedError(session.lastError)) {
        alerts.push({ kind: "session", text: `${session.name}: ${SUPERVISOR_STOPPED_LABEL}` });
      }
      if (isLiveChromeFailedError(session.lastError)) {
        alerts.push({ kind: "session", text: `${session.name}: ${LIVE_CHROME_FAILED_LABEL}` });
      }
      if (session.status === "expired" || session.connection === "login_required") {
        alerts.push({ kind: "session", text: `${session.name}: sesión caducada. Pulsa Reconectar.` });
      }
    }
  }
  for (const sync of input.syncs) {
    if (sync.status === "error") {
      alerts.push({ kind: "sync", text: `${sync.name}: sincronización fallida. ${sync.reason ?? "Sin detalle"}` });
    }
  }
  for (const pause of input.pauses ?? []) {
    alerts.push({ kind: "sync", text: `${pause.name}: en pausa. ${pause.reason}` });
  }
  for (const name of input.whalesAtRisk) {
    alerts.push({ kind: "whale", text: `${name}: ballena en riesgo.` });
  }
  for (const drop of input.drops) {
    alerts.push({ kind: "drop", text: `${drop.name}: los ingresos bajan frente al periodo anterior.` });
  }
  return alerts;
}
