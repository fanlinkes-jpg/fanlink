import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Badge, Button, Field, Select } from "@/components/ui";
import { CreatorChipPicker } from "@/components/creator-chip-picker";
import { AutoMessagesTab } from "@/features/auto-messages-tab";
import { MassEditor, Modal, Section, TZ } from "@/features/mass-editor";
import { useSmartCreator } from "@/features/smart-lists-panel";
import { confirmMassLaunch, listMassMessages, massTracking, prepareMassLaunch, resolveMassCheck, setMassRunState, type LaunchPrompt, type TrackingView } from "@/lib/mass-wizard-api";
import { canManageOfSessions } from "@/lib/access-policy";
import { useCrm } from "@/lib/crm";
import { useCreatorSessions } from "@/lib/use-creator-sessions";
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

/** Mensajes: dos pestañas, Mensajes masivos y Mensajes automáticos. */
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
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const { sessions } = useCreatorSessions();
  const avatars = useMemo(
    () => Object.fromEntries(sessions.map((session) => [session.creatorId, session.avatarUrl])),
    [sessions],
  );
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
        <div className="flex flex-wrap items-center gap-2">
        <CreatorChipPicker
          creator={creators.find((creator) => creator.id === creatorId) ?? null}
          creators={creators}
          avatars={avatars}
          onCreator={setCreatorId}
        />
        <div className="flex gap-1 rounded-full bg-raised p-1">
          {CHIPS.map((chip) => (
            <button key={chip.id} type="button" onClick={() => set({ chip: chip.id })} className={`rounded-full px-3 py-1.5 text-sm font-medium ${filter.chip === chip.id ? "bg-white text-fg shadow" : "text-muted"}`}>
              {chip.label}
            </button>
          ))}
        </div>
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
  const { creators } = useSmartCreator();
  const creatorLabel = row ? (creators.find((creator) => creator.id === row.creatorId)?.name ?? row.creatorId) : "";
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

  const teamAccess = useCrm((state) => state.teamAccess);
  const canLaunch = canManageOfSessions(teamAccess);
  const [prompt, setPrompt] = useState<LaunchPrompt | null>(null);
  const [who, setWho] = useState<string[]>([]);
  const [confirmNo, setConfirmNo] = useState<{ fanKey: string; label: string } | null>(null);

  /** Paso 1: el servidor comprueba todo y da un código de 2 minutos. No envía nada. */
  async function askLaunch() {
    setBusy(true);
    setNote(null);
    setWho([]);
    try {
      setPrompt(await prepareMassLaunch({ data: { id } }));
    } catch (err: unknown) {
      setNote(err instanceof Error ? err.message : "No se ha podido preparar el envío.");
    } finally {
      setBusy(false);
    }
  }

  /** Paso 2: «prueba» no envía nada; «real» envía. El código vale una vez. */
  async function confirmLaunch(mode: "prueba" | "real") {
    if (!prompt?.token) return;
    setBusy(true);
    try {
      const reply = await confirmMassLaunch({ data: { id, token: prompt.token, mode } });
      setNote(reply.note);
      setWho(reply.who);
      setView(await massTracking({ data: { id } }));
      onChange();
      if (mode === "real") setPrompt(null);
    } catch (err: unknown) {
      setPrompt(null);
      setNote(err instanceof Error ? err.message : "No se ha podido enviar.");
    } finally {
      setBusy(false);
    }
  }

  async function resolve(fanKey: string, action: "salio" | "no-salio") {
    setBusy(true);
    try {
      setView(await resolveMassCheck({ data: { id, fanKey, action, confirmed: action === "no-salio" ? true : undefined } }));
      onChange();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido guardar");
    } finally {
      setBusy(false);
    }
  }

  function fmtUntil(iso: string): string {
    return new Intl.DateTimeFormat("es-ES", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  }

  const r = view?.results;
  const sinDatos = "Aún no podemos ver quién lo abrió o lo compró.";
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
            {view.comprobar ? <span title="Puede que haya salido. Míralo en OnlyFans; no se reenvía solo.">Por comprobar: <strong className="text-fg">{view.comprobar}</strong></span> : null}
            <Badge tone={view.runState === "pausado" ? "danger" : "muted"}>{view.runState === "pausado" ? "En pausa" : "Activo"}</Badge>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-raised" aria-label="Progreso">
            <div className="h-2 rounded-full bg-primary" style={{ width: `${view.progress ?? 0}%` }} />
          </div>
          {view.lockUntil ? (
            <p className="rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Este masivo está bloqueado hasta las {fmtUntil(view.lockUntil)}. Si el envío se cortó, espera esos 10 minutos y vuelve a intentarlo.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {view.runState === "pausado"
              ? <Button variant="soft" disabled={busy} onClick={() => void act("reanudar")}>Reanudar</Button>
              : <Button variant="soft" disabled={busy} onClick={() => void act("pausar")}>Pausar</Button>}
            {canLaunch ? <Button variant="soft" disabled={busy || prompt != null} onClick={() => void askLaunch()}>Enviar ahora</Button> : null}
          </div>
          {view.checks.length ? (
            <div className="space-y-2 rounded-[10px] border border-line px-3 py-2">
              <p className="text-xs text-muted">Hay que mirar en OnlyFans si les llegó. No se reenvía solo.</p>
              <ul className="space-y-1.5">
                {view.checks.map((item) => (
                  <li key={item.fanKey} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span>{item.label}</span>
                    {canLaunch ? (
                      <span className="flex gap-1">
                        <Button variant="soft" disabled={busy} onClick={() => void resolve(item.fanKey, "salio")}>Salió</Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setConfirmNo({ fanKey: item.fanKey, label: item.label })}>No salió</Button>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {view.errors.length ? <ul className="text-xs text-danger">{view.errors.map((item) => <li key={item.fanKey}>{item.error || "No se pudo enviar a un destinatario."}</li>)}</ul> : null}
        </div>
      ) : <p className="text-sm text-muted">{note ?? "Cargando…"}</p>}
      {view && note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      {who.length ? <p className="mt-1 text-xs text-muted">Iría a: {who.join(", ")}</p> : null}
      {confirmNo ? (
        <Modal title="¿No le llegó?" onClose={() => setConfirmNo(null)}>
          <p className="text-sm">¿Confirmas que a {confirmNo.label} no le llegó el mensaje? Si no le llegó, se le podrá volver a escribir en otro masivo. Si le llegó, pulsa Volver y marca Salió.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmNo(null)}>Volver</Button>
            <Button disabled={busy} onClick={() => { const item = confirmNo; setConfirmNo(null); void resolve(item.fanKey, "no-salio"); }}>No le llegó</Button>
          </div>
        </Modal>
      ) : null}
      {prompt ? (
        <Modal title="¿Enviar este masivo?" onClose={() => setPrompt(null)}>
          <div className="space-y-3 text-sm">
            {row ? <p data-testid="mass-confirm-creator">Creadora: <span className="font-semibold">{creatorLabel || "—"}</span></p> : null}
            <p>Va a <strong>{prompt.fans === 1 ? "1 fan" : `${prompt.fans} fans`}</strong>.</p>
            {prompt.text ? <p className="rounded-[10px] bg-raised px-3 py-2 text-[13px]">{prompt.text}</p> : null}
            <p className="text-xs text-muted">{prompt.nameHint}</p>
            {prompt.lockUntil ? <p className="rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Está bloqueado hasta las {fmtUntil(prompt.lockUntil)}. Si el envío se cortó, espera esos 10 minutos.</p> : null}
            {prompt.blocked ? <p className="rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">Ahora no saldría: {prompt.blocked}</p> : null}
            {prompt.dryRunOnly ? <p className="text-xs text-muted">Por ahora solo se puede probar sin enviar.</p> : null}
            <p className="text-xs text-muted">«Probar sin enviar» no manda nada: te dice a quién iría y no gasta esta confirmación (vale 2 minutos).</p>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setPrompt(null)}>Volver</Button>
            <Button variant="soft" disabled={busy} onClick={() => void confirmLaunch("prueba")}>Probar sin enviar</Button>
            {!prompt.blocked && !prompt.dryRunOnly && !prompt.lockUntil ? <Button disabled={busy} onClick={() => void confirmLaunch("real")}>Sí, enviar</Button> : null}
          </div>
        </Modal>
      ) : null}
    </Section>
  );
}
