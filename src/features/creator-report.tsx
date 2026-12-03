import { useEffect, useState } from "react";
import { Button, Panel } from "@/components/ui";
import { getCreatorReportPrefs, saveCreatorReportPrefs, type DashboardInsightsView } from "@/lib/of-sessions";
import { defaultReportPrefs, groupedMetrics, moveMetric, normalizeReportPrefs, REPORT_METRICS, type ReportMetric, type ReportMetricId, type ReportPrefs } from "@/lib/creator-report";
import { SIN_DATOS } from "@/lib/dashboard-config";
import { formatValue } from "@/lib/dashboard-format";
import { cn } from "@/lib/cn";

const BY_ID = new Map(REPORT_METRICS.map((metric) => [metric.id, metric]));

function formatReportValue(metric: ReportMetric, value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (metric.kind === "percentRank") return `TOP ${value} %`;
  if (metric.kind === "days") return `${Math.round(value)} días`;
  return formatValue(metric.kind, value);
}

/** Informe por creadora: métricas elegibles con interruptor y orden por arrastre, guardado por usuario. */
export function CreatorReportPanel({ view }: { view: DashboardInsightsView }) {
  const [prefs, setPrefs] = useState<ReportPrefs>(defaultReportPrefs);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ReportPrefs>(prefs);
  const [dragging, setDragging] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    getCreatorReportPrefs().then((value) => alive && setPrefs(normalizeReportPrefs(value))).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const rows = view.creatorReport;
  if (!view.agency || !rows) return null;
  const activeIds = prefs.order.filter((id) => prefs.on.includes(id));
  const groups = groupedMetrics(activeIds);
  const metrics = groups.flatMap((group) => group.metrics);
  const save = async () => {
    setSaving(true);
    try {
      setPrefs(normalizeReportPrefs(await saveCreatorReportPrefs({ data: draft })));
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };
  const toggle = (id: ReportMetricId) => setDraft((current) => ({ ...current, on: current.on.includes(id) ? current.on.filter((item) => item !== id) : current.order.filter((item) => item === id || current.on.includes(item)) }));
  return (
    <Panel title="Informe por creadora">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted">Pasa el ratón por el nombre de una métrica para ver el nombre completo y de dónde sale. «—» = {SIN_DATOS}.</p>
        <Button variant="soft" onClick={() => { setDraft(prefs); setEditing(true); }} data-testid="report-configure">Métricas</Button>
      </div>
      {metrics.length === 0 ? <p className="text-sm text-muted">No hay métricas activadas.</p> : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="min-w-full border-separate border-spacing-0 text-sm" data-testid="creator-report">
            <thead className="text-left text-[11px] text-muted">
              <tr>
                <th rowSpan={2} className="sticky left-0 z-20 whitespace-nowrap border-b border-line bg-surface px-3 py-2 text-left font-medium">Creadora</th>
                {groups.map((group) => (
                  <th key={group.id} colSpan={group.metrics.length} className="border-b border-l border-line bg-surface px-3 py-1 text-center text-[10px] font-semibold uppercase tracking-wide text-muted">{group.label}</th>
                ))}
              </tr>
              <tr>
                {metrics.map((metric) => (
                  <th key={metric.id} className="whitespace-nowrap border-b border-line bg-surface px-3 py-2 text-right font-medium" title={`${metric.label}. ${metric.source}`}>{metric.short}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const zebra = index % 2 === 1 ? "bg-black/[0.03]" : "bg-surface";
                return (
                  <tr key={row.creatorId} className={zebra} data-testid="creator-report-row">
                    <td className={cn("sticky left-0 z-10 whitespace-nowrap border-b border-line px-3 py-3 font-medium", zebra)}>{row.creatorName}</td>
                    {metrics.map((metric) => {
                      const value = row.values[metric.id];
                      const missing = value == null || !Number.isFinite(value);
                      return (
                        <td key={metric.id} className="min-w-[6.5rem] whitespace-nowrap border-b border-line px-3 py-3 text-right tabular-nums" title={missing ? `${SIN_DATOS}. ${metric.source}` : `${metric.label}. ${metric.source}`}>
                          {missing ? <span className="text-[11px] text-muted">—</span> : formatReportValue(metric, value)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-label="Métricas del informe por creadora">
          <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-surface p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-base font-semibold">Métricas del informe</h3>
              <button type="button" className="text-xs text-muted underline" onClick={() => setDraft(defaultReportPrefs())}>Restablecer</button>
            </div>
            <p className="mb-2 text-[11px] text-muted">Activa las que quieras ver y arrástralas para cambiar el orden. Se guarda para tu usuario.</p>
            <ul data-testid="report-metric-list">
              {draft.order.map((id, index) => {
                const metric = BY_ID.get(id)!;
                return (
                  <li
                    key={id}
                    draggable
                    onDragStart={() => setDragging(index)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => {
                      if (dragging != null) setDraft((current) => ({ ...current, order: moveMetric(current.order, dragging, index) }));
                      setDragging(null);
                    }}
                    className={cn("flex items-center gap-2 border-b border-line py-1.5 text-sm", dragging === index ? "opacity-50" : null)}
                  >
                    <span className="cursor-grab select-none text-muted" aria-hidden>⋮⋮</span>
                    <label className="flex flex-1 items-center gap-2">
                      <input type="checkbox" checked={draft.on.includes(id)} onChange={() => toggle(id)} />
                      <span title={metric.source}>{metric.label}</span>
                    </label>
                    <button type="button" className="px-1 text-muted" aria-label="Subir" onClick={() => setDraft((current) => ({ ...current, order: moveMetric(current.order, index, index - 1) }))}>↑</button>
                    <button type="button" className="px-1 text-muted" aria-label="Bajar" onClick={() => setDraft((current) => ({ ...current, order: moveMetric(current.order, index, index + 1) }))}>↓</button>
                  </li>
                );
              })}
            </ul>
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="soft" onClick={() => setEditing(false)}>Cancelar</Button>
              <Button onClick={() => void save()} disabled={saving}>{saving ? "Guardando…" : "Guardar"}</Button>
            </div>
          </div>
        </div>
      ) : null}
    </Panel>
  );
}
