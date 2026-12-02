import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { ChevronDown, Eye, Info, Loader2, Pencil, Plus, RefreshCw, RotateCcw, Send, ShieldAlert, Trash2, UserPlus, X } from "lucide-react";
import { Badge, Button, Field, Panel, Select } from "@/components/ui";
import { useCrm } from "@/lib/crm";
import { OF_LIST_LABELS } from "@/lib/fan-lists";
import { rememberOpenThread } from "@/lib/open-thread";
import { rememberMassPreset } from "@/lib/mass-preset";
import {
  loadFanListFans, loadFanLists, previewFanList, removeFanList, saveFanList, setAutofollow,
  type FanListCard, type FanListFanRow, type FanListFansView, type FanListPreview, type FanListsView,
} from "@/lib/smart-lists-api";
import { segmentLabel } from "@/lib/fan-segments";
import {
  addableKinds, criteriaFromRows, filterDef, KIND_TITLES, newRow, rowsFromCriteria, type FilterKind, type FilterRow,
} from "@/lib/fan-list-editor";
import { CUSTOM_SECTION, SECTIONS, styleOf, type SectionDef } from "./fan-list-style";
import { friendlyError } from "@/lib/user-error";

const money = (cents: number | null) => (cents == null ? "Sin datos" : `$${(cents / 100).toFixed(2)}`);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("es-ES") : "Sin datos");
const stamp = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : "sin calcular");

export function useSmartCreator() {
  const creators = useCrm((s) => s.creators);
  const sharedId = useCrm((s) => s.creatorId);
  const initial = sharedId && sharedId !== "all" ? sharedId : creators.find((creator) => creator.id !== "all")?.id ?? "";
  const [creatorId, setCreatorId] = useState(initial);
  useEffect(() => {
    if (!creatorId && initial) setCreatorId(initial);
  }, [creatorId, initial]);
  return { creators: creators.filter((creator) => creator.id !== "all"), creatorId, setCreatorId };
}

type Draft = {
  id: string | null;
  kind: "base" | "custom";
  name: string;
  rows: FilterRow[];
  /** Cifras que se pueden tocar en una lista base. En las propias, todo. */
  editable: ReadonlySet<string> | null;
  defaultRows: FilterRow[] | null;
};

function draftFor(list: FanListCard | null): Draft {
  if (!list) return { id: null, kind: "custom", name: "", rows: [], editable: null, defaultRows: null };
  return {
    id: list.id,
    kind: list.kind,
    name: list.name,
    rows: rowsFromCriteria(list.criteria),
    editable: list.kind === "base" ? new Set(list.editable) : null,
    defaultRows: list.defaults ? rowsFromCriteria(list.defaults) : null,
  };
}

const sameRows = (a: FilterRow[], b: FilterRow[]) => JSON.stringify(a) === JSON.stringify(b);

/** Número grande de una tarjeta. Un 0 solo se enseña si de verdad no hay fans ni fans sin dato. */
function headline(list: FanListCard): { text: string; unsure: boolean } {
  if (list.count == null) return { text: "—", unsure: true };
  if (list.count === 0 && (list.noData ?? 0) > 0) return { text: "Sin datos", unsure: true };
  return { text: String(list.count), unsure: false };
}

/** Listas de fans por creadora: base ya creadas (con cifras editables) y propias. Nunca mezcla creadoras. */
export function SmartListsPanel() {
  const navigate = useNavigate();
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const [view, setView] = useState<FanListsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [fansOf, setFansOf] = useState<FanListFansView | null>(null);

  const load = useCallback(
    async (refresh: boolean) => {
      if (!creatorId) return;
      setBusy(true);
      setError(null);
      try {
        const next = await loadFanLists({ data: { creatorId, refresh } });
        setView(next);
        if (refresh) toast.success(next.ofRead?.running ? "Listas recalculadas · leyendo las listas de OnlyFans en segundo plano" : "Listas actualizadas");
      } catch (err) {
        setError(friendlyError(err, "No se han podido cargar las listas"));
      } finally {
        setBusy(false);
      }
    },
    [creatorId],
  );

  useEffect(() => {
    setView(null);
    setDraft(null);
    setFansOf(null);
    void load(false);
  }, [load]);

  // Mientras se leen las listas de OnlyFans (solo la dueña lo ve), se consulta el progreso cada 4 s y al acabar se recalcula.
  const reading = view?.ofRead?.running === true;
  const wasReading = useRef(false);
  useEffect(() => {
    if (!reading || !creatorId) {
      if (wasReading.current && creatorId) {
        wasReading.current = false;
        void loadFanLists({ data: { creatorId, refresh: false } }).then(setView).catch(() => undefined);
      }
      return;
    }
    wasReading.current = true;
    const timer = window.setInterval(() => {
      void loadFanLists({ data: { creatorId, refresh: false } }).then(setView).catch(() => undefined);
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [reading, creatorId]);

  async function run(action: () => Promise<FanListsView>, ok: string, closeEditor = true) {
    setBusy(true);
    setError(null);
    try {
      setView(await action());
      if (closeEditor) setDraft(null);
      setFansOf(null);
      toast.success(ok);
    } catch (err) {
      const message = friendlyError(err, "No se ha podido guardar");
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function showFans(list: FanListCard) {
    setBusy(true);
    setError(null);
    try {
      setFansOf(await loadFanListFans({ data: { creatorId, listId: list.id } }));
    } catch (err) {
      setError(friendlyError(err, "No se han podido cargar los fans"));
    } finally {
      setBusy(false);
    }
  }

  function openChat(row: FanListFanRow) {
    rememberOpenThread({ creatorId, threadKey: null, fanKey: row.fanKey });
    void navigate({ to: "/mensajes" });
  }

  function sendToMass(list: FanListCard) {
    rememberMassPreset({ creatorId, groups: [`list:${list.id}`] });
    void navigate({ to: "/funciones", search: { tab: "masivos" } });
  }

  const canEdit = view?.canEdit === true;
  const gaps = view?.gaps;
  const lists = view?.lists ?? [];
  const known = new Set(SECTIONS.flatMap((section) => section.keys));
  const customLists = lists.filter((list) => list.kind === "custom" || !list.baseKey || !known.has(list.baseKey));

  const card = (list: FanListCard) => (
    <ListTile
      key={list.id}
      list={list}
      busy={busy}
      canEdit={canEdit}
      onFans={() => void showFans(list)}
      onMass={() => sendToMass(list)}
      onEdit={() => setDraft(draftFor(list))}
      onDelete={() => {
        if (window.confirm(`¿Borrar la lista «${list.name}»? Solo se borra la lista, no los fans.`)) void run(() => removeFanList({ data: { creatorId, id: list.id } }), "Lista borrada");
      }}
    />
  );

  return (
    <div className="space-y-5">
      <Panel
        title="Listas de fans"
        action={
          <div className="flex items-center gap-2">
            <Button variant="soft" disabled={busy || !creatorId} onClick={() => void load(true)}>
              <RefreshCw className="mr-1.5 inline h-3.5 w-3.5" aria-hidden />Actualizar
            </Button>
            {canEdit ? (
              <Button disabled={busy} onClick={() => setDraft(draftFor(null))}>
                <Plus className="mr-1.5 inline h-3.5 w-3.5" aria-hidden />Crear lista
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="text-xs text-muted">
            Creadora
            <Select value={creatorId} onChange={(event) => setCreatorId(event.target.value)} className="mt-1 block" aria-label="Creadora">
              {creators.map((creator) => (
                <option key={creator.id} value={creator.id}>{creator.name}</option>
              ))}
            </Select>
          </label>
          {busy ? <span className="flex items-center gap-1 text-xs text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Cargando…</span> : null}
        </div>
        <p className="mt-2 text-xs text-muted">
          Cada creadora tiene sus listas. Un fan puede estar en varias. Se recalculan en cada corte (00:00, 08:00 y 16:00, hora de Madrid) y al pulsar «Actualizar».
          El gasto es el mismo que enseña la ficha del fan en el CRM. Las listas de Activos, Caducados, Seguidos y Renovación salen tal cual de las listas de OnlyFans.
          Cuando un dato no es fiable, la lista dice «Sin datos» en vez de enseñar un 0.
        </p>
        {gaps && gaps.fans > 0 ? <GapsNote gaps={gaps} /> : null}
        {gaps && gaps.fans === 0 ? <p className="mt-2 text-xs text-muted">Esta creadora todavía no tiene fans sincronizados: las listas estarán vacías hasta la primera lectura.</p> : null}
        {gaps ? <OfSyncStatus gaps={gaps} ofRead={view?.ofRead ?? null} /> : null}
        {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      </Panel>

      {SECTIONS.map((section) => {
        const items = section.keys.map((key) => lists.find((list) => list.baseKey === key)).filter((list): list is FanListCard => Boolean(list));
        return items.length ? <Section key={section.id} section={section}>{items.map(card)}</Section> : null;
      })}
      {customLists.length ? <Section section={CUSTOM_SECTION}>{customLists.map(card)}</Section> : null}

      {view?.autofollow ? (
        <AutofollowCard
          enabled={view.autofollow.enabled}
          canChange={view.autofollow.canChange}
          busy={busy}
          onToggle={(enabled) => void run(() => setAutofollow({ data: { creatorId, enabled } }), enabled ? "Autofollow marcado (todavía no sigue a nadie)" : "Autofollow apagado", false)}
        />
      ) : null}

      {fansOf ? (
        <Panel title={`${fansOf.name} · ${fansOf.total} fans`} action={<Button variant="ghost" onClick={() => setFansOf(null)}>Cerrar</Button>}>
          <ul className="divide-y divide-line text-sm">
            {fansOf.rows.map((row) => (
              <li key={row.fanKey} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{row.label}{row.handle ? <span className="ml-1 text-xs text-muted">@{row.handle}</span> : null}</span>
                  <span className="block text-xs text-muted">
                    Gasto {money(row.spentCents)} · {segmentLabel(row.tier === "sin-gasto" ? "freeloader" : row.tier)} · suscrito {day(row.subscribedAt)} · última compra {day(row.lastPurchaseAt)} · {row.status === "active" ? `renovación ${row.renewAuto == null ? "Sin datos" : row.renewAuto ? "activa" : "desactivada"}` : `caducó ${day(row.expiresAt)}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {row.status === "expired" ? <Badge tone="danger">Caducado</Badge> : null}
                  <Button variant="ghost" onClick={() => openChat(row)}>Abrir chat</Button>
                </span>
              </li>
            ))}
          </ul>
          {fansOf.total > fansOf.rows.length ? <p className="mt-2 text-xs text-muted">Se muestran {fansOf.rows.length} de {fansOf.total}, de mayor a menor gasto. El masivo usa todos.</p> : null}
        </Panel>
      ) : null}

      {draft ? (
        <EditorDrawer
          key={draft.id ?? "nueva"}
          draft={draft}
          creatorId={creatorId}
          busy={busy}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() =>
            void run(
              () => saveFanList({ data: { creatorId, id: draft.id, name: draft.name, criteria: criteriaFromRows(draft.rows) } }),
              draft.id ? "Lista guardada" : "Lista creada",
            )
          }
        />
      ) : null}
    </div>
  );
}

function Section({ section, children }: { section: SectionDef; children: React.ReactNode }) {
  const Icon = section.icon;
  const [open, setOpen] = useState(true);
  return (
    <section aria-label={section.title} className="space-y-2.5">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label={`${open ? "Plegar" : "Desplegar"} ${section.title}`} className="flex w-full items-center gap-2.5 px-0.5 text-left">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ background: `${section.accent}14`, color: section.accent }}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <span className="flex-1">
          <span className="block font-display text-sm font-semibold leading-tight">{section.title}</span>
          <span className="block text-[11px] text-muted">{section.hint}</span>
        </span>
        <ChevronDown className={`h-4 w-4 text-muted transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
      </button>
      {open ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div> : null}
    </section>
  );
}

function ListTile({
  list, busy, canEdit, onFans, onMass, onEdit, onDelete,
}: {
  list: FanListCard;
  busy: boolean;
  canEdit: boolean;
  onFans: () => void;
  onMass: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { icon: Icon, accent } = styleOf(list.baseKey);
  const head = headline(list);
  return (
    <article
      className="flex flex-col overflow-hidden rounded-xl border border-line bg-white shadow-sm transition-shadow hover:shadow-md"
      aria-label={`Lista ${list.name}`}
    >
      <div className="h-[3px] w-full" style={{ background: accent }} aria-hidden />
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: `${accent}1a`, color: accent }}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <h3 className="truncate font-display text-sm font-semibold">{list.name}</h3>
          </div>
          <span className="flex shrink-0 gap-1">
            {list.kind === "custom" ? <Badge tone="gold">Propia</Badge> : null}
            {list.modified ? <Badge tone="muted">Editada</Badge> : null}
          </span>
        </div>
        <p
          className={`mt-3 font-display font-semibold ${head.unsure ? "text-xl text-muted" : "text-3xl"}`}
          aria-label={`${list.name}: ${head.unsure ? "sin datos fiables" : `${list.count} fans`}`}
        >
          {head.text}
        </p>
        <p className="text-xs text-muted">
          {list.count == null
            ? "Sin calcular todavía"
            : head.text === "Sin datos"
              ? `${list.noData} fans sin el dato que pide esta lista`
              : `fans${list.noData ? ` · Sin datos: ${list.noData}` : ""}`}
        </p>
        <p className="mt-2 text-xs">{list.description}</p>
        <p className="mt-1 text-[11px] text-muted">Calculada: {stamp(list.refreshedAt)}</p>
      </div>
      <div className="flex flex-wrap gap-1.5 border-t border-line bg-raised/50 px-3 py-2.5">
        <Button variant="ghost" disabled={busy || !list.count} onClick={onFans}><Eye className="mr-1 inline h-3.5 w-3.5" aria-hidden />Ver fans</Button>
        <Button variant="soft" disabled={!list.count} onClick={onMass}><Send className="mr-1 inline h-3.5 w-3.5" aria-hidden />Usar en un masivo</Button>
        {canEdit ? <Button variant="soft" disabled={busy} onClick={onEdit}><Pencil className="mr-1 inline h-3.5 w-3.5" aria-hidden />Editar</Button> : null}
        {canEdit && list.kind === "custom" ? <Button variant="danger" disabled={busy} onClick={onDelete}><Trash2 className="mr-1 inline h-3.5 w-3.5" aria-hidden />Borrar</Button> : null}
      </div>
    </article>
  );
}

function GapsNote({ gaps }: { gaps: NonNullable<FanListsView["gaps"]> }) {
  const notes: string[] = [];
  if (gaps.noSpend) notes.push(`${gaps.noSpend} sin gasto total`);
  if (gaps.noSubscribed) notes.push(`${gaps.noSubscribed} sin fecha de suscripción`);
  if (gaps.noRenewal) notes.push(`${gaps.noRenewal} activos que no salen ni en Renew On ni en Renew Off`);
  if (gaps.noBreakdown) notes.push(`${gaps.noBreakdown} sin el desglose de PPV y propinas`);
  if (!gaps.hasMovements) notes.push("sin movimientos de pagos sincronizados: «Inactivos» y «Gastó en los últimos 7 días» solo cuentan fans con fecha de compra conocida");
  if (notes.length === 0) return null;
  return <p className="mt-2 rounded-md bg-raised px-3 py-2 text-xs text-muted">De {gaps.fans} fans: {notes.join(" · ")}. Esos fans salen como «Sin datos» en las listas que dependen de ese dato.</p>;
}

/** Progreso y errores de la lectura de listas de OnlyFans. Solo llega a la dueña (para el resto `ofRead` es null). */
function OfReadAdmin({ ofRead }: { ofRead: NonNullable<FanListsView["ofRead"]> }) {
  const failed = ofRead.done.filter((item) => !item.complete);
  return (
    <div className="mt-2 rounded-md border border-dashed border-line px-2.5 py-2 text-[11px]" aria-label="Estado de la lectura (solo admin)">
      <p className="flex items-center gap-1 font-medium text-muted"><ShieldAlert className="h-3 w-3" aria-hidden />Solo admin</p>
      {ofRead.running && ofRead.current ? (
        <p className="mt-1 flex items-center gap-1 text-ink">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
          Leyendo {ofRead.current.label}… {ofRead.current.read}{ofRead.current.total != null ? `/${ofRead.current.total}` : ""} fans (página {ofRead.current.pages})
        </p>
      ) : ofRead.running ? (
        <p className="mt-1 flex items-center gap-1 text-ink"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />Preparando la lectura…</p>
      ) : ofRead.finishedAt ? (
        <p className="mt-1 text-muted">Última lectura terminada: {stamp(ofRead.finishedAt)}</p>
      ) : null}
      {ofRead.done.length ? (
        <p className="mt-1 text-muted">{ofRead.done.map((item) => `${item.label}: ${item.complete ? `${item.fans} ✓${item.declared != null && item.declared > item.fans ? ` (OnlyFans declara ${item.declared})` : ""}` : `${item.reason ?? "incompleta"}`}`).join(" · ")}</p>
      ) : null}
      {ofRead.error ? <p className="mt-1 text-danger">{ofRead.error}</p> : null}
      {ofRead.kickReason ? <p className="mt-1 text-danger">{ofRead.kickReason}</p> : null}
      {failed.length && !ofRead.error ? <p className="mt-1 text-danger">{failed.map((item) => item.reason ?? `${item.label} incompleta`).join(" · ")}</p> : null}
    </div>
  );
}

function OfSyncStatus({ gaps, ofRead }: { gaps: NonNullable<FanListsView["gaps"]>; ofRead: FanListsView["ofRead"] }) {
  const order = ["active", "expired", "following", "rebill_on", "rebill_off"] as const;
  const byKey = new Map(gaps.ofLists.map((item) => [item.key, item]));
  return (
    <div className="mt-3 rounded-lg border border-line bg-raised/60 px-3 py-2.5" aria-label="Lectura de las listas de OnlyFans">
      <p className="flex items-center gap-1.5 text-xs font-medium"><Info className="h-3.5 w-3.5 text-primary-d" aria-hidden />Lectura de las listas de OnlyFans</p>
      {ofRead ? <OfReadAdmin ofRead={ofRead} /> : null}
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        {order.map((key) => {
          const item = byKey.get(key);
          const label = key === "active" ? "Activos" : key === "expired" ? "Caducados" : OF_LIST_LABELS[key];
          return (
            <li key={key}>
              <span className="font-medium text-ink">{label}:</span>{" "}
              {item ? (item.complete ? `${item.fans} (completa, ${stamp(item.syncedAt)})${item.declared != null && item.declared > item.fans ? ` · OnlyFans declara ${item.declared}` : item.reason ? ` · último intento: ${item.reason}` : ""}` : `incompleta${item.reason ? `: ${item.reason}` : ""}`) : "sin leer todavía"}
            </li>
          );
        })}
      </ul>
      {order.some((key) => !byKey.get(key)?.complete) ? (
        <p className="mt-1.5 text-[11px] text-muted">Las listas que dependen de una lectura incompleta enseñan «Sin datos» hasta que OnlyFans entregue la lista entera. Se reintenta en cada corte y al pulsar «Actualizar».</p>
      ) : null}
    </div>
  );
}

function AutofollowCard({ enabled, canChange, busy, onToggle }: { enabled: boolean; canChange: boolean; busy: boolean; onToggle: (next: boolean) => void }) {
  return (
    <section className="overflow-hidden rounded-xl border border-line bg-white shadow-sm" aria-label="Autofollow">
      <div className="h-[3px] w-full bg-[#3b6cff]" aria-hidden />
      <div className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: "#3b6cff1a", color: "#3b6cff" }}><UserPlus className="h-4 w-4" aria-hidden /></span>
          <div>
            <h3 className="font-display text-sm font-semibold">Autofollow de fans nuevos</h3>
            <p className="mt-1 text-xs text-muted">
              Seguir a cada fan nuevo que se suscriba sería una acción de escritura en OnlyFans. Este interruptor solo queda guardado por creadora (apagado por defecto)
              y <strong>hoy no sigue a nadie</strong>: la ejecución no existe todavía y requiere un OK aparte.
            </p>
            <p className="mt-1 flex items-center gap-1 text-[11px] text-muted"><ShieldAlert className="h-3 w-3" aria-hidden />Ritmo previsto: un follow cada varios segundos, nunca en ráfaga.</p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Autofollow de fans nuevos"
          disabled={busy || !canChange}
          onClick={() => onToggle(!enabled)}
          className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${enabled ? "bg-[#3b6cff]" : "bg-line"}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${enabled ? "left-[22px]" : "left-0.5"}`} />
        </button>
      </div>
      {!canChange ? <p className="mt-2 text-[11px] text-muted">Solo la dueña puede cambiarlo.</p> : null}
      </div>
    </section>
  );
}

function EditorDrawer({
  draft, creatorId, busy, onChange, onCancel, onSave,
}: {
  draft: Draft;
  creatorId: string;
  busy: boolean;
  onChange: (next: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const custom = draft.kind === "custom";
  const [preview, setPreview] = useState<FanListPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const ticket = useRef(0);
  const criteriaKey = JSON.stringify(draft.rows);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  useEffect(() => {
    const mine = ++ticket.current;
    if (draft.rows.length === 0) {
      setPreview(null);
      setPreviewError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      previewFanList({ data: { creatorId, criteria: criteriaFromRows(draft.rows) } })
        .then((result) => {
          if (ticket.current !== mine) return;
          setPreview(result);
          setPreviewError(null);
        })
        .catch((err: unknown) => {
          if (ticket.current !== mine) return;
          setPreview(null);
          setPreviewError(friendlyError(err, "No se ha podido calcular la vista previa"));
        })
        .finally(() => {
          if (ticket.current === mine) setLoading(false);
        });
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [criteriaKey, creatorId]);

  const setRow = (index: number, patch: Partial<FilterRow>) => onChange({ ...draft, rows: draft.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  const canTouch = (field: string | undefined) => custom || (field !== undefined && draft.editable?.has(field) === true);
  const modified = draft.defaultRows ? !sameRows(draft.rows, draft.defaultRows) : false;
  const free = custom ? addableKinds(draft.rows) : [];
  const invalid = custom && (!draft.name.trim() || draft.rows.length === 0);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" role="dialog" aria-modal="true" aria-label={draft.id ? `Editar lista ${draft.name}` : "Crear lista"} onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}>
      <div className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold">{draft.id ? (custom ? "Editar lista" : "Editar lista base") : "Crear lista"}</h2>
            <p className="mt-0.5 text-xs text-muted">
              {custom ? "Entran los fans que cumplan todos los filtros a la vez." : "Solo se pueden cambiar las cifras. Lo que viene de OnlyFans está bloqueado."}
            </p>
          </div>
          <button type="button" onClick={onCancel} aria-label="Cerrar" className="rounded-md p-1 text-muted hover:bg-raised"><X className="h-4 w-4" aria-hidden /></button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <label className="block text-xs font-medium text-muted">
            Nombre
            <Field
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              maxLength={60}
              disabled={!custom}
              placeholder="Por ejemplo: Compradores de agosto"
              className="mt-1"
              aria-label="Nombre de la lista"
            />
          </label>

          <div className="space-y-2.5">
            <p className="text-xs font-medium text-muted">Filtros</p>
            {draft.rows.length === 0 ? <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted">Todavía no hay filtros. Añade el primero.</p> : null}
            {draft.rows.map((row, index) => (
              <FilterEditor
                key={row.kind}
                row={row}
                canRemove={custom}
                canTouch={canTouch}
                onChange={(patch) => setRow(index, patch)}
                onRemove={() => onChange({ ...draft, rows: draft.rows.filter((_, i) => i !== index) })}
              />
            ))}
            {custom ? (
              <div className="flex items-center gap-2">
                <Select
                  value=""
                  disabled={free.length === 0}
                  onChange={(event) => {
                    const kind = event.target.value as FilterKind;
                    if (kind) onChange({ ...draft, rows: [...draft.rows, newRow(kind)] });
                  }}
                  aria-label="Añadir filtro"
                  className="block"
                >
                  <option value="">{free.length ? "+ Añadir filtro…" : "Ya están todos los filtros"}</option>
                  {free.map((kind) => (
                    <option key={kind} value={kind}>{KIND_TITLES[kind]}</option>
                  ))}
                </Select>
              </div>
            ) : null}
          </div>

          <div className="rounded-xl border border-line bg-raised/60 p-3" aria-live="polite" aria-label="Vista previa">
            <p className="flex items-center gap-1.5 text-xs font-medium text-muted">
              <Eye className="h-3.5 w-3.5" aria-hidden />Vista previa en vivo
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            </p>
            {draft.rows.length === 0 ? (
              <p className="mt-1 text-xs text-muted">Pon al menos un filtro para ver cuántos fans entrarían.</p>
            ) : previewError ? (
              <p className="mt-1 text-xs text-danger">{previewError}</p>
            ) : preview ? (
              <>
                <p className="mt-1 font-display text-2xl font-semibold" aria-label={`Entrarían ${preview.count} fans`}>
                  {preview.count === 0 && preview.noData > 0 ? <span className="text-xl text-muted">Sin datos</span> : preview.count}
                  <span className="ml-1.5 text-sm font-normal text-muted">{preview.count === 0 && preview.noData > 0 ? "no hay dato fiable para decidirlo" : "fans entrarían"}</span>
                </p>
                {preview.noData > 0 ? <p className="text-xs text-muted">Sin datos: {preview.noData} fans no tienen el dato que pide algún filtro y no entran.</p> : null}
                {preview.sample.length ? <p className="mt-1 text-xs text-muted">Por ejemplo: {preview.sample.join(", ")}</p> : null}
              </>
            ) : (
              <p className="mt-1 text-xs text-muted">Calculando…</p>
            )}
            <p className="mt-1.5 text-[11px] text-muted">No se guarda nada hasta que pulses «Guardar». Los importes son el gasto total que enseña el CRM, en dólares.</p>
          </div>
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <Button disabled={busy || invalid} onClick={onSave}>Guardar</Button>
          <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
          {!custom && draft.defaultRows ? (
            <Button variant="soft" disabled={busy || !modified} onClick={() => onChange({ ...draft, rows: draft.defaultRows!.map((row) => ({ ...row })) })}>
              <RotateCcw className="mr-1 inline h-3.5 w-3.5" aria-hidden />Volver a valores por defecto
            </Button>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

function FilterEditor({
  row, canRemove, canTouch, onChange, onRemove,
}: {
  row: FilterRow;
  canRemove: boolean;
  canTouch: (field: string | undefined) => boolean;
  onChange: (patch: Partial<FilterRow>) => void;
  onRemove: () => void;
}) {
  const def = filterDef(row.kind);
  const unit = def.unit;
  const [k1, k2] = def.keys;
  const numeric = def.fields > 0;
  const inputs: Array<{ value: string; field: string | undefined; set: (value: string) => void }> = ([
    { value: row.a, field: k1, set: (value: string) => onChange({ a: value }) },
    { value: row.b, field: k2, set: (value: string) => onChange({ b: value }) },
  ] as Array<{ value: string; field: string | undefined; set: (value: string) => void }>).slice(0, def.fields);
  const editable = numeric ? inputs.some((input) => canTouch(input.field)) : canRemove;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-white px-3 py-2.5" aria-label={`Filtro ${KIND_TITLES[row.kind]}`}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
        {def.parts.map((part, index) => (
          <span key={index} className="contents">
            <span>{part}</span>
            {numeric && inputs[index] ? (
              <Field
                value={inputs[index]!.value}
                onChange={(event) => inputs[index]!.set(event.target.value)}
                disabled={!canTouch(inputs[index]!.field)}
                inputMode="decimal"
                placeholder="sin límite"
                aria-label={`${KIND_TITLES[row.kind]} ${index + 1}${unit ? ` (${unit})` : ""}`}
                className="!w-24"
              />
            ) : null}
          </span>
        ))}
        {def.options ? (
          <Select value={row.sel} onChange={(event) => onChange({ sel: event.target.value })} disabled={!canRemove} aria-label={KIND_TITLES[row.kind]} className="block">
            {def.options.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </Select>
        ) : null}
      </div>
      {!editable && !canRemove ? <Badge tone="muted">Fijo</Badge> : null}
      {canRemove ? (
        <button type="button" onClick={onRemove} aria-label={`Quitar filtro ${KIND_TITLES[row.kind]}`} className="rounded-md p-1 text-muted hover:bg-raised hover:text-danger">
          <X className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
