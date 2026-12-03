import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link } from "@tanstack/react-router";
import { Badge, Button, Field, Select } from "@/components/ui";
import { MassEditor, Modal, TZ } from "@/features/mass-editor";
import { useCrm } from "@/lib/crm";
import { cancelMass, copyMassWizard, listMassReport, unsendMass, type MassReportRow } from "@/lib/mass-wizard-api";
import { MassReportActions } from "@/features/mass-report-actions";
import { dollars } from "@/lib/ppv-suggest";
import {
  creatorAverage,
  EMPTY_REPORT_FILTER,
  filterReportRows,
  formatMetric,
  OF_METRIC_NOTE,
  paginateReportRows,
  priceLabel,
  reportCsv,
  REPORT_PAGE_SIZE,
  REPORT_STATUS_LABELS,
  SIN_DATOS,
  sortReportRows,
  statusLabel,
  summarizeReport,
  type ReportFilter,
  type ReportSort,
  type ReportSortKey,
  type ReportTab,
  DEFAULT_REPORT_SORT,
  unsendConfirmText,
  unsendResultText,
} from "@/lib/mass/report";
import { MASS_KIND_LABELS, type MassWizard } from "@/lib/mass/wizard";

const TABS: Array<{ id: ReportTab; label: string }> = [
  { id: "prioritarios", label: "Prioritarios" },
  { id: "generales", label: "Generales" },
  { id: "automaticos", label: "Automáticos" },
];

const COLUMNS: Array<{ key: ReportSortKey; label: string }> = [
  { key: "mensaje", label: "Mensaje" },
  { key: "sendAt", label: "Fecha de envío" },
  { key: "sender", label: "Remitente" },
  { key: "status", label: "Estado" },
  { key: "price", label: "Precio" },
  { key: "enviados", label: "Enviados" },
];

function fmt(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("es-ES", { timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

export function MassReportScreen({ focusId }: { focusId: string | null }) {
  const creators = useCrm((s) => s.creators);
  const [rows, setRows] = useState<MassReportRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ReportFilter>(EMPTY_REPORT_FILTER);
  const [sort, setSort] = useState<ReportSort>(DEFAULT_REPORT_SORT);
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(focusId);
  const [confirm, setConfirm] = useState<MassReportRow | null>(null);
  const [unsendRow, setUnsendRow] = useState<MassReportRow | null>(null);
  const [copy, setCopy] = useState<{ creatorId: string; wizard: MassWizard } | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    void listMassReport()
      .then((view) => {
        setRows(view.rows);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "No se ha podido leer el informe"));
  }, []);
  useEffect(reload, [reload]);
  useEffect(() => {
    if (focusId) {
      setOpenId(focusId);
      const hit = rows.find((row) => row.id === focusId);
      if (hit) setFilter((current) => ({ ...current, tab: hit.kind === "prioritario" ? "prioritarios" : hit.kind === "automatico" ? "automaticos" : "generales" }));
    }
  }, [focusId, rows]);

  const set = (patch: Partial<ReportFilter>) => {
    setFilter((current) => ({ ...current, ...patch }));
    setPage(1);
  };
  const filtered = useMemo(() => sortReportRows(filterReportRows(rows, filter, TZ), sort), [rows, filter, sort]);
  const paged = paginateReportRows(filtered, page);
  const summary = summarizeReport(filtered);
  const senders = useMemo(() => [...new Set(rows.map((row) => row.senderName).filter((name): name is string => Boolean(name)))].sort(), [rows]);
  const creatorIds = useMemo(() => [...new Set(rows.map((row) => row.creatorId))], [rows]);
  const creatorName = (id: string) => creators.find((creator) => creator.id === id)?.name ?? id;
  const numOrNull = (value: string) => (value.trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value));

  function toggleSort(key: ReportSortKey) {
    setSort((current) => current.key === key ? { key, dir: current.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "createdAt" || key === "sendAt" ? "desc" : "asc" });
  }

  function exportCsv() {
    const blob = new Blob([reportCsv(filtered)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "informe-masivos.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function doCancel() {
    if (!confirm) return;
    setBusy(true);
    try {
      await cancelMass({ data: { id: confirm.id } });
      toast.success("El envío se ha parado. Quienes ya lo recibieron siguen teniéndolo.");
      setConfirm(null);
      reload();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido cancelar");
    } finally {
      setBusy(false);
    }
  }

  async function doUnsend() {
    if (!unsendRow) return;
    setBusy(true);
    try {
      const result = await unsendMass({ data: { id: unsendRow.id, confirmed: true } });
      const text = unsendResultText(result);
      const why = result.reason ? ` Motivo: ${result.reason}` : "";
      const stopped = result.colaParada ? " El envío de los que faltaban se ha parado." : "";
      if (result.anulados > 0 && result.fallidos === 0) toast.success(`${text}${stopped}`);
      else toast.error(`${text}${why}${stopped}`);
      setUnsendRow(null);
      reload();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido anular");
    } finally {
      setBusy(false);
    }
  }

  async function doDuplicate(row: MassReportRow) {
    setBusy(true);
    try {
      setCopy(await copyMassWizard({ data: { id: row.id } }));
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido duplicar");
    } finally {
      setBusy(false);
    }
  }

  if (copy) {
    return (
      <MassEditor
        initial={copy}
        onClose={(savedId) => {
          setCopy(null);
          if (savedId) {
            setOpenId(savedId);
            reload();
          }
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Informe de masivos</h1>
        <p className="text-sm text-muted">Tus masivos y automáticos, en un vistazo. {OF_METRIC_NOTE}</p>
      </div>

      <div className="flex gap-6 border-b border-line text-sm" role="tablist">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={filter.tab === tab.id} onClick={() => set({ tab: tab.id })} className={`-mb-px pb-2.5 font-display text-[14px] font-semibold ${filter.tab === tab.id ? "border-b-2 border-primary text-primary" : "text-muted hover:text-fg"}`}>
            {tab.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Enviados" value={formatMetric(summary.enviados)} />
        <Stat label="Vistos" value={formatMetric(summary.vistos)} hint={summary.vistos == null ? "Aún no disponible" : undefined} />
        <Stat label="Comprados" value={formatMetric(summary.comprados)} hint={summary.comprados == null ? "Aún no disponible" : undefined} />
        <Stat label="Ingresos" value={formatMetric(summary.ingresosCents, "money")} hint={summary.ingresosCents == null ? "Aún no disponible" : undefined} />
      </div>

      <div className="flex flex-wrap items-end gap-2 text-xs text-muted">
        <Field value={filter.search} onChange={(event) => set({ search: event.target.value })} placeholder="Buscar mensaje" aria-label="Buscar mensaje" className="w-56" />
        <label>
          Estado
          <Select value={filter.status} onChange={(event) => set({ status: event.target.value as ReportFilter["status"] })} className="mt-1 block" aria-label="Estado">
            <option value="todos">Todos</option>
            {Object.entries(REPORT_STATUS_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </label>
        <label>
          Remitente
          <Select value={filter.sender} onChange={(event) => set({ sender: event.target.value })} className="mt-1 block" aria-label="Remitente">
            <option value="todos">Todos</option>
            {senders.map((name) => <option key={name} value={name}>{name}</option>)}
          </Select>
        </label>
        <label>
          Creadora
          <Select value={filter.creatorId} onChange={(event) => set({ creatorId: event.target.value })} className="mt-1 block" aria-label="Creadora">
            <option value="todas">Todas</option>
            {creatorIds.map((id) => <option key={id} value={id}>{creatorName(id)}</option>)}
          </Select>
        </label>
        <label>
          Precio ($)
          <span className="mt-1 flex gap-1">
            <Field value={filter.priceMin ?? ""} onChange={(event) => set({ priceMin: numOrNull(event.target.value) })} placeholder="mín" inputMode="decimal" className="w-16" aria-label="Precio mínimo" />
            <Field value={filter.priceMax ?? ""} onChange={(event) => set({ priceMax: numOrNull(event.target.value) })} placeholder="máx" inputMode="decimal" className="w-16" aria-label="Precio máximo" />
          </span>
        </label>
        <label>
          Fecha
          <span className="mt-1 flex gap-1">
            <input type="date" value={filter.from ?? ""} onChange={(event) => set({ from: event.target.value || null })} aria-label="Desde" className="h-9 rounded-md border border-line px-2 text-sm" />
            <input type="date" value={filter.to ?? ""} onChange={(event) => set({ to: event.target.value || null })} aria-label="Hasta" className="h-9 rounded-md border border-line px-2 text-sm" />
          </span>
        </label>
        <Button variant="ghost" onClick={() => setFilter({ ...EMPTY_REPORT_FILTER, tab: filter.tab })}>Quitar filtros</Button>
        <Button variant="soft" onClick={exportCsv}>Descargar listado</Button>
      </div>

      {error ? <p className="text-sm text-danger">{error}</p> : null}

      <div className="overflow-x-auto rounded-[14px] border border-line bg-white shadow-[0_12px_32px_-26px_rgba(15,23,42,0.45)]">
        <table className="w-full text-left text-sm">
          <thead className="bg-raised text-xs text-muted">
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.key} className="px-3 py-2.5">
                  <button type="button" onClick={() => toggleSort(col.key)} className="font-semibold hover:text-fg">
                    {col.label}{sort.key === col.key ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                  </button>
                </th>
              ))}
              <th className="sticky right-0 z-10 bg-raised px-3 py-2.5">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((row) => (
              <ReportRow
                key={row.id}
                row={row}
                open={openId === row.id}
                creatorName={creatorName(row.creatorId)}
                average={creatorAverage(rows, row.creatorId)}
                onToggle={() => setOpenId(openId === row.id ? null : row.id)}
                onCancel={() => setConfirm(row)}
                onUnsend={() => setUnsendRow(row)}
                onDuplicate={() => void doDuplicate(row)}
              />
            ))}
          </tbody>
        </table>
        {paged.total === 0 ? <p className="px-3 py-6 text-center text-sm text-muted">No hay {filter.tab === "automaticos" ? "automáticos" : "masivos"} con esos filtros.</p> : null}
      </div>

      <div className="flex items-center justify-between text-sm text-muted">
        <p>{paged.total === 1 ? "1 resultado" : `${paged.total} resultados`}{paged.pages > 1 ? ` · página ${paged.page} de ${paged.pages}` : ""}</p>
        {paged.pages > 1 ? (
          <div className="flex gap-2">
            <Button variant="ghost" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>Anterior</Button>
            <Button variant="ghost" disabled={paged.page >= paged.pages} onClick={() => setPage(paged.page + 1)}>Siguiente</Button>
          </div>
        ) : null}
      </div>

      {confirm ? (
        <Modal title="¿Cancelar este masivo?" onClose={() => setConfirm(null)}>
          <p className="text-sm">Se para el envío. Quienes aún no lo hayan recibido no lo recibirán. A quienes ya les llegó lo siguen teniendo; para quitárselo, usa «Anular envío».</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)}>Seguir</Button>
            <Button disabled={busy} onClick={() => void doCancel()}>Cancelar masivo</Button>
          </div>
        </Modal>
      ) : null}

      {unsendRow ? (
        <Modal title="¿Anular el envío en OnlyFans?" onClose={() => setUnsendRow(null)}>
          <p className="text-sm">{unsendConfirmText(unsendRow)}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setUnsendRow(null)}>No, dejarlo</Button>
            <Button disabled={busy} onClick={() => void doUnsend()}>Sí, anular envío</Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-white px-3 py-2.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`font-display text-xl font-semibold tabular-nums ${value === SIN_DATOS ? "text-muted" : ""}`}>{value}</p>
      {hint && value === SIN_DATOS ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

function ReportRow({
  row,
  open,
  creatorName,
  average,
  onToggle,
  onCancel,
  onUnsend,
  onDuplicate,
}: {
  row: MassReportRow;
  open: boolean;
  creatorName: string;
  average: ReturnType<typeof creatorAverage>;
  onToggle: () => void;
  onCancel: () => void;
  onUnsend: () => void;
  onDuplicate: () => void;
}) {
  const sticky = `sticky right-0 z-10 px-3 py-2.5 ${open ? "bg-primary/5" : "bg-white"}`;
  return (
    <>
      <tr className={`border-t border-line ${open ? "bg-primary/5" : ""}`}>
        <td className="max-w-[320px] px-3 py-2.5">
          <button type="button" onClick={onToggle} className="text-left">
            <p className="font-medium">{row.name}</p>
            <p className="truncate text-xs text-muted">{row.body}</p>
            <p className="text-xs text-muted">{row.kind === "automatico" ? "Automático" : MASS_KIND_LABELS[row.kind]}{row.messages.length > 1 ? ` · ${row.messages.length} mensajes` : ""}{row.attachments ? ` · ${row.attachments} medios` : ""} · {creatorName}</p>
          </button>
        </td>
        <td className="px-3 py-2.5 whitespace-nowrap">{fmt(row.sendAt)}</td>
        <td className="px-3 py-2.5">{row.senderName ?? SIN_DATOS}</td>
        <td className="px-3 py-2.5"><Badge tone={row.status === "cancelado" || row.status === "pausado" ? "danger" : row.status === "programado" ? "primary" : "muted"}>{statusLabel(row)}</Badge></td>
        <td className="px-3 py-2.5">{priceLabel(row)}</td>
        <td className="px-3 py-2.5 tabular-nums">{row.enviados}</td>
        <td className={sticky}>
          <MassReportActions row={row} onCancel={onCancel} onUnsend={onUnsend} onDuplicate={onDuplicate}>
            {row.source === "automatico" ? (
              <Link to="/funciones" search={{ tab: "masivos" }} hash="" className="inline-flex h-9 items-center rounded-md bg-raised px-3 text-sm font-medium text-primary hover:bg-raised/80">
                Abrir automáticos
              </Link>
            ) : null}
          </MassReportActions>
        </td>
      </tr>
      {open ? (
        <tr className="border-t border-line bg-raised/40">
          <td colSpan={7} className="px-4 py-3">
            <Detail row={row} average={average} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function Detail({ row, average }: { row: MassReportRow; average: ReturnType<typeof creatorAverage> }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-xs text-muted">
        Enviado a {row.sentTo}
        {row.trigger ? ` · Se dispara: ${row.trigger}` : ""}
        {row.startsAt ? ` · Empieza ${fmt(row.startsAt)}` : ""}
        {row.endsAt ? ` · Termina ${fmt(row.endsAt)}` : ""}
        {` · Creado ${fmt(row.createdAt)}`}
      </p>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Mensajes</p>
        <ol className="mt-1 space-y-1">
          {row.messages.map((piece, index) => (
            <li key={index} className="rounded-[10px] border border-line bg-white px-3 py-2">
              <p className="text-xs font-medium text-muted">Mensaje {index + 1}{piece.delayMinutes ? ` · ${piece.delayMinutes} min después` : ""}</p>
              <p className="text-muted">{piece.body || "—"}</p>
              <p className="text-xs text-muted">{piece.attachments ? `${piece.attachments} medios` : "Sin medios"}</p>
            </li>
          ))}
        </ol>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-[10px] border border-line bg-white px-3 py-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Quién lo vio / quién compró</p>
          <p className="mt-1 text-muted">{OF_METRIC_NOTE}</p>
          <p className="mt-1 text-xs text-muted">Cuando esté disponible, podrás abrir la ficha de cada fan.</p>
        </div>
        <div className="rounded-[10px] border border-line bg-white px-3 py-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Comparado con otros masivos de esta creadora ({average.n})</p>
          <ul className="mt-1 space-y-0.5 text-muted">
            <li>Enviados de este masivo: <strong className="text-fg">{row.enviados}</strong> · en otros: {formatMetric(average.enviados)}</li>
            <li>Vistos: {SIN_DATOS} · en otros: {formatMetric(average.vistos)}</li>
            <li>Comprados: {SIN_DATOS} · en otros: {formatMetric(average.comprados)}</li>
            <li>Ingresos: {SIN_DATOS} · en otros: {formatMetric(average.ingresosCents, "money")}</li>
          </ul>
        </div>
      </div>
      {row.anulados > 0 ? <p className="text-xs text-muted">Anulado en OnlyFans para {row.anulados === 1 ? "1 fan" : `${row.anulados} fans`}.</p> : null}
      {row.status === "cancelado" ? <p className="text-xs text-muted">Cancelado{row.canceledBy ? ` por ${row.canceledBy}` : ""}{row.canceledAt ? ` · ${fmt(row.canceledAt)}` : ""}. Los que faltaban no se enviaron.</p> : null}
    </div>
  );
}
