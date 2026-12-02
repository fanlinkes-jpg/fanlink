import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge, Button, Field, Select } from "@/components/ui";
import { useSmartCreator } from "@/features/smart-lists-panel";
import { PieceEditor, Section, Toggle, TZ, useVaultOptions } from "@/features/mass-editor";
import { deleteAutoMessage, listAutoMessages, saveAutoMessage, type AutoRow } from "@/lib/mass-wizard-api";
import { AUTO_FREQUENCY_LABELS, AUTO_TEMPLATES, newAuto, templateOf, validateAuto, type AutoMessage, type AutoTrigger } from "@/lib/mass/auto";
import { emptyPiece, MAX_MESSAGES } from "@/lib/mass/wizard";

const ICONS: Record<AutoTrigger, string> = {
  online: "🟢",
  bienvenida: "👋",
  compra_ppv: "🛍️",
  caduca_pronto: "⏳",
  caducado: "💔",
  resuscripcion: "🔁",
  cumpleanos: "🎂",
};

function localInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function intValue(raw: string): number {
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

/** Pestaña de automáticos: las 7 plantillas y el editor. Se guardan; no hay motor que los dispare todavía. */
export function AutoMessagesTab() {
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const [rows, setRows] = useState<AutoRow[]>([]);
  const [editing, setEditing] = useState<AutoMessage | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    void listAutoMessages()
      .then((view) => {
        setRows(view.rows);
        setError(null);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "No se han podido leer los automáticos"));
  }, []);
  useEffect(reload, [reload]);

  if (editing) {
    return (
      <AutoEditor
        initial={editing}
        creatorName={creators.find((creator) => creator.id === editing.creatorId)?.name ?? editing.creatorId}
        onClose={(saved) => {
          setEditing(null);
          if (saved) reload();
        }}
      />
    );
  }

  const mine = rows.filter((row) => row.creatorId === creatorId);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Mensajes que saldrían solos cuando pasa algo con el fan. En esta fase solo se guardan: no hay motor que los dispare.</p>
        </div>
        <label className="text-xs text-muted">
          Creadora
          <Select value={creatorId} onChange={(event) => setCreatorId(event.target.value)} className="mt-1 block" aria-label="Creadora">
            {creators.map((creator) => <option key={creator.id} value={creator.id}>{creator.name}</option>)}
          </Select>
        </label>
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {AUTO_TEMPLATES.map((template) => {
          const saved = mine.filter((row) => row.trigger === template.trigger);
          return (
            <div key={template.trigger} className="flex flex-col justify-between rounded-[14px] border border-line bg-white p-4 shadow-[0_12px_32px_-26px_rgba(15,23,42,0.45)]">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-display text-[15px] font-semibold"><span className="mr-1.5">{ICONS[template.trigger]}</span>{template.label}</p>
                  {saved.length ? <Badge tone="primary">{saved.length} guardado{saved.length === 1 ? "" : "s"}</Badge> : null}
                </div>
                <p className="mt-1 text-xs text-muted">{template.detail}</p>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="soft" disabled={!creatorId} onClick={() => setEditing(newAuto(creatorId, template.trigger))}>Crear</Button>
                {saved.map((row) => (
                  <Button key={row.id} variant="ghost" onClick={() => setEditing(row)}>{row.name}</Button>
                ))}
              </div>
            </div>
          );
        })}
        <div className="flex flex-col justify-between rounded-[14px] border border-dashed border-line bg-white/60 p-4">
          <div>
            <p className="font-display text-[15px] font-semibold">Empezar desde cero</p>
            <p className="mt-1 text-xs text-muted">Elige el disparador y escribe los mensajes tú.</p>
          </div>
          <Button className="mt-3" variant="soft" disabled={!creatorId} onClick={() => setEditing({ ...newAuto(creatorId, "online"), name: "", messages: [emptyPiece()] })}>Crear</Button>
        </div>
      </div>
      <p className="text-xs text-muted">Los disparadores vienen de Infloww y están sin probar contra OnlyFans. Ningún automático está activo.</p>
    </div>
  );
}

function AutoEditor({ initial, creatorName, onClose }: { initial: AutoMessage; creatorName: string; onClose: (saved: boolean) => void }) {
  const [auto, setAuto] = useState<AutoMessage>(initial);
  const [busy, setBusy] = useState(false);
  const { items: vault, state: vaultState } = useVaultOptions(auto.creatorId);
  const errors = validateAuto(auto);
  const template = templateOf(auto.trigger);

  async function save() {
    setBusy(true);
    try {
      const saved = await saveAutoMessage({ data: auto });
      setAuto({ ...auto, id: saved.id });
      toast.success("Automático guardado. No se dispara: no hay motor todavía.");
      onClose(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido guardar");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!auto.id) return;
    setBusy(true);
    try {
      await deleteAutoMessage({ data: { id: auto.id } });
      toast.success("Automático borrado.");
      onClose(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido borrar");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold">{auto.id ? "Editar automático" : "Nuevo automático"}</h2>
          <p className="text-xs text-muted">{creatorName} · se guarda sin activarse.</p>
        </div>
        <Button variant="ghost" onClick={() => onClose(false)}>Cerrar</Button>
      </div>
      <Section title="Disparador" hint={template.source}>
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <Field value={auto.name} onChange={(event) => setAuto({ ...auto, name: event.target.value })} placeholder="Nombre" aria-label="Nombre del automático" className="w-64" />
          <label className="text-xs text-muted">
            Cuándo
            <Select value={auto.trigger} onChange={(event) => setAuto({ ...auto, trigger: event.target.value as AutoTrigger, daysBefore: event.target.value === "caduca_pronto" ? auto.daysBefore ?? 3 : null })} className="mt-1 block" aria-label="Disparador">
              {AUTO_TEMPLATES.map((item) => <option key={item.trigger} value={item.trigger}>{item.label} — {item.detail}</option>)}
            </Select>
          </label>
          {auto.trigger === "caduca_pronto" ? (
            <label className="text-xs text-muted">
              Días antes
              <Field value={auto.daysBefore != null && Number.isFinite(auto.daysBefore) ? String(auto.daysBefore) : ""} onChange={(event) => setAuto({ ...auto, daysBefore: intValue(event.target.value) })} inputMode="numeric" className="mt-1 block w-20" aria-label="Días antes de caducar" />
            </label>
          ) : null}
          <div className="flex gap-1 rounded-full bg-raised p-1">
            {(["una", "siempre"] as const).map((frequency) => (
              <button key={frequency} type="button" onClick={() => setAuto({ ...auto, frequency })} className={`rounded-full px-3 py-1 text-xs font-medium ${auto.frequency === frequency ? "bg-white text-fg shadow" : "text-muted"}`}>
                {AUTO_FREQUENCY_LABELS[frequency]}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted">
          <label>
            Inicio (tu navegador)
            <input type="datetime-local" value={localInput(auto.startsAt)} onChange={(event) => setAuto({ ...auto, startsAt: event.target.value ? new Date(event.target.value).toISOString() : null })} className="mt-1 block h-9 rounded-md border border-line px-2" aria-label="Inicio" />
          </label>
          <label>
            Fin (vacío = sin fin)
            <input type="datetime-local" value={localInput(auto.endsAt)} onChange={(event) => setAuto({ ...auto, endsAt: event.target.value ? new Date(event.target.value).toISOString() : null })} className="mt-1 block h-9 rounded-md border border-line px-2" aria-label="Fin" />
          </label>
          <span className="self-end">Zona: {TZ}</span>
        </div>
      </Section>
      <Section
        title="Colección de mensajes"
        hint={`Hasta ${MAX_MESSAGES} mensajes. Del segundo en adelante sale tras la espera indicada.`}
        right={auto.messages.length < MAX_MESSAGES ? <Button variant="soft" onClick={() => setAuto({ ...auto, messages: [...auto.messages, { ...emptyPiece(), delayMinutes: 60 }] })}>+ Añadir mensaje</Button> : null}
      >
        <div className="space-y-3">
          {auto.messages.map((piece, index) => (
            <PieceEditor
              key={index}
              title={auto.messages.length > 1 ? `Mensaje ${index + 1}` : "Mensaje"}
              creatorId={auto.creatorId}
              vault={vault}
              vaultState={vaultState}
              piece={piece}
              clusters={null}
              enhance={{
                flow: "automatico",
                trigger: templateOf(auto.trigger).label,
                daysBefore: auto.trigger === "caduca_pronto" && auto.daysBefore != null && Number.isFinite(auto.daysBefore) ? auto.daysBefore : null,
                pieceIndex: index,
                pieceCount: auto.messages.length,
                include: [],
                exclude: [],
                spendUsd: null,
                tipsUsd: null,
                online: null,
                onlyActive: false,
              }}
              showDelay={index > 0}
              onChange={(next) => setAuto({ ...auto, messages: auto.messages.map((item, i) => (i === index ? next : item)) })}
              onRemove={index > 0 ? () => setAuto({ ...auto, messages: auto.messages.filter((_, i) => i !== index) }) : undefined}
            />
          ))}
        </div>
      </Section>
      <Section title="Desenvío y secuencia">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-2">
            <Toggle checked={auto.unsend.enabled} onChange={(enabled) => setAuto({ ...auto, unsend: { ...auto.unsend, enabled } })} label="Desenvío automático" detail="Retira los mensajes gratis y los PPV sin comprar pasado este tiempo. Sin probar contra OnlyFans." />
            {auto.unsend.enabled ? (
              <div className="flex gap-2">
                <label className="text-xs text-muted">Horas<Field value={Number.isFinite(auto.unsend.hours) ? String(auto.unsend.hours) : ""} onChange={(event) => setAuto({ ...auto, unsend: { ...auto.unsend, hours: intValue(event.target.value) } })} inputMode="numeric" className="mt-1 block w-20" aria-label="Horas del desenvío" /></label>
                <label className="text-xs text-muted">Minutos<Field value={Number.isFinite(auto.unsend.minutes) ? String(auto.unsend.minutes) : ""} onChange={(event) => setAuto({ ...auto, unsend: { ...auto.unsend, minutes: intValue(event.target.value) } })} inputMode="numeric" className="mt-1 block w-20" aria-label="Minutos del desenvío" /></label>
              </div>
            ) : null}
          </div>
          <Toggle checked={auto.stopOnReply} onChange={(stopOnReply) => setAuto({ ...auto, stopOnReply })} label="Parar la secuencia si el fan responde" detail="No se le mandan los mensajes que quedan." />
        </div>
      </Section>
      {errors.length ? <ul className="space-y-0.5 rounded-[10px] bg-red-50 px-3 py-2 text-xs text-danger">{errors.map((item) => <li key={item}>{item}</li>)}</ul> : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || errors.length > 0} onClick={() => void save()}>Guardar</Button>
        {auto.id ? <Button variant="danger" disabled={busy} onClick={() => void remove()}>Borrar</Button> : null}
        <Button variant="ghost" disabled title="No hay motor de automáticos">Activar (sin motor todavía)</Button>
      </div>
    </div>
  );
}
