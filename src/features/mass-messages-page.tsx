import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Badge, Button, Field, Select } from "@/components/ui";
import { AutoMessagesTab } from "@/features/auto-messages-tab";
import { MassEditor, Section, TZ } from "@/features/mass-editor";
import { launchMass, listMassMessages, massTracking, setMassRunState, type TrackingView } from "@/lib/mass-wizard-api";
import {
  EMPTY_FILTER,
  filterMassRows,
  MASIVOS_OF_PENDIENTE,
  MASS_KIND_LABELS,
  MASS_ROW_STATUS_LABELS,
  type MassChip,
  type MassListFilter,
  type MassRow,
  type MassRowStatus,
} from "@/lib/mass/wizard";
import { dollars } from "@/lib/ppv-suggest";

const CHIPS: Array<{ id: MassChip; label: string }> = [
  { id: "todos", label: "Todos" },
  { id: "generales", label: "Generales" },
  { id: "prioritarios", label: "Prioritarios" },
  { id: "of", label: "Masivos de OF" },
];

function fmtDate(iso: string | null): string {
  if (!iso) return "Al lanzarlo";
  return new Intl.DateTimeFormat("es-ES", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function priceCell(row: MassRow): string {
  if (row.minPriceCents == null) return "Gratis";
  if (row.minPriceCents === row.maxPriceCents) return dollars(row.minPriceCents);
  return `${dollars(row.minPriceCents)}–${dollars(row.maxPriceCents ?? row.minPriceCents)}`;
}

/** Mensajes: dos pestañas, Mensajes masivos y Mensajes automáticos. El envío real está bloqueado. */
export function MassMessagesPage() {
  const [tab, setTab] = useState<"masivos" | "automaticos">("masivos");
  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex gap-6 border-b border-line text-sm" role="tablist">
        {([
          ["masivos", "Mensajes masivos"],
          ["automaticos", "Mensajes automáticos"],
        ] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`-mb-px pb-2.5 font-display text-[14px] font-semibold ${tab === id ? "border-b-2 border-primary text-primary" : "text-muted hover:text-fg"}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === "masivos" ? <MassList /> : <AutoMessagesTab />}
    </div>
  );
}

function MassList() {
  const [rows, setRows] = useState<MassRow[]>([]);
  const [filter, setFilter] = useState<MassListFilter>(EMPTY_FILTER);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void listMassMessages()
      .then((view) => {
        setRows(view.rows);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "No se han podido leer los masivos"));
  }, []);
  useEffect(reload, [reload]);

  const senders = useMemo(() => [...new Set(rows.map((row) => row.senderName).filter((name): name is string => Boolean(name)))].sort(), [rows]);
  const shown = useMemo(() => filterMassRows(rows, filter, TZ), [rows, filter]);
  const set = (patch: Partial<MassListFilter>) => setFilter((current) => ({ ...current, ...patch }));
  const numOrNull = (value: string) => (value.trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value));
  const selectedRow = rows.find((row) => row.id === selected) ?? null;

  if (editorOpen) {
    return (
      <MassEditor
        onClose={(savedId) => {
          setEditorOpen(false);
          if (savedId) {
            setSelected(savedId);
            reload();
          }
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1 rounded-full bg-raised p-1">
          {CHIPS.map((chip) => (
            <button key={chip.id} type="button" onClick={() => set({ chip: chip.id })} className={`rounded-full px-3 py-1.5 text-sm font-medium ${filter.chip === chip.id ? "bg-white text-fg shadow" : "text-muted"}`}>
              {chip.label}
            </button>
          ))}
        </div>
        <Button onClick={() => setEditorOpen(true)}>+ Nuevo masivo</Button>
      </div>
      <div className="flex flex-wrap items-end gap-2 text-xs text-muted">
        <Field value={filter.search} onChange={(event) => set({ search: event.target.value })} placeholder="Buscar mensaje" aria-label="Buscar" className="w-56" />
        <label>
          Estado
          <Select value={filter.status} onChange={(event) => set({ status: event.target.value as MassRowStatus | "todos" })} className="mt-1 block" aria-label="Estado">
            <option value="todos">Todos</option>
            {(Object.keys(MASS_ROW_STATUS_LABELS) as MassRowStatus[]).map((status) => <option key={status} value={status}>{MASS_ROW_STATUS_LABELS[status]}</option>)}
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
        <Button variant="ghost" onClick={() => setFilter({ ...EMPTY_FILTER, chip: filter.chip })}>Limpiar</Button>
      </div>
      {filter.chip === "of" ? <p className="text-sm text-muted">{MASIVOS_OF_PENDIENTE}</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="overflow-x-auto rounded-[14px] border border-line bg-white shadow-[0_12px_32px_-26px_rgba(15,23,42,0.45)]">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="bg-raised text-xs text-muted">
            <tr>
              <th className="px-3 py-2.5">Mensaje</th>
              <th className="px-3 py-2.5">Tipo</th>
              <th className="px-3 py-2.5">Fecha de envío</th>
              <th className="px-3 py-2.5">Remitente</th>
              <th className="px-3 py-2.5">Adjunto</th>
              <th className="px-3 py-2.5">Estado</th>
              <th className="px-3 py-2.5">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.id} className={`border-t border-line ${selected === row.id ? "bg-primary/5" : ""}`}>
                <td className="max-w-[320px] px-3 py-2.5">
                  <p className="font-medium">{row.name}</p>
                  <p className="truncate text-xs text-muted">{row.body}</p>
                  <p className="text-xs text-muted">{row.recipients} destinatarios · {priceCell(row)}{row.messages > 1 ? ` · ${row.messages} mensajes` : ""}</p>
                </td>
                <td className="px-3 py-2.5"><Badge tone={row.kind === "prioritario" ? "gold" : "muted"}>{row.kind === "prioritario" ? "Prioritario" : "General"}</Badge></td>
                <td className="px-3 py-2.5">{fmtDate(row.sendAt)}</td>
                <td className="px-3 py-2.5">{row.senderName ?? "Sin datos"}</td>
                <td className="px-3 py-2.5">{row.attachments ? `${row.attachments} ${row.attachments === 1 ? "medio" : "medios"}` : "—"}</td>
                <td className="px-3 py-2.5"><Badge tone={row.status === "pausado" ? "danger" : row.status === "programado" ? "primary" : "muted"}>{MASS_ROW_STATUS_LABELS[row.status]}</Badge></td>
                <td className="px-3 py-2.5">
                  <div className="flex flex-wrap gap-2">
                    <Button variant="soft" onClick={() => setSelected(selected === row.id ? null : row.id)}>Resultados</Button>
                    <Link to="/" hash={`masivos:${row.id}`} className="inline-flex h-9 items-center rounded-md bg-raised px-3 text-sm font-medium text-primary hover:bg-raised/80">Ver informe</Link>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && filter.chip !== "of" ? <p className="px-3 py-6 text-center text-sm text-muted">No hay masivos con esos filtros.</p> : null}
      </div>
      {selected ? <ResultsPanel id={selected} row={selectedRow} onChange={reload} /> : null}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[12px] border border-line bg-white px-3 py-2.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className={`font-display text-xl font-semibold tabular-nums ${value === "Sin datos" ? "text-muted" : ""}`}>{value}</p>
      {hint ? <p className="text-[11px] text-muted">{hint}</p> : null}
    </div>
  );
}

/** Resultados de un masivo (mejora 4): enviados, vistos, comprados e ingresos, más el seguimiento por destinatario. */
function ResultsPanel({ id, row, onChange }: { id: string; row: MassRow | null; onChange: () => void }) {
  const [view, setView] = useState<TrackingView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setView(null);
    setNote(null);
    void massTracking({ data: { id } }).then((value) => alive && setView(value)).catch((err: unknown) => alive && setNote(err instanceof Error ? err.message : "Sin datos"));
    return () => {
      alive = false;
    };
  }, [id]);

  async function act(action: "pausar" | "reanudar") {
    setBusy(true);
    try {
      setView(await setMassRunState({ data: { id, action } }));
      onChange();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido cambiar");
    } finally {
      setBusy(false);
    }
  }

  async function launch() {
    setBusy(true);
    try {
      const result = await launchMass({ data: { id } });
      setNote(result.status === "bloqueado" ? `Bloqueado: ${result.reason}` : `${result.status}: ${result.sent} enviados, ${result.failed} fallidos`);
      setView(await massTracking({ data: { id } }));
    } catch (err: unknown) {
      setNote(err instanceof Error ? err.message : "No se ha podido lanzar");
    } finally {
      setBusy(false);
    }
  }

  const r = view?.results;
  const sinDatos = "OnlyFans no ata hoy vistos ni compras a un masivo del CRM.";
  return (
    <Section title={`Resultados${row ? ` · ${row.name}` : ""}`} hint={row ? `${MASS_KIND_LABELS[row.kind]} · ${row.recipients} destinatarios` : undefined}>
      {view && r ? (
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Enviados" value={String(r.enviados)} hint={`de ${view.total}`} />
            <Stat label="Vistos" value={r.vistos == null ? "Sin datos" : String(r.vistos)} hint={r.vistos == null ? sinDatos : undefined} />
            <Stat label="Comprados" value={r.comprados == null ? "Sin datos" : String(r.comprados)} hint={r.comprados == null ? sinDatos : undefined} />
            <Stat label="Ingresos" value={r.ingresosCents == null ? "Sin datos" : dollars(r.ingresosCents)} hint={r.ingresosCents == null ? sinDatos : undefined} />
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-muted">
            <span>Pendientes: <strong className="text-fg">{view.pendientes}</strong></span>
            <span>Fallidos: <strong className="text-fg">{view.fallidos}</strong></span>
            <span>Omitidos: <strong className="text-fg">{view.omitidos}</strong></span>
            <Badge tone={view.runState === "pausado" ? "danger" : "muted"}>{view.runState === "pausado" ? "En pausa" : "Activo"}</Badge>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-raised" aria-label="Progreso">
            <div className="h-2 rounded-full bg-primary" style={{ width: `${view.progress ?? 0}%` }} />
          </div>
          <div className="flex flex-wrap gap-2">
            {view.runState === "pausado"
              ? <Button variant="soft" disabled={busy} onClick={() => void act("reanudar")}>Reanudar</Button>
              : <Button variant="soft" disabled={busy} onClick={() => void act("pausar")}>Pausar</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => void launch()} title="Pasa por la compuerta de masivos">Lanzar (envío real bloqueado)</Button>
          </div>
          {view.errors.length ? <ul className="text-xs text-danger">{view.errors.map((item) => <li key={item.fanKey}>{item.fanKey}: {item.error}</li>)}</ul> : null}
        </div>
      ) : <p className="text-sm text-muted">{note ?? "Cargando…"}</p>}
      {view && note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      <p className="mt-2 text-xs text-muted">El envío real a OnlyFans está bloqueado. Solo se abriría para una cuenta de prueba en FANLINK_MASS_TEST_ACCOUNTS y con FANLINK_ENABLE_MASS_SEND=true.</p>
    </Section>
  );
}
