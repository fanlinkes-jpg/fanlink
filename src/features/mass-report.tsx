import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link } from "@tanstack/react-router";
import { Badge, Button, Field, Select } from "@/components/ui";
import { MassEditor, Modal, TZ } from "@/features/mass-editor";
import { useCrm } from "@/lib/crm";
import { cancelMass, copyMassWizard, listMassReport, type MassReportRow } from "@/lib/mass-wizard-api";
import { dollars } from "@/lib/ppv-suggest";
import {
  canCancelReportRow,
  canDuplicateReportRow,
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
  { key: "attachments", label: "Adjuntos" },
  { key: "status", label: "Estado" },
  { key: "trigger", label: "Trigger" },
  { key: "price", label: "Precio" },
  { key: "enviados", label: "Enviados" },
  { key: "comprados", label: "Comprados" },
  { key: "ingresos", label: "Ingresos" },
  { key: "sentTo", label: "Enviado a" },
  { key: "startsAt", label: "Fecha inicio" },
  { key: "endsAt", label: "Fecha fin" },
  { key: "createdAt", label: "Fecha creación" },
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
  const [menuId, setMenuId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<MassReportRow | null>(null);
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
      toast.success("Cancelado. La cola del CRM se ha parado. Lo ya enviado en OnlyFans no se deshace.");
      setConfirm(null);
      reload();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido cancelar");
    } finally {
      setBusy(false);
    }
  }

  async function doDuplicate(row: MassReportRow) {
    setBusy(true);
    try {
      setCopy(await copyMassWizard({ data: { id: row.id } }));
      setMenuId(null);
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
        <p className="text-sm text-muted">Prioritarios, generales y automáticos. El envío real sigue detrás de la compuerta. {OF_METRIC_NOTE}</p>
      </div>

      <div className="flex gap-6 border-b border-line text-sm" role="tablist">
        {TABS.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={filter.tab === tab.id} onClick={() => set({ tab: tab.id })} className={`-mb-px pb-2.5 font-display text-[14px] font-semibold ${filter.tab === tab.id ? "border-b-2 border-primary text-primary" : "text-muted hover:text-fg"}`}>
            {tab.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
        <Stat label="Enviados" value={formatMetric(summary.enviados)} hint="Según el CRM" />
        <Stat label="Vistos" value={formatMetric(summary.vistos)} hint={summary.vistos == null ? SIN_DATOS : undefined} />
        <Stat label="Comprados" value={formatMetric(summary.comprados)} hint={summary.comprados == null ? SIN_DATOS : undefined} />
        <Stat label="Ingresos" value={formatMetric(summary.ingresosCents, "money")} hint={summary.ingresosCents == null ? SIN_DATOS : undefined} />
        <Stat label="Tasa de apertura" value={formatMetric(summary.openRate, "pct")} />
        <Stat label="Tasa de compra" value={formatMetric(summary.buyRate, "pct")} />
        <Stat label="Ingresos por fan enviado" value={formatMetric(summary.revenuePerSent, "money")} />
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
        <Button variant="ghost" onClick={() => setFilter({ ...EMPTY_REPORT_FILTER, tab: filter.tab })}>Restablecer</Button>
        <Button variant="soft" onClick={exportCsv}>Exportar CSV</Button>
      </div>

      {error ? <p className="text-sm text-danger">{error}</p> : null}

      <div className="overflow-x-auto rounded-[14px] border border-line bg-white shadow-[0_12px_32px_-26px_rgba(15,23,42,0.45)]">
        <table className="w-full min-w-[1400px] text-left text-sm">
          <thead className="bg-raised text-xs text-muted">
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.key} className="px-3 py-2.5">
                  <button type="button" onClick={() => toggleSort(col.key)} className="font-semibold hover:text-fg">
                    {col.label}{sort.key === col.key ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                  </button>
                </th>
              ))}
              <th className="px-3 py-2.5">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {paged.rows.map((row) => (
              <ReportRow
                key={row.id}
                row={row}
                open={openId === row.id}
                menu={menuId === row.id}
                creatorName={creatorName(row.creatorId)}
                average={creatorAverage(rows, row.creatorId)}
                onToggle={() => setOpenId(openId === row.id ? null : row.id)}
                onMenu={() => setMenuId(menuId === row.id ? null : row.id)}
                onCancel={() => { setMenuId(null); setConfirm(row); }}
                onDuplicate={() => void doDuplicate(row)}
              />
            ))}
          </tbody>
        </table>
        {paged.total === 0 ? <p className="px-3 py-6 text-center text-sm text-muted">No hay {filter.tab === "automaticos" ? "automáticos" : "masivos"} con esos filtros.</p> : null}
      </div>

      <div className="flex items-center justify-between text-sm text-muted">
        <p>{paged.total} resultados · página {paged.page} de {paged.pages} · {REPORT_PAGE_SIZE} por página</p>
        <div className="flex gap-2">
          <Button variant="ghost" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>Anterior</Button>
          <Button variant="ghost" disabled={paged.page >= paged.pages} onClick={() => setPage(paged.page + 1)}>Siguiente</Button>
        </div>
      </div>

      {confirm ? (
        <Modal title="¿Cancelar este masivo?" onClose={() => setConfirm(null)}>
          <p className="text-sm">Se para la cola de envío del CRM y los destinatarios pendientes quedan omitidos. Lo que ya hubiera salido en OnlyFans no se puede deshacer. Quedará registrado quién cancela y cuándo.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)}>Seguir</Button>
            <Button disabled={busy} onClick={() => void doCancel()}>Cancelar masivo</Button>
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
  menu,
  creatorName,
  average,
  onToggle,
  onMenu,
  onCancel,
  onDuplicate,
}: {
  row: MassReportRow;
  open: boolean;
  menu: boolean;
  creatorName: string;
  average: ReturnType<typeof creatorAverage>;
  onToggle: () => void;
  onMenu: () => void;
  onCancel: () => void;
  onDuplicate: () => void;
}) {
  return (
    <>
      <tr className={`border-t border-line ${open ? "bg-primary/5" : ""}`}>
        <td className="max-w-[280px] px-3 py-2.5">
          <button type="button" onClick={onToggle} className="text-left">
            <p className="font-medium">{row.name}</p>
            <p className="truncate text-xs text-muted">{row.body}</p>
            <p className="text-xs text-muted">{row.kind === "automatico" ? "Automático" : MASS_KIND_LABELS[row.kind]}{row.messages.length > 1 ? ` · 📁 ${row.messages.length}` : ""} · {creatorName}</p>
          </button>
        </td>
        <td className="px-3 py-2.5 whitespace-nowrap">{fmt(row.sendAt)}</td>
        <td className="px-3 py-2.5">{row.senderName ?? SIN_DATOS}</td>
        <td className="px-3 py-2.5">{row.attachments ? `📎 ${row.attachments}` : "—"}</td>
        <td className="px-3 py-2.5"><Badge tone={row.status === "cancelado" || row.status === "pausado" ? "danger" : row.status === "programado" ? "primary" : "muted"}>{statusLabel(row)}</Badge></td>
        <td className="px-3 py-2.5">{row.trigger ?? "—"}</td>
        <td className="px-3 py-2.5">{priceLabel(row)}</td>
        <td className="px-3 py-2.5 tabular-nums">{row.enviados}</td>
        <td className="px-3 py-2.5 text-muted">{row.comprados == null ? SIN_DATOS : row.comprados}</td>
        <td className="px-3 py-2.5 text-muted">{row.ingresosCents == null ? SIN_DATOS : dollars(row.ingresosCents)}</td>
        <td className="px-3 py-2.5">{row.sentTo}</td>
        <td className="px-3 py-2.5 whitespace-nowrap">{fmt(row.startsAt)}</td>
        <td className="px-3 py-2.5 whitespace-nowrap">{fmt(row.endsAt)}</td>
        <td className="px-3 py-2.5 whitespace-nowrap">{fmt(row.createdAt)}</td>
        <td className="relative px-3 py-2.5">
          <Button variant="soft" aria-label="Acciones" onClick={onMenu}>…</Button>
          {menu ? (
            <div role="menu" className="absolute right-3 z-20 mt-1 w-44 rounded-[12px] border border-line bg-white p-1 shadow-lg">
              {canCancelReportRow(row) ? <button type="button" role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={onCancel}>Cancelar</button> : null}
              {canDuplicateReportRow(row) ? <button type="button" role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-raised" onClick={onDuplicate}>Duplicar</button> : null}
              {row.source === "automatico" ? <Link to="/funciones" search={{ tab: "masivos" }} hash="" className="block rounded-md px-3 py-2 text-sm hover:bg-raised" onClick={onMenu}>Abrir automáticos</Link> : null}
              {!canCancelReportRow(row) && !canDuplicateReportRow(row) && row.source !== "automatico" ? <p className="px-3 py-2 text-xs text-muted">Sin acciones</p> : null}
            </div>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className="border-t border-line bg-raised/40">
          <td colSpan={15} className="px-4 py-3">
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
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">Mensajes de la colección</p>
        <ol className="mt-1 space-y-1">
          {row.messages.map((piece, index) => (
            <li key={index} className="rounded-[10px] border border-line bg-white px-3 py-2">
              <p className="font-medium">Mensaje {index + 1}{piece.delayMinutes ? ` · ${piece.delayMinutes} min después` : ""}</p>
              <p className="text-muted">{piece.body || "—"}</p>
              <p className="text-xs text-muted">{piece.attachments ? `${piece.attachments} medios` : "Sin medios"} · Vistos {SIN_DATOS} · Comprados {SIN_DATOS} · Ingresos {SIN_DATOS}</p>
            </li>
          ))}
        </ol>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-[10px] border border-line bg-white px-3 py-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Quién lo vio / quién compró</p>
          <p className="mt-1 text-muted">{SIN_DATOS}. {OF_METRIC_NOTE}</p>
          <p className="mt-1 text-xs text-muted">Cuando OnlyFans lo ate a un masivo, cada fan tendrá enlace a su ficha.</p>
        </div>
        <div className="rounded-[10px] border border-line bg-white px-3 py-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">Comparación con la media de esta creadora ({average.n} masivos)</p>
          <ul className="mt-1 space-y-0.5 text-muted">
            <li>Enviados de este masivo: <strong className="text-fg">{row.enviados}</strong> · media: {formatMetric(average.enviados)}</li>
            <li>Vistos: {SIN_DATOS} · media: {formatMetric(average.vistos)}</li>
            <li>Comprados: {SIN_DATOS} · media: {formatMetric(average.comprados)}</li>
            <li>Ingresos: {SIN_DATOS} · media: {formatMetric(average.ingresosCents, "money")}</li>
          </ul>
        </div>
      </div>
      {row.status === "cancelado" ? <p className="text-xs text-muted">Cancelado{row.canceledBy ? ` por ${row.canceledBy}` : ""}{row.canceledAt ? ` · ${fmt(row.canceledAt)}` : ""}. Los pendientes quedaron omitidos en el CRM.</p> : null}
    </div>
  );
}
