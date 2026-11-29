import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Badge, Button, Field, Panel, Select } from "@/components/ui";
import { useCrm } from "@/lib/crm";
import { segmentLabel } from "@/lib/fan-segments";
import { rememberOpenThread } from "@/lib/open-thread";
import { rememberMassPreset } from "@/lib/mass-preset";
import { loadSmartLists, type SmartFanRow, type SmartListsView } from "@/lib/smart-lists-api";
import type { SmartGroupId } from "@/lib/smart-lists";

const money = (cents: number | null) => (cents == null ? "Sin datos" : `$${(cents / 100).toFixed(2)}`);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("es-ES") : "Sin datos");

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

/** Listas reales por creadora: A recuperar, Inactivos y Renovación en riesgo. Nunca mezcla creadoras. */
export function SmartListsPanel() {
  const navigate = useNavigate();
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const [recoverDays, setRecoverDays] = useState("14");
  const [onlyActive, setOnlyActive] = useState(false);
  const [view, setView] = useState<SmartListsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!creatorId) return;
    let alive = true;
    setBusy(true);
    setError(null);
    loadSmartLists({ data: { creatorId, recoverDays: Number(recoverDays) || 14, onlyActive } })
      .then((result) => alive && setView(result))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se han podido cargar las listas"))
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [creatorId, recoverDays, onlyActive]);

  function openChat(row: SmartFanRow) {
    rememberOpenThread({ creatorId, threadKey: null, fanKey: row.fanKey });
    void navigate({ to: "/mensajes" });
  }

  function useInMass(group: SmartGroupId) {
    rememberMassPreset({ creatorId, groups: [group], recoverDays: Number(recoverDays) || 14 });
    void navigate({ to: "/funciones", search: { tab: "masivos" } });
  }

  return (
    <div className="space-y-4">
      <Panel title="Listas inteligentes de fans reales">
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="text-xs text-muted">
            Creadora
            <Select value={creatorId} onChange={(event) => setCreatorId(event.target.value)} className="mt-1 block" aria-label="Creadora">
              {creators.map((creator) => (
                <option key={creator.id} value={creator.id}>{creator.name}</option>
              ))}
            </Select>
          </label>
          <label className="text-xs text-muted">
            Días sin comprar ni escribir (A recuperar)
            <Field value={recoverDays} onChange={(event) => setRecoverDays(event.target.value)} inputMode="numeric" className="mt-1 w-24" aria-label="Días para recuperar" />
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={onlyActive} onChange={(event) => setOnlyActive(event.target.checked)} />
            Solo suscripción activa
          </label>
          {busy ? <span className="text-xs text-muted">Cargando…</span> : null}
        </div>
        <p className="mt-2 text-xs text-muted">
          Salen de los fans que el CRM ya leyó de OnlyFans. Un fan sin el dato que pide la regla no entra y se cuenta como «Sin datos».
          Cada lista es de una sola creadora.
        </p>
        {error ? <p className="mt-2 text-sm text-danger">{error}</p> : null}
      </Panel>
      {view ? (
        <>
          <ListBlock
            title="Fans a recuperar"
            hint={`Whale y Top spender (más de 100 $) con ${view.recoverDays} días o más sin comprar ni escribir.`}
            group="recuperar"
            data={view.lists.recuperar}
            onChat={openChat}
            onMass={useInMass}
            extra={(row) => `Gasto ${money(row.spentCents)} · ${segmentLabel(row.tier === "sin-gasto" ? "freeloader" : row.tier)}`}
          />
          <ListBlock
            title="Inactivos"
            hint={`${view.inactiveDays} días o más sin mensajes, compras ni renovaciones.`}
            group="inactivos"
            data={view.lists.inactivos}
            onChat={openChat}
            onMass={useInMass}
            extra={(row) => `Gasto ${money(row.spentCents)} · ${row.status === "active" ? "suscrito" : "caducado"}`}
          />
          <ListBlock
            title="Renovación en riesgo"
            hint={`Renovación automática desactivada o suscripción que caduca en ${view.renewalDays} días. Solo si OnlyFans da el dato.`}
            group="riesgo"
            data={view.lists.riesgo}
            onChat={openChat}
            onMass={useInMass}
            extra={(row) => `Caduca ${day(row.expiresAt)} · renovación ${row.renewAuto == null ? "Sin datos" : row.renewAuto ? "activa" : "desactivada"}`}
          />
        </>
      ) : null}
    </div>
  );
}

function ListBlock({
  title,
  hint,
  group,
  data,
  onChat,
  onMass,
  extra,
}: {
  title: string;
  hint: string;
  group: SmartGroupId;
  data: { rows: SmartFanRow[]; total: number; sinDatos: number };
  onChat: (row: SmartFanRow) => void;
  onMass: (group: SmartGroupId) => void;
  extra: (row: SmartFanRow) => string;
}) {
  return (
    <Panel
      title={`${title} · ${data.total}`}
      action={<Button variant="soft" disabled={data.total === 0} onClick={() => onMass(group)}>Usar en un masivo</Button>}
    >
      <p className="text-xs text-muted">{hint}</p>
      {data.sinDatos > 0 ? <p className="mt-1 text-xs text-muted">Sin datos para decidir: {data.sinDatos} fans.</p> : null}
      {data.total === 0 ? <p className="mt-3 text-sm text-muted">Nadie cumple la regla ahora.</p> : null}
      <ul className="mt-3 divide-y divide-line text-sm">
        {data.rows.map((row) => (
          <li key={row.fanKey} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              <span className="block truncate font-medium">{row.label}{row.handle ? <span className="ml-1 text-xs text-muted">@{row.handle}</span> : null}</span>
              <span className="block text-xs text-muted">
                {extra(row)} · último contacto {row.daysSinceInteraction == null ? "Sin datos" : `hace ${row.daysSinceInteraction} días`}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              {row.status === "expired" ? <Badge tone="danger">Caducado</Badge> : null}
              <Button variant="ghost" onClick={() => onChat(row)}>Abrir chat</Button>
            </span>
          </li>
        ))}
      </ul>
      {data.total > data.rows.length ? <p className="mt-2 text-xs text-muted">Se muestran {data.rows.length} de {data.total}. El masivo usa todos.</p> : null}
    </Panel>
  );
}
