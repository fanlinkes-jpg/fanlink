import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Badge, Button, Field, Panel, Select } from "@/components/ui";
import { useCrm } from "@/lib/crm";
import { FIELD_LABELS, type ListCriteria, type NumericField } from "@/lib/fan-lists";
import { rememberOpenThread } from "@/lib/open-thread";
import { rememberMassPreset } from "@/lib/mass-preset";
import {
  loadFanListFans, loadFanLists, removeFanList, resetFanList, saveFanList,
  type FanListCard, type FanListFanRow, type FanListFansView, type FanListsView,
} from "@/lib/smart-lists-api";
import { segmentLabel } from "@/lib/fan-segments";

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

type Draft = { id: string | null; kind: "base" | "custom"; name: string; values: Record<string, string>; status: "" | "active" | "expired"; renewal: "" | "on" | "off"; ppvNoTips: boolean; defaults: ListCriteria | null; editable: NumericField[] };

const CUSTOM_FIELDS: NumericField[] = ["spendOverCents", "spendUpToCents", "subAgeMinDays", "subAgeMaxDays", "sinceBuyMinDays", "sinceBuyMaxDays"];

const toInput = (field: NumericField, value: number | undefined) => (value === undefined ? "" : String(field.endsWith("Cents") ? value / 100 : value));

function draftFor(list: FanListCard | null): Draft {
  if (!list) return { id: null, kind: "custom", name: "", values: {}, status: "", renewal: "", ppvNoTips: false, defaults: null, editable: CUSTOM_FIELDS };
  const fields = list.kind === "base" ? list.editable : CUSTOM_FIELDS;
  return {
    id: list.id,
    kind: list.kind,
    name: list.name,
    values: Object.fromEntries(fields.map((field) => [field, toInput(field, list.criteria[field])])),
    status: list.criteria.status ?? "",
    renewal: list.criteria.renewal === "on" || list.criteria.renewal === "off" ? list.criteria.renewal : "",
    ppvNoTips: list.criteria.ppvNoTips === true,
    defaults: list.defaults,
    editable: fields,
  };
}

function criteriaOf(draft: Draft): ListCriteria {
  const out: Record<string, unknown> = {};
  for (const field of draft.editable) {
    const text = (draft.values[field] ?? "").trim().replace(",", ".");
    if (text === "") continue;
    const n = Number(text);
    out[field] = Number.isFinite(n) ? (field.endsWith("Cents") ? Math.round(n * 100) : n) : text;
  }
  if (draft.kind === "custom") {
    if (draft.status) out.status = draft.status;
    if (draft.renewal) out.renewal = draft.renewal;
    if (draft.ppvNoTips) out.ppvNoTips = true;
  }
  return out as ListCriteria;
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
        setView(await loadFanLists({ data: { creatorId, refresh } }));
        if (refresh) toast.success("Listas actualizadas");
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se han podido cargar las listas");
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

  async function run(action: () => Promise<FanListsView>, ok: string, closeEditor = true) {
    setBusy(true);
    setError(null);
    try {
      setView(await action());
      if (closeEditor) setDraft(null);
      setFansOf(null);
      toast.success(ok);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se ha podido guardar");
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
      setError(err instanceof Error ? err.message : "No se han podido cargar los fans");
    } finally {
      setBusy(false);
    }
  }

  function openChat(row: FanListFanRow) {
    rememberOpenThread({ creatorId, threadKey: null, fanKey: row.fanKey });
    void navigate({ to: "/mensajes" });
  }

  function useInMass(list: FanListCard) {
    rememberMassPreset({ creatorId, groups: [`list:${list.id}`] });
    void navigate({ to: "/funciones", search: { tab: "masivos" } });
  }

  const canEdit = view?.canEdit === true;
  const gaps = view?.gaps;

  return (
    <div className="space-y-4">
      <Panel
        title="Listas de fans"
        action={
          <div className="flex items-center gap-2">
            <Button variant="soft" disabled={busy || !creatorId} onClick={() => void load(true)}>Actualizar</Button>
            {canEdit ? <Button disabled={busy} onClick={() => setDraft(draftFor(null))}>Crear lista</Button> : null}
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
          {busy ? <span className="text-xs text-muted">Cargando…</span> : null}
        </div>
        <p className="mt-2 text-xs text-muted">
          Cada creadora tiene sus listas. Un fan puede estar en varias. Se recalculan cada día en el corte de las 08:00 (hora de Madrid) y al pulsar «Actualizar».
          El gasto es el mismo que enseña la ficha del fan en el CRM. Un fan sin el dato que pide la lista no entra y se cuenta como «Sin datos».
        </p>
        {gaps && gaps.fans > 0 ? <GapsNote gaps={gaps} /> : null}
        {gaps && gaps.fans === 0 ? <p className="mt-2 text-xs text-muted">Esta creadora todavía no tiene fans sincronizados: las listas estarán vacías hasta la primera lectura.</p> : null}
        {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      </Panel>

      {draft ? (
        <Editor
          draft={draft}
          busy={busy}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => void run(() => saveFanList({ data: { creatorId, id: draft.id, name: draft.name, criteria: criteriaOf(draft) } }), draft.id ? "Lista guardada" : "Lista creada")}
          onReset={draft.kind === "base" && draft.id ? () => void run(() => resetFanList({ data: { creatorId, id: draft.id! } }), "Valores por defecto restaurados") : undefined}
        />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {(view?.lists ?? []).map((list) => (
          <article key={list.id} className="flex flex-col rounded-xl border border-line bg-white p-4 shadow-sm" aria-label={`Lista ${list.name}`}>
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-display text-sm font-semibold">{list.name}</h3>
              <span className="flex shrink-0 gap-1">
                {list.kind === "base" ? <Badge tone="primary">Base</Badge> : <Badge tone="gold">Propia</Badge>}
                {list.modified ? <Badge tone="muted">Editada</Badge> : null}
              </span>
            </div>
            <p className="mt-2 font-display text-3xl font-semibold" aria-label={`${list.name}: ${list.count ?? "sin calcular"} fans`}>{list.count ?? "—"}</p>
            <p className="text-xs text-muted">
              {list.count == null ? "Sin calcular todavía" : `fans${list.noData ? ` · Sin datos: ${list.noData}` : ""}`}
            </p>
            <p className="mt-2 text-xs">{list.description}</p>
            <p className="mt-1 text-[11px] text-muted">Calculada: {stamp(list.refreshedAt)}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="ghost" disabled={busy || !list.count} onClick={() => void showFans(list)}>Ver fans</Button>
              <Button variant="soft" disabled={!list.count} onClick={() => useInMass(list)}>Usar en un masivo</Button>
              {canEdit && (list.kind === "custom" || list.editable.length > 0) ? <Button variant="soft" disabled={busy} onClick={() => setDraft(draftFor(list))}>Editar</Button> : null}
              {canEdit && list.kind === "custom" ? (
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`¿Borrar la lista «${list.name}»? Solo se borra la lista, no los fans.`)) void run(() => removeFanList({ data: { creatorId, id: list.id } }), "Lista borrada");
                  }}
                >
                  Borrar
                </Button>
              ) : null}
            </div>
          </article>
        ))}
      </div>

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
    </div>
  );
}

function GapsNote({ gaps }: { gaps: NonNullable<FanListsView["gaps"]> }) {
  const notes: string[] = [];
  if (gaps.noSpend) notes.push(`${gaps.noSpend} sin gasto total`);
  if (gaps.noSubscribed) notes.push(`${gaps.noSubscribed} sin fecha de suscripción`);
  if (gaps.noRenewal) notes.push(`${gaps.noRenewal} sin dato de renovación`);
  if (gaps.noBreakdown) notes.push(`${gaps.noBreakdown} sin el desglose de PPV y propinas (solo lo tienen los fans con ficha leída)`);
  if (!gaps.hasMovements) notes.push("sin movimientos de pagos sincronizados: «Inactivos» y «Gastó en los últimos 7 días» solo cuentan fans con fecha de compra conocida");
  if (notes.length === 0) return null;
  return <p className="mt-2 rounded-md bg-raised px-3 py-2 text-xs text-muted">De {gaps.fans} fans: {notes.join(" · ")}. Esos fans salen como «Sin datos» en las listas que dependen de ese dato.</p>;
}

function Editor({
  draft, busy, onChange, onCancel, onSave, onReset,
}: {
  draft: Draft;
  busy: boolean;
  onChange: (next: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
  onReset?: () => void;
}) {
  const custom = draft.kind === "custom";
  const set = (field: string, value: string) => onChange({ ...draft, values: { ...draft.values, [field]: value } });
  return (
    <Panel title={draft.id ? (custom ? "Editar lista" : `Editar valores de «${draft.name}»`) : "Crear lista"}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {custom ? (
          <label className="text-xs text-muted sm:col-span-2 lg:col-span-3">
            Nombre
            <Field value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} maxLength={60} placeholder="Por ejemplo: Compradores de agosto" className="mt-1" aria-label="Nombre de la lista" />
          </label>
        ) : null}
        {draft.editable.map((field) => (
          <label key={field} className="text-xs text-muted">
            {FIELD_LABELS[field].label} ({FIELD_LABELS[field].unit})
            <Field
              value={draft.values[field] ?? ""}
              onChange={(event) => set(field, event.target.value)}
              inputMode="decimal"
              placeholder={custom ? "Sin límite" : ""}
              className="mt-1"
              aria-label={FIELD_LABELS[field].label}
            />
          </label>
        ))}
        {custom ? (
          <>
            <label className="text-xs text-muted">
              Estado de la suscripción
              <Select value={draft.status} onChange={(event) => onChange({ ...draft, status: event.target.value as Draft["status"] })} className="mt-1 block" aria-label="Estado de la suscripción">
                <option value="">Cualquiera</option>
                <option value="active">Activa</option>
                <option value="expired">Caducada</option>
              </Select>
            </label>
            <label className="text-xs text-muted">
              Renovación automática
              <Select value={draft.renewal} onChange={(event) => onChange({ ...draft, renewal: event.target.value as Draft["renewal"] })} className="mt-1 block" aria-label="Renovación automática">
                <option value="">Cualquiera</option>
                <option value="on">Activada</option>
                <option value="off">Desactivada</option>
              </Select>
            </label>
            <label className="flex items-center gap-2 pt-5 text-xs text-muted">
              <input type="checkbox" checked={draft.ppvNoTips} onChange={(event) => onChange({ ...draft, ppvNoTips: event.target.checked })} />
              Compra PPV pero nunca da propinas
            </label>
          </>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-muted">
        {custom
          ? "Deja en blanco lo que no quieras filtrar. Tienen que cumplirse todos los criterios a la vez. Los importes son el gasto total que enseña el CRM, en dólares."
          : "Solo se editan las cifras de esta lista base. Los importes son el gasto total que enseña el CRM, en dólares."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button disabled={busy || (custom && !draft.name.trim())} onClick={onSave}>Guardar</Button>
        {onReset ? <Button variant="soft" disabled={busy} onClick={onReset}>Volver a valores por defecto</Button> : null}
        <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
      </div>
    </Panel>
  );
}
