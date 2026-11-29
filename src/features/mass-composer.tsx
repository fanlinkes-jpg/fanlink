import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Field, Panel, Select } from "@/components/ui";
import { useCrm } from "@/lib/crm";
import { useSmartCreator } from "@/features/smart-lists-panel";
import { listOnlineFans } from "@/lib/of-sessions";
import { campaignSendFlag, listRealCampaigns, type CampaignDraftView } from "@/lib/of-campaigns";
import { loadCopyTemplates, loadFanLists, type FanListCard, previewMass, removeTemplate, saveMass, saveTemplate, type CopyTemplate, type MassPreviewView, type Service } from "@/lib/smart-lists-api";
import { takeMassPreset } from "@/lib/mass-preset";
import type { MassGroupId } from "@/lib/smart-lists";
import { tierLabel, type MassMode, type OnlineFanInput } from "@/lib/mass-plan";
import { dollars } from "@/lib/ppv-suggest";

const SERVICE_LABELS: Record<Service, string> = { sexting: "Sexting", videollamada: "Videollamada", personalizado: "Personalizado", bundle: "Bundles" };
const SERVICES = Object.keys(SERVICE_LABELS) as Service[];

/** Masivos en una pantalla: modo, grupos de fans, copy por servicio, medio, PPV por segmento, vista previa y borrador. No envía. */
export function MassComposer() {
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const vault = useCrm((s) => s.vault);
  const [mode, setMode] = useState<MassMode>("general");
  const [groups, setGroups] = useState<MassGroupId[]>([]);
  const [all, setAll] = useState(false);
  const [lists, setLists] = useState<FanListCard[]>([]);
  const [onlyActive, setOnlyActive] = useState(false);
  const [templates, setTemplates] = useState<CopyTemplate[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [service, setService] = useState<Service>("sexting");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [body, setBody] = useState("Hola {nombre}");
  const [vaultIds, setVaultIds] = useState<string[]>([]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [when, setWhen] = useState("");
  const [online, setOnline] = useState<OnlineFanInput[] | null>(null);
  const [onlineNote, setOnlineNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<MassPreviewView | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<CampaignDraftView[]>([]);
  const [sendEnabled, setSendEnabled] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const preset = takeMassPreset();
    if (preset) {
      setCreatorId(preset.creatorId);
      setGroups(preset.groups);
    }
    void loadCopyTemplates().then((result) => {
      setTemplates(result.templates);
      setCanEdit(result.canEdit);
    }).catch(() => setTemplates([]));
    void listRealCampaigns().then(setDrafts).catch(() => setDrafts([]));
    void campaignSendFlag().then((flag) => setSendEnabled(flag.sendEnabled)).catch(() => setSendEnabled(false));
  }, []);

  // Cambiar de creadora o de modo vacía lo que no se puede mezclar.
  useEffect(() => {
    setOnline(null);
    setOnlineNote(null);
    setVaultIds([]);
  }, [creatorId, mode]);

  // Las listas de la creadora (base y propias) son los grupos de fans. Cada creadora tiene las suyas.
  useEffect(() => {
    if (!creatorId) return;
    let alive = true;
    setLists([]);
    loadFanLists({ data: { creatorId } })
      .then((view) => alive && setLists(view.lists))
      .catch(() => alive && setLists([]));
    return () => {
      alive = false;
    };
  }, [creatorId]);

  const listName = useMemo(() => new Map(lists.map((list) => [`list:${list.id}`, list.name])), [lists]);
  const request = useMemo(
    () => ({ creatorId, mode, groups, all, onlyActive, body, online: mode === "online" ? online ?? [] : undefined }),
    [creatorId, mode, groups, all, onlyActive, body, online],
  );

  useEffect(() => {
    if (!creatorId) return;
    let alive = true;
    const timer = setTimeout(() => {
      previewMass({ data: request })
        .then((result) => {
          if (!alive) return;
          setPreview(result);
          setPreviewError(null);
        })
        .catch((error: unknown) => alive && setPreviewError(error instanceof Error ? error.message : "No se ha podido calcular la audiencia"));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [request, creatorId]);

  async function readOnline() {
    setBusy(true);
    try {
      const result = await listOnlineFans({ data: { creatorId } });
      setOnline(result.fans.map((fan) => ({ fanKey: fan.fanKey, name: fan.fanName, handle: fan.fanHandle, spentCents: fan.spentCents })));
      setOnlineNote(result.fans.length ? `${result.fans.length} fans conectados ahora.` : result.reason ?? "Nadie en línea.");
    } catch (error: unknown) {
      setOnlineNote(error instanceof Error ? error.message : "No se ha podido leer quién está en línea");
    } finally {
      setBusy(false);
    }
  }

  function toggle(group: MassGroupId) {
    setAll(false);
    setGroups((current) => (current.includes(group) ? current.filter((item) => item !== group) : [...current, group]));
  }

  function useSuggested() {
    const next: Record<string, string> = { ...prices };
    for (const tier of preview?.tiers ?? []) if (tier.suggestion) next[tier.tier] = String(tier.suggestion.cents / 100);
    setPrices(next);
  }

  function pricesCents(): Record<string, number | null> {
    return Object.fromEntries(
      (preview?.tiers ?? []).map((tier) => {
        const raw = (prices[tier.tier] ?? "").trim();
        return [tier.tier, raw ? Math.round(Number(raw) * 100) : null];
      }),
    );
  }

  async function save(schedule: boolean) {
    setBusy(true);
    try {
      const draft = await saveMass({
        data: {
          ...request,
          name,
          vaultIds,
          prices: pricesCents(),
          scheduledAt: schedule && mode === "general" && when ? new Date(when).toISOString() : null,
          templateId,
          service,
        },
      });
      setDrafts(await listRealCampaigns());
      toast.success(`${draft.status === "scheduled" ? "Programado (no se envía)" : "Borrador guardado"} · ${draft.recipientCount} destinatarios`);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "No se ha podido guardar");
    } finally {
      setBusy(false);
    }
  }

  async function saveAsTemplate(update: boolean) {
    const title = update ? templates.find((item) => item.id === templateId)?.title : window.prompt("Título de la plantilla");
    if (!title) return;
    try {
      const saved = await saveTemplate({ data: { id: update ? templateId : null, service, title, body } });
      setTemplateId(saved.id);
      setTemplates((await loadCopyTemplates()).templates);
      toast.success("Plantilla guardada");
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "No se ha podido guardar la plantilla");
    }
  }

  async function deleteTemplate() {
    if (!templateId || !window.confirm("¿Borrar esta plantilla?")) return;
    await removeTemplate({ data: { id: templateId } });
    setTemplateId(null);
    setTemplates((await loadCopyTemplates()).templates);
  }

  const media = vault.filter((item) => item.creatorId === creatorId);
  const shown = templates.filter((item) => item.service === service);
  const noAudience = (mode === "general" && !all && groups.length === 0) || (preview?.recipients ?? 0) === 0;

  return (
    <div className="space-y-4">
      <Panel title="1 · Tipo de masivo y audiencia">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-muted">
            Creadora
            <Select value={creatorId} onChange={(event) => setCreatorId(event.target.value)} className="mt-1 block" aria-label="Creadora">
              {creators.map((creator) => (
                <option key={creator.id} value={creator.id}>{creator.name}</option>
              ))}
            </Select>
          </label>
          <div className="flex gap-1 rounded-md border border-line p-1">
            {(["general", "online"] as const).map((item) => (
              <button key={item} type="button" onClick={() => setMode(item)} className={`rounded-md px-3 py-1 text-sm ${mode === item ? "bg-raised text-fg" : "text-muted"}`}>
                {item === "general" ? "Masivo general" : "Masivo online"}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={onlyActive} onChange={(event) => setOnlyActive(event.target.checked)} />
            Solo suscripción activa
          </label>
        </div>
        {mode === "online" ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <Button variant="soft" disabled={busy || !creatorId} onClick={() => void readOnline()}>Leer fans conectados ahora</Button>
            <span className="text-muted">{onlineNote ?? "Solo toca a los fans conectados. Es solo borrador: los destinatarios se vuelven a leer al enviar."}</span>
          </div>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <label className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-sm">
            <input type="checkbox" checked={all} onChange={(event) => { setAll(event.target.checked); if (event.target.checked) setGroups([]); }} />
            {mode === "online" ? "Todos los conectados" : "Todos los fans"}
          </label>
          {lists.map((list) => {
            const id: MassGroupId = `list:${list.id}`;
            return (
              <label key={list.id} title={list.description} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-sm">
                <input type="checkbox" checked={groups.includes(id)} onChange={() => toggle(id)} />
                {list.name}
                {list.count != null && mode === "general" ? <span className="text-xs text-muted">{list.count}</span> : null}
              </label>
            );
          })}
          {lists.length === 0 ? <span className="text-xs text-muted">Cargando las listas de esta creadora…</span> : null}
        </div>
        <p className="mt-2 text-sm">
          {previewError ? <span className="text-danger">{previewError}</span> : preview ? <>Destinatarios: <strong>{preview.recipients}</strong>{preview.onlineUnknown ? ` · ${preview.onlineUnknown} conectados aún sin sincronizar` : ""}</> : "Calculando…"}
        </p>
      </Panel>

      <Panel title="2 · Copy por servicio">
        <div className="flex flex-wrap gap-1">
          {SERVICES.map((item) => (
            <button key={item} type="button" onClick={() => setService(item)} className={`rounded-md px-3 py-1 text-sm ${service === item ? "bg-raised text-fg" : "text-muted"}`}>
              {SERVICE_LABELS[item]}
            </button>
          ))}
        </div>
        <ul className="mt-2 grid gap-2 md:grid-cols-2">
          {shown.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => { setTemplateId(item.id); setBody(item.body); }} className={`w-full rounded-md border px-3 py-2 text-left text-sm ${templateId === item.id ? "border-primary" : "border-line"}`}>
                <span className="block font-medium">{item.title}</span>
                <span className="block text-xs text-muted">{item.body}</span>
              </button>
            </li>
          ))}
          {shown.length === 0 ? <li className="text-sm text-muted">No hay plantillas de este servicio.</li> : null}
        </ul>
        <textarea value={body} onChange={(event) => setBody(event.target.value)} rows={4} aria-label="Texto del masivo" className="mt-3 w-full rounded-md border border-line bg-bg px-3 py-2 text-sm" />
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <button type="button" className="underline" onClick={() => setBody((current) => `${current}{nombre}`)}>Insertar {"{nombre}"}</button>
          <span>{"{nombre}"} es la primera palabra del apodo del fan (o de su nombre).</span>
          {canEdit ? (
            <>
              <Button variant="ghost" onClick={() => void saveAsTemplate(false)}>Guardar como plantilla nueva</Button>
              {templateId ? <Button variant="ghost" onClick={() => void saveAsTemplate(true)}>Actualizar plantilla</Button> : null}
              {templateId ? <Button variant="danger" onClick={() => void deleteTemplate()}>Borrar plantilla</Button> : null}
            </>
          ) : null}
        </div>
      </Panel>

      <Panel title="3 · Medio de la bóveda">
        <select multiple value={vaultIds} onChange={(event) => setVaultIds([...event.target.selectedOptions].map((option) => option.value))} aria-label="Medios de la bóveda" className="block h-24 w-full rounded-md border border-line text-sm">
          {media.map((item) => (
            <option key={item.id} value={item.id}>{item.title}</option>
          ))}
        </select>
        {media.length === 0 ? <p className="mt-1 text-xs text-muted">Sin medios para esta creadora.</p> : null}
      </Panel>

      <Panel title="4 · PPV por segmento" action={<Button variant="soft" onClick={useSuggested} disabled={!preview?.tiers.some((tier) => tier.suggestion)}>Usar sugeridos</Button>}>
        <p className="mb-2 text-xs text-muted">El sugerido es la mediana de lo que sus fans han pagado de verdad en PPV, al dólar. Sin compras: «Sin datos». Precio vacío = sin PPV. Un PPV va de 3 a 200 $.</p>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted"><th>Segmento</th><th>Fans</th><th>Sugerido</th><th>Precio ($)</th></tr>
          </thead>
          <tbody>
            {(preview?.tiers ?? []).map((tier) => (
              <tr key={tier.tier} className="border-t border-line">
                <td className="py-1">{tier.label}</td>
                <td>{tier.count}</td>
                <td>
                  {tier.suggestion ? (
                    <span>{dollars(tier.suggestion.cents)} <span className="text-xs text-muted">({tier.suggestion.sample} compras · {dollars(tier.suggestion.minCents)}–{dollars(tier.suggestion.maxCents)})</span></span>
                  ) : "Sin datos"}
                </td>
                <td>
                  <Field value={prices[tier.tier] ?? ""} onChange={(event) => setPrices({ ...prices, [tier.tier]: event.target.value })} inputMode="decimal" className="w-24" aria-label={`Precio ${tierLabel(tier.tier)}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {(preview?.tiers.length ?? 0) === 0 ? <p className="text-sm text-muted">Elige una audiencia para ver los segmentos.</p> : null}
      </Panel>

      <Panel title="5 · Vista previa y guardado">
        <ul className="space-y-1 text-sm">
          {(preview?.samples ?? []).map((sample) => (
            <li key={sample.label} className="rounded-md border border-line px-3 py-2">
              <span className="text-xs text-muted">{sample.label}</span>
              <p>{sample.text}</p>
              {sample.missing.length ? <p className="text-xs text-danger">Sin datos: {sample.missing.join(", ")}</p> : null}
            </li>
          ))}
          {(preview?.samples.length ?? 0) === 0 ? <li className="text-muted">Sin destinatarios todavía.</li> : null}
        </ul>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field value={name} onChange={(event) => setName(event.target.value)} placeholder="Nombre del masivo" className="w-64" aria-label="Nombre del masivo" />
          {mode === "general" ? (
            <label className="text-xs text-muted">
              Programar
              <input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} className="mt-1 block h-9 rounded-md border border-line px-2 text-sm" />
            </label>
          ) : <Badge tone="muted">Online: solo borrador</Badge>}
          <Button disabled={busy || noAudience || !name.trim()} onClick={() => void save(false)}>Guardar borrador</Button>
          {mode === "general" ? <Button variant="soft" disabled={busy || noAudience || !name.trim() || !when} onClick={() => void save(true)}>Programar</Button> : null}
          <Button variant="ghost" disabled title="Envío real desactivado">{sendEnabled ? "Enviar (bloqueado en esta versión)" : "Envío real desactivado"}</Button>
        </div>
        <p className="mt-2 text-xs text-muted">Guardar o programar no envía nada a OnlyFans.</p>
      </Panel>

      <Panel title="Borradores y programados">
        <ul className="space-y-2 text-sm">
          {drafts.filter((draft) => draft.creatorId === creatorId).map((draft) => (
            <li key={draft.id} className="rounded-md border border-line px-3 py-2">
              <p className="font-medium">
                {draft.name} · {draft.recipientCount} destinatarios · {draft.status === "scheduled" ? "programado" : "borrador"}
                {draft.audienceMode === "online" ? " · online" : ""}
              </p>
              <p className="text-xs text-muted">
                {draft.groups?.length ? `Listas: ${draft.groups.map((id) => listName.get(id) ?? (id.startsWith("list:") ? "lista de otra pantalla" : id)).join(", ")}` : "Segmento antiguo"}
                {draft.prices && Object.keys(draft.prices).length ? ` · PPV: ${Object.entries(draft.prices).map(([tier, cents]) => `${tier} ${cents == null ? "sin PPV" : dollars(cents)}`).join(", ")}` : ""}
              </p>
              <p className="text-muted">{draft.body}</p>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
