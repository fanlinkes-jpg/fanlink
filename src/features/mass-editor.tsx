import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Field } from "@/components/ui";
import { SfwMedia } from "@/components/sfw-media";
import { EnhancePanel, type EnhanceBase } from "@/features/enhance-panel";
import { useSmartCreator } from "@/features/smart-lists-panel";
import { useCrm } from "@/lib/crm";
import { lockedMassCreator, massCreatorRailHint, resolveMassCreator } from "@/lib/mass/creator";
import { vaultMediaSrc } from "@/lib/chat-media";
import { listOnlineFans, queryVaultMirror } from "@/lib/of-sessions";
import { loadFanLists, type FanListCard } from "@/lib/smart-lists-api";
import { previewWizard, saveWizard, type WizardPreview } from "@/lib/mass-wizard-api";
import { takeMassPreset } from "@/lib/mass-preset";
import { NAME_FALLBACK } from "@/lib/fan-name";
import { TIER_ORDER } from "@/lib/mass-plan";
import { dollars } from "@/lib/ppv-suggest";
import type { PriceTier } from "@/lib/smart-lists";
import {
  emptyPiece,
  emptyWizard,
  lostOnGeneral,
  MASS_KIND_LABELS,
  MAX_MESSAGES,
  PRIORITY_LIMITS_NOTE,
  summarizeWizard,
  toGeneral,
  validateStep,
  WIZARD_STEPS,
  type AudienceSummary,
  type MassCluster,
  type MassKind,
  type MassListId,
  type MassPiece,
  type MassRange,
  type MassWizard,
  type WizardStep,
} from "@/lib/mass/wizard";

export const TZ = "Europe/Madrid";

/** Misma consulta base que Vault Pro: toda la bóveda de la creadora, sin filtros. */
const VAULT_QUERY = {
  text: "", kinds: [], minSeconds: null, maxSeconds: null, uploadedFrom: null, uploadedTo: null, list: null, folderId: null, scope: "todas",
  couples: [], offer: "todas", minPriceCents: null, maxPriceCents: null, sent: "cualquiera", bought: "cualquiera", bestSeller: false,
  minBuyRate: null, sort: "fecha", themes: [],
};

/** Nombres cortos de las listas de OnlyFans, como las enseña OnlyFans. */
const OF_LIST_NAMES: Record<string, string> = { fans: "Fans", following: "Following", rebill_on: "Renew On", rebill_off: "Renew Off", tagged: "Tagged" };

export type VaultOption = { id: string; title: string; kind: string; blocked: boolean };

/** Bóveda de la creadora para el selector de medios. Lee el espejo de la bóveda (el mismo que Vault Pro). */
export function useVaultOptions(creatorId: string): { items: VaultOption[]; state: "cargando" | "listo" | "error" } {
  const [items, setItems] = useState<VaultOption[]>([]);
  const [state, setState] = useState<"cargando" | "listo" | "error">("cargando");
  useEffect(() => {
    if (!creatorId) return;
    let alive = true;
    setState("cargando");
    queryVaultMirror({ data: { creatorId, fanKey: null, remember: false, listText: "", query: VAULT_QUERY } })
      .then((payload) => {
        if (!alive) return;
        const rows = (payload as { items?: Array<{ id: string; title: string; kind: string; blocked: boolean }> }).items ?? [];
        setItems(rows.map((item) => ({ id: item.id, title: item.title || "Sin título", kind: item.kind, blocked: item.blocked })));
        setState("listo");
      })
      .catch(() => {
        if (!alive) return;
        setItems([]);
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [creatorId]);
  return { items, state };
}

/** Ventana encima de la pantalla. Se cierra con Esc, la X o un clic fuera. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-[16px] border border-line bg-white p-5 shadow-[0_30px_60px_-20px_rgba(15,23,42,0.45)]">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h3 className="font-display text-base font-semibold">{title}</h3>
          <button type="button" aria-label="Cerrar" onClick={onClose} className="rounded-md px-2 text-lg leading-none text-muted hover:bg-raised">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Section({ title, hint, children, right }: { title: string; hint?: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-[14px] border border-line bg-white p-4 shadow-[0_12px_32px_-26px_rgba(15,23,42,0.45)]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display text-[15px] font-semibold">{title}</h3>
          {hint ? <p className="mt-0.5 text-xs text-muted">{hint}</p> : null}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Toggle({ checked, onChange, label, detail }: { checked: boolean; onChange: (value: boolean) => void; label: string; detail?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${checked ? "bg-primary" : "bg-slate-300"}`}
      >
        <span className={`h-4 w-4 rounded-full bg-white shadow transition ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
      </button>
      <span>
        <span className="font-medium">{label}</span>
        {detail ? <span className="block text-xs text-muted">{detail}</span> : null}
      </span>
    </label>
  );
}

function intValue(raw: string): number {
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

/** Selector de medios: buscar, marcar los que van y cuáles van como PPV. Los NO VENDER salen bloqueados. */
export function MediaPicker({ creatorId, vault, state, piece, onChange }: { creatorId: string; vault: VaultOption[]; state: "cargando" | "listo" | "error"; piece: MassPiece; onChange: (piece: MassPiece) => void }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const text = q.trim().toLowerCase();
    const list = text ? vault.filter((item) => item.title.toLowerCase().includes(text)) : vault;
    return list.slice(0, 60);
  }, [vault, q]);
  const toggle = (id: string) => {
    const on = piece.vaultIds.includes(id);
    onChange({ ...piece, vaultIds: on ? piece.vaultIds.filter((item) => item !== id) : [...piece.vaultIds, id], ppvVaultIds: on ? piece.ppvVaultIds.filter((item) => item !== id) : piece.ppvVaultIds });
  };
  const togglePpv = (id: string) => {
    const on = piece.ppvVaultIds.includes(id);
    onChange({ ...piece, ppvVaultIds: on ? piece.ppvVaultIds.filter((item) => item !== id) : [...piece.ppvVaultIds, id] });
  };
  const selected = piece.vaultIds.map((id) => vault.find((item) => item.id === id) ?? { id, title: id, kind: "", blocked: false });
  return (
    <div className="space-y-2">
      {selected.length ? (
        <ul className="flex flex-wrap gap-2" aria-label="Medios elegidos">
          {selected.map((item) => (
            <li key={item.id} className="flex items-center gap-2 rounded-[10px] border border-line bg-raised px-2 py-1 text-xs">
              <span className="max-w-[160px] truncate">{item.title}</span>
              <button type="button" onClick={() => togglePpv(item.id)} className={`rounded-md px-1.5 py-0.5 font-semibold ${piece.ppvVaultIds.includes(item.id) ? "bg-primary text-white" : "bg-white text-muted"}`} aria-pressed={piece.ppvVaultIds.includes(item.id)}>
                {piece.ppvVaultIds.includes(item.id) ? "PPV" : "Gratis"}
              </button>
              <button type="button" aria-label={`Quitar ${item.title}`} onClick={() => toggle(item.id)} className="text-muted">×</button>
            </li>
          ))}
        </ul>
      ) : null}
      <Field value={q} onChange={(event) => setQ(event.target.value)} placeholder="Buscar en la bóveda" aria-label="Buscar en la bóveda" className="w-full" />
      {state === "cargando" ? <p className="text-xs text-muted">Cargando la bóveda…</p> : null}
      {state === "error" ? <p className="text-xs text-danger">No se ha podido leer la bóveda de esta creadora.</p> : null}
      {state === "listo" && vault.length === 0 ? <p className="text-xs text-muted">La bóveda de esta creadora está vacía.</p> : null}
      <div className="grid max-h-64 grid-cols-3 gap-2 overflow-auto sm:grid-cols-5 lg:grid-cols-6" aria-label="Bóveda">
        {shown.map((item) => {
          const on = piece.vaultIds.includes(item.id);
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.blocked}
              onClick={() => toggle(item.id)}
              title={item.blocked ? `${item.title} (NO VENDER)` : item.title}
              className={`group relative aspect-square overflow-hidden rounded-[10px] border text-left ${on ? "border-primary ring-2 ring-primary/40" : "border-line"} ${item.blocked ? "cursor-not-allowed opacity-40" : ""}`}
            >
              <SfwMedia className="block h-full w-full">
                <img alt={item.title} loading="lazy" src={vaultMediaSrc(creatorId, item.id, "preview")} className="h-full w-full bg-raised object-cover" />
              </SfwMedia>
              <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-3 text-[10px] text-white">{item.blocked ? "NO VENDER" : item.title}</span>
              {on ? <span className="absolute right-1 top-1 rounded-full bg-primary px-1.5 text-[10px] font-semibold text-white">✓</span> : null}
            </button>
          );
        })}
      </div>
      {vault.length > shown.length ? <p className="text-xs text-muted">Se enseñan {shown.length} de {vault.length}. Busca por título para ver más.</p> : null}
    </div>
  );
}

/** Precio por tipo de fan (mejora 3). Sin clusters (automáticos): un solo precio para todos. */
export function PricePicker({ piece, clusters, suggestions, onChange }: { piece: MassPiece; clusters: MassCluster[] | null; suggestions?: Partial<Record<PriceTier, { cents: number; sample: number } | null>>; onChange: (piece: MassPiece) => void }) {
  const setTier = (tier: PriceTier, cents: number | null) => onChange({ ...piece, prices: { ...piece.prices, [tier]: cents } });
  if (!clusters) {
    const values = Object.values(piece.prices).filter((value): value is number => value != null);
    const value = values[0] ?? null;
    return (
      <label className="flex items-center gap-2 text-sm">
        Precio PPV ($)
        <Field
          value={value == null ? "" : String(value / 100)}
          onChange={(event) => {
            const raw = event.target.value.trim();
            const cents = raw === "" ? null : Math.round(Number(raw) * 100);
            onChange({ ...piece, prices: Object.fromEntries(TIER_ORDER.map((tier) => [tier, cents])) as MassPiece["prices"] });
          }}
          placeholder="Gratis"
          inputMode="decimal"
          className="w-24"
          aria-label="Precio PPV"
        />
      </label>
    );
  }
  if (!clusters.length) return <p className="text-xs text-muted">Calcula la audiencia para poner precio por tipo de fan.</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-xs text-muted">
          <th className="py-1">Tipo de fan</th>
          <th>Fans</th>
          <th>Sugerido</th>
          <th>Precio ($)</th>
        </tr>
      </thead>
      <tbody>
        {clusters.map((cluster) => {
          const cents = piece.prices[cluster.tier];
          const suggestion = suggestions?.[cluster.tier] ?? null;
          return (
            <tr key={cluster.tier} className="border-t border-line">
              <td className="py-1.5">{cluster.label}</td>
              <td>{cluster.count}</td>
              <td className="text-xs text-muted">{suggestion ? `${dollars(suggestion.cents)} (${suggestion.sample} compras)` : "Sin datos"}</td>
              <td>
                <Field
                  value={cents == null ? "" : String(cents / 100)}
                  onChange={(event) => setTier(cluster.tier, event.target.value.trim() === "" ? null : Math.round(Number(event.target.value) * 100))}
                  placeholder="Gratis"
                  inputMode="decimal"
                  className="w-20"
                  aria-label={`Precio ${cluster.label}`}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const EMOJIS = ["😘", "🔥", "💕", "😍", "🥵", "😈", "💦", "🍑", "👀", "🎁"];

/** Un mensaje: texto con {name} y emojis, medios y precio. Lo usan el masivo y los automáticos. */
export function PieceEditor({
  title, creatorId, vault, vaultState, piece, clusters, suggestions, showDelay, onChange, onRemove, enhance,
}: {
  title: string;
  creatorId: string;
  vault: VaultOption[];
  vaultState: "cargando" | "listo" | "error";
  piece: MassPiece;
  clusters: MassCluster[] | null;
  suggestions?: Partial<Record<PriceTier, { cents: number; sample: number } | null>>;
  showDelay: boolean;
  onChange: (piece: MassPiece) => void;
  onRemove?: () => void;
  /** Contexto del segmento para «Mejorar con IA». Sin él, el editor no ofrece la IA. */
  enhance?: EnhanceBase;
}) {
  return (
    <div className="space-y-3 rounded-[12px] border border-line bg-bg/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-display text-sm font-semibold">{title}</p>
        <div className="flex items-center gap-2">
          {showDelay ? (
            <label className="flex items-center gap-1 text-xs text-muted">
              Espera (min)
              <Field value={Number.isFinite(piece.delayMinutes) ? String(piece.delayMinutes) : ""} onChange={(event) => onChange({ ...piece, delayMinutes: intValue(event.target.value) })} inputMode="numeric" className="w-20" aria-label={`Espera ${title}`} />
            </label>
          ) : null}
          {onRemove ? <Button variant="ghost" onClick={onRemove}>Quitar</Button> : null}
        </div>
      </div>
      {enhance ? <EnhancePanel creatorId={creatorId} piece={piece} base={enhance} onApply={(body) => onChange({ ...piece, body })} /> : null}
      <textarea value={piece.body} onChange={(event) => onChange({ ...piece, body: event.target.value })} rows={4} aria-label={`Texto ${title}`} placeholder="Escribe el mensaje…" className="w-full rounded-[10px] border border-line bg-white px-3 py-2 text-sm focus:border-primary focus:outline-none" />
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" onClick={() => onChange({ ...piece, body: `${piece.body}{name}` })} className="rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-primary">+ {"{name}"}</button>
        {EMOJIS.map((emoji) => (
          <button key={emoji} type="button" aria-label={`Emoji ${emoji}`} onClick={() => onChange({ ...piece, body: `${piece.body}${emoji}` })} className="rounded-md px-1.5 py-1 text-base hover:bg-raised">{emoji}</button>
        ))}
      </div>
      <p className="text-xs text-muted">Escribe {"{name}"} y se pondrá el apodo del fan, o su nombre, o «{NAME_FALLBACK}» si no hay.</p>
      <div>
        <p className="mb-1 text-xs font-semibold text-muted">Medios de la bóveda</p>
        <MediaPicker creatorId={creatorId} vault={vault} state={vaultState} piece={piece} onChange={onChange} />
      </div>
      <div>
        <p className="mb-1 text-xs font-semibold text-muted">Precio (vacío = gratis; PPV de 3 a 200 $ en dólares enteros)</p>
        <PricePicker piece={piece} clusters={clusters} suggestions={suggestions} onChange={onChange} />
      </div>
    </div>
  );
}

function centsRange(range: MassRange): { min: string; max: string } {
  return { min: range.min == null ? "" : String(range.min / 100), max: range.max == null ? "" : String(range.max / 100) };
}

function RangeInput({ label, value, onChange, scale }: { label: string; value: MassRange; onChange: (range: MassRange) => void; scale: number }) {
  const shown = scale === 100 ? centsRange(value) : { min: value.min == null ? "" : String(value.min), max: value.max == null ? "" : String(value.max) };
  const parse = (raw: string) => (raw.trim() === "" ? null : Math.round(Number(raw) * scale));
  return (
    <label className="text-xs text-muted">
      {label}
      <span className="mt-1 flex gap-1">
        <Field value={shown.min} onChange={(event) => onChange({ ...value, min: parse(event.target.value) })} placeholder="mín" inputMode="decimal" className="w-24" aria-label={`${label} mínimo`} />
        <Field value={shown.max} onChange={(event) => onChange({ ...value, max: parse(event.target.value) })} placeholder="máx" inputMode="decimal" className="w-24" aria-label={`${label} máximo`} />
      </span>
    </label>
  );
}

type ListOption = { id: MassListId; name: string; count: string; group: "OnlyFans" | "Tus listas" };

function KindCard({ kind, active, onClick }: { kind: MassKind; active: boolean; onClick: () => void }) {
  const detail = kind === "general"
    ? "El masivo de OnlyFans: listas, un mensaje, precio y medios."
    : "Llega a la bandeja prioritaria. Filtro online, exclusiones, varios mensajes y desenvío automático.";
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={`flex-1 rounded-[14px] border p-3 text-left transition ${active ? "border-primary bg-primary/5 ring-2 ring-primary/30" : "border-line bg-white hover:border-primary/40"}`}>
      <span className="flex items-center gap-2 font-display text-sm font-semibold">
        <span className={`h-2.5 w-2.5 rounded-full ${active ? "bg-primary" : "bg-slate-300"}`} />
        {MASS_KIND_LABELS[kind]}
      </span>
      <span className="mt-1 block text-xs text-muted">{detail}</span>
    </button>
  );
}

/** Editor del masivo: tipo (general / prioritario), Enviar a, Mensaje, Opciones y Revisar. Guardar no envía nada. */
export function MassEditor({ onClose, initial }: { onClose: (savedId: string | null) => void; initial?: { creatorId: string; wizard: MassWizard } }) {
  const { creators } = useSmartCreator();
  // Al abrir se fija la creadora (columna izquierda, o la del duplicado/atajo). Cambiar la columna no cambia el destino.
  const sharedCreatorId = useCrm((state) => state.creatorId);
  const [forcedCreatorId, setForcedCreatorId] = useState<string | null>(initial?.creatorId ?? null);
  const creatorId = resolveMassCreator({ sharedId: sharedCreatorId, creators, forcedId: forcedCreatorId });
  const [step, setStep] = useState<WizardStep>(1);
  const [wizard, setWizard] = useState<MassWizard>(() => initial?.wizard ?? emptyWizard());
  const [confirmGeneral, setConfirmGeneral] = useState(false);
  const [lists, setLists] = useState<FanListCard[]>([]);
  const [ofLists, setOfLists] = useState<Array<{ key: string; fans: number; complete: boolean }>>([]);
  const [listQuery, setListQuery] = useState("");
  const [online, setOnline] = useState<string[] | null>(null);
  const [preview, setPreview] = useState<WizardPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { items: vault, state: vaultState } = useVaultOptions(creatorId);

  useEffect(() => {
    if (forcedCreatorId) return;
    if (initial) {
      setForcedCreatorId(initial.creatorId);
      return;
    }
    const preset = takeMassPreset();
    if (preset) {
      setForcedCreatorId(preset.creatorId);
      setWizard((current) => ({ ...current, audience: { ...current.audience, include: preset.groups } }));
      return;
    }
    const locked = lockedMassCreator({ sharedId: sharedCreatorId, creators });
    if (locked) setForcedCreatorId(locked);
  }, [forcedCreatorId, initial, sharedCreatorId, creators]);

  useEffect(() => {
    setOnline(null);
    setPreview(null);
    if (!creatorId) return;
    let alive = true;
    loadFanLists({ data: { creatorId } })
      .then((view) => {
        if (!alive) return;
        setLists(view.lists);
        setOfLists(view.gaps.ofLists.map((item) => ({ key: item.key, fans: item.fans, complete: item.complete })));
      })
      .catch(() => {
        if (!alive) return;
        setLists([]);
        setOfLists([]);
      });
    return () => {
      alive = false;
    };
  }, [creatorId]);

  const request = useMemo(() => ({ creatorId, wizard, online }), [creatorId, wizard, online]);
  useEffect(() => {
    if (!creatorId) return;
    let alive = true;
    const timer = setTimeout(() => {
      previewWizard({ data: request })
        .then((value) => {
          if (!alive) return;
          setPreview(value);
          setPreviewError(null);
        })
        .catch((err: unknown) => alive && setPreviewError(err instanceof Error ? err.message : "No se ha podido calcular la audiencia"));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [request, creatorId]);

  const options: ListOption[] = useMemo(() => {
    const of = ofLists.map((item): ListOption => ({ id: `of:${item.key}`, name: OF_LIST_NAMES[item.key] ?? item.key, count: item.complete ? String(item.fans) : "Sin datos", group: "OnlyFans" }));
    const crm = lists.map((list): ListOption => ({ id: `list:${list.id}`, name: list.name, count: list.count == null ? "Sin datos" : String(list.count), group: "Tus listas" }));
    const q = listQuery.trim().toLowerCase();
    return [...of, ...crm].filter((item) => !q || item.name.toLowerCase().includes(q));
  }, [lists, ofLists, listQuery]);

  const audience: AudienceSummary | null = preview ? { count: preview.recipients, clusters: preview.clusters, drops: preview.drops, missing: preview.missing } : null;
  const errors = validateStep(step, wizard, { now: new Date(), audience });
  const listName = (id: MassListId) => options.find((item) => item.id === id)?.name ?? lists.find((list) => `list:${list.id}` === id)?.name ?? (id.startsWith("of:") ? OF_LIST_NAMES[id.slice(3)] ?? id.slice(3) : id);
  const creatorName = (id: string) => creators.find((creator) => creator.id === id)?.name ?? id;
  const summary = summarizeWizard(wizard, { audience, listLabel: listName, creatorLabel: creatorName, timeZone: TZ });
  const setA = (patch: Partial<MassWizard["audience"]>) => setWizard((current) => ({ ...current, audience: { ...current.audience, ...patch } }));
  const setPiece = (index: number, piece: MassPiece) => setWizard((current) => ({ ...current, messages: current.messages.map((item, i) => (i === index ? piece : item)) }));
  const priority = wizard.kind === "prioritario";
  const suggestions = Object.fromEntries((preview?.clusters ?? []).map((cluster) => [cluster.tier, cluster.suggestion ? { cents: cluster.suggestion.cents, sample: cluster.suggestion.sample } : null]));

  /** Lo que la IA puede saber del segmento: nombres de listas y rangos. Nada de un fan concreto. */
  function enhanceBase(index: number): EnhanceBase {
    const usd = (range: MassRange) => (range.min == null && range.max == null ? null : { min: range.min == null ? null : range.min / 100, max: range.max == null ? null : range.max / 100 });
    const a = wizard.audience;
    return {
      flow: wizard.kind,
      trigger: null,
      daysBefore: null,
      pieceIndex: index,
      pieceCount: wizard.messages.length,
      // Las listas propias (list:<id>) pueden llevar el nombre de un fan: no viajan, solo se cuentan.
      include: a.all ? ["Todos los fans"] : a.include.filter((id) => !id.startsWith("list:")).map(listName),
      exclude: a.exclude.filter((id) => !id.startsWith("list:")).map(listName),
      customIncluded: a.all ? 0 : a.include.filter((id) => id.startsWith("list:")).length,
      customExcluded: a.exclude.filter((id) => id.startsWith("list:")).length,
      spendUsd: usd(a.spendCents),
      tipsUsd: usd(a.tipsCents),
      online: priority ? a.online : null,
      onlyActive: priority && a.onlyActive,
    };
  }

  function chooseKind(kind: MassKind) {
    if (kind === wizard.kind) return;
    if (kind === "general") {
      if (lostOnGeneral(wizard).length) setConfirmGeneral(true);
      else setWizard(toGeneral(wizard));
      return;
    }
    setWizard({ ...wizard, kind: "prioritario" });
  }

  function toggleList(key: "include" | "exclude", id: MassListId) {
    const other = key === "include" ? "exclude" : "include";
    const current = wizard.audience[key];
    setA({
      [key]: current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
      [other]: wizard.audience[other].filter((item) => item !== id),
      ...(key === "include" ? { all: false } : {}),
    } as Partial<MassWizard["audience"]>);
  }

  async function readOnline() {
    setBusy(true);
    try {
      const result = await listOnlineFans({ data: { creatorId } });
      setOnline(result.fans.map((fan) => fan.fanKey));
      toast.message(result.fans.length ? `${result.fans.length} fans en línea` : result.reason ?? "Nadie en línea");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido leer quién está en línea");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      const saved = await saveWizard({ data: request });
      toast.success(`Guardado · ${saved.recipients} destinatarios pendientes. No se ha enviado nada.`);
      onClose(saved.id);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "No se ha podido guardar");
    } finally {
      setBusy(false);
    }
  }

  function trySave() {
    const all = validateStep(4, wizard, { now: new Date(), audience });
    if (all.length) {
      for (const next of [1, 2, 3, 4] as const) {
        if (validateStep(next, wizard, { now: new Date(), audience }).length) {
          setStep(next);
          break;
        }
      }
      toast.error("Falta algo para guardar. Mira lo marcado en rojo.");
      return;
    }
    void save();
  }

  const lost = lostOnGeneral(wizard);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold">Nuevo masivo</h2>
          <p className="text-xs text-muted">Puedes guardar en cualquier momento. En Revisar verás un resumen antes de dejarlo listo.</p>
        </div>
        <Button variant="ghost" onClick={() => onClose(null)}>Cerrar</Button>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <KindCard kind="general" active={wizard.kind === "general"} onClick={() => chooseKind("general")} />
        <KindCard kind="prioritario" active={priority} onClick={() => chooseKind("prioritario")} />
      </div>
      {priority ? <p className="rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{PRIORITY_LIMITS_NOTE}</p> : null}

      <ol className="flex flex-wrap gap-2 text-sm">
        {WIZARD_STEPS.map((item) => (
          <li key={item.step}>
            <button type="button" onClick={() => setStep(item.step)} className={`rounded-full px-3 py-1.5 font-medium ${step === item.step ? "bg-primary text-white shadow-[0_6px_16px_-8px_rgba(59,108,255,0.9)]" : item.step < step ? "bg-primary/10 text-primary" : "bg-raised text-muted hover:text-fg"}`}>
              {item.step} · {item.label}
            </button>
          </li>
        ))}
      </ol>

      {step === 1 ? (
        <Section title="Enviar a" hint="Elige a quién se lo envías. Si un fan no tiene un dato del filtro, no entra.">
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-end gap-3">
              <p className="text-xs text-muted" data-testid="mass-creator">
                Creadora: <span className="font-semibold text-fg">{creatorName(creatorId) || "—"}</span>
                {massCreatorRailHint(forcedCreatorId) ? <span className="ml-1">{massCreatorRailHint(forcedCreatorId)}</span> : null}
              </p>
              <Field value={listQuery} onChange={(event) => setListQuery(event.target.value)} placeholder="Buscar lista" aria-label="Buscar lista" className="w-56" />
              <Toggle checked={wizard.audience.all} onChange={(all) => setA({ all, include: all ? [] : wizard.audience.include })} label="Todos los fans" />
            </div>
            <div className="overflow-hidden rounded-[12px] border border-line">
              <table className="w-full text-sm">
                <thead className="bg-raised text-left text-xs text-muted">
                  <tr><th className="px-3 py-2">Lista</th><th className="px-3 py-2">Fans</th><th className="px-3 py-2 text-center">Incluir</th><th className="px-3 py-2 text-center">Excluir</th></tr>
                </thead>
                <tbody>
                  {options.map((item) => (
                    <tr key={item.id} className="border-t border-line">
                      <td className="px-3 py-1.5">{item.name} <span className="ml-1 text-[10px] uppercase tracking-wide text-muted">{item.group}</span></td>
                      <td className="px-3 py-1.5 tabular-nums">{item.count}</td>
                      <td className="px-3 py-1.5 text-center"><input type="checkbox" className="accent-[#3b6cff]" aria-label={`Incluir ${item.name}`} checked={wizard.audience.include.includes(item.id)} onChange={() => toggleList("include", item.id)} /></td>
                      <td className="px-3 py-1.5 text-center"><input type="checkbox" className="accent-[#3b6cff]" aria-label={`Excluir ${item.name}`} checked={wizard.audience.exclude.includes(item.id)} onChange={() => toggleList("exclude", item.id)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {options.length === 0 ? <p className="px-3 py-3 text-xs text-muted">{listQuery ? "Ninguna lista con ese nombre." : "Cargando las listas de esta creadora…"}</p> : null}
            </div>
            <p className="text-xs text-muted">Los números de cada lista salen de la última lectura. Si no está completa, verás «Sin datos».</p>
            <div className="flex flex-wrap gap-4">
              <RangeInput label="Gasto total ($)" value={wizard.audience.spendCents} onChange={(spendCents) => setA({ spendCents })} scale={100} />
              <RangeInput label="Propinas ($)" value={wizard.audience.tipsCents} onChange={(tipsCents) => setA({ tipsCents })} scale={100} />
            </div>
            {priority ? (
              <div className="space-y-3 rounded-[12px] border border-primary/20 bg-primary/5 p-3">
                <p className="text-xs font-semibold text-primary">Solo prioritario: filtro online y exclusiones</p>
                <div className="flex flex-wrap items-center gap-2">
                  {([
                    ["todos", "Todos"],
                    ["solo-online", "Solo en línea"],
                    ["sin-online", "Quitar a los que están en línea"],
                  ] as const).map(([value, label]) => (
                    <button key={value} type="button" onClick={() => setA({ online: value })} className={`rounded-full px-3 py-1 text-xs font-medium ${wizard.audience.online === value ? "bg-primary text-white" : "bg-white text-muted"}`}>{label}</button>
                  ))}
                  {wizard.audience.online !== "todos" ? <Button variant="soft" disabled={busy || !creatorId} onClick={() => void readOnline()}>{online ? `Releer (${online.length})` : "Leer quién está en línea"}</Button> : null}
                </div>
                <div className="flex flex-wrap gap-4">
                  <RangeInput label="Meses suscrito" value={wizard.audience.months} onChange={(months) => setA({ months })} scale={1} />
                </div>
                <Toggle checked={wizard.audience.onlyActive} onChange={(onlyActive) => setA({ onlyActive })} label="Solo suscripción activa" />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-3 rounded-[12px] bg-raised px-3 py-2">
              {previewError ? <span className="text-danger">{previewError}</span> : preview ? (
                <>
                  <span>Destinatarios: <strong className="text-lg text-primary">{preview.recipients}</strong></span>
                  {preview.clusters.map((cluster) => <Badge key={cluster.tier} tone="muted">{cluster.label} · {cluster.count}</Badge>)}
                </>
              ) : "Calculando…"}
            </div>
          </div>
        </Section>
      ) : null}

      {step === 2 ? (
        <Section
          title={priority ? "Colección de mensajes" : "Mensaje"}
          hint={priority ? `Hasta ${MAX_MESSAGES} mensajes. Del segundo en adelante sale tras la espera indicada.` : "El masivo general lleva un solo mensaje."}
          right={priority && wizard.messages.length < MAX_MESSAGES ? <Button variant="soft" onClick={() => setWizard({ ...wizard, messages: [...wizard.messages, { ...emptyPiece(), delayMinutes: 60 }] })}>+ Añadir mensaje</Button> : null}
        >
          <div className="space-y-3 text-sm">
            <Field value={wizard.name} onChange={(event) => setWizard({ ...wizard, name: event.target.value })} placeholder="Nombre del masivo (solo lo veis vosotros)" aria-label="Nombre del masivo" className="w-full max-w-md" />
            {wizard.messages.map((piece, index) => (
              <PieceEditor
                key={index}
                title={wizard.messages.length > 1 ? `Mensaje ${index + 1}` : "Mensaje"}
                creatorId={creatorId}
                vault={vault}
                vaultState={vaultState}
                piece={piece}
                clusters={preview?.clusters ?? []}
                suggestions={suggestions}
                showDelay={index > 0}
                onChange={(next) => setPiece(index, next)}
                enhance={enhanceBase(index)}
                onRemove={index > 0 ? () => setWizard({ ...wizard, messages: wizard.messages.filter((_, i) => i !== index) }) : undefined}
              />
            ))}
            <div>
              <p className="mb-1 text-xs font-semibold text-muted">Etiquetar creadoras</p>
              <div className="flex flex-wrap gap-2">
                {creators.filter((creator) => creator.id !== creatorId).map((creator) => {
                  const on = wizard.tagCreatorIds.includes(creator.id);
                  return (
                    <button key={creator.id} type="button" aria-pressed={on} onClick={() => setWizard({ ...wizard, tagCreatorIds: on ? wizard.tagCreatorIds.filter((id) => id !== creator.id) : [...wizard.tagCreatorIds, creator.id] })} className={`rounded-full border px-3 py-1 text-xs ${on ? "border-primary bg-primary text-white" : "border-line bg-white text-muted"}`}>
                      @{creator.handle || creator.name}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-muted">Se guarda con el masivo. Etiquetar en OnlyFans está sin probar contra OnlyFans.</p>
            </div>
            {preview?.samples.length ? (
              <div>
                <p className="mb-1 text-xs font-semibold text-muted">Así lo verían</p>
                <ul className="space-y-1">
                  {preview.samples.map((sample) => (
                    <li key={sample.label} className="rounded-[10px] border border-line bg-white px-3 py-2">
                      <span className="text-xs text-muted">{sample.label}</span>
                      <p>{sample.text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}

      {step === 3 ? (
        <Section title="Opciones" hint="Cuándo sale y cómo protege a los fans.">
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex gap-1 rounded-full bg-raised p-1">
                {(["inmediato", "fecha"] as const).map((mode) => (
                  <button key={mode} type="button" onClick={() => setWizard({ ...wizard, schedule: mode === "inmediato" ? { mode } : { mode, at: null } })} className={`rounded-full px-3 py-1 text-xs font-medium ${wizard.schedule.mode === mode ? "bg-white text-fg shadow" : "text-muted"}`}>
                    {mode === "inmediato" ? "Al lanzarlo" : "Programar"}
                  </button>
                ))}
              </div>
              {wizard.schedule.mode === "fecha" ? (
                <label className="text-xs text-muted">
                  Fecha y hora
                  <input type="datetime-local" onChange={(event) => setWizard({ ...wizard, schedule: { mode: "fecha", at: event.target.value ? new Date(event.target.value).toISOString() : null } })} className="mt-1 block h-9 rounded-md border border-line px-2" />
                </label>
              ) : null}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-2 rounded-[12px] border border-line p-3">
                <Toggle checked={wizard.skipAfterAutoHours > 0} onChange={(on) => setWizard({ ...wizard, skipAfterAutoHours: on ? 6 : 0 })} label="No pisar a los automáticos" detail="No se lo mandas a quien acaba de recibir un automático." />
                {wizard.skipAfterAutoHours > 0 ? (
                  <label className="flex items-center gap-2 text-xs text-muted">Horas<Field value={Number.isFinite(wizard.skipAfterAutoHours) ? String(wizard.skipAfterAutoHours) : ""} onChange={(event) => setWizard({ ...wizard, skipAfterAutoHours: intValue(event.target.value) })} inputMode="numeric" className="w-20" aria-label="Horas sin pisar automáticos" /></label>
                ) : null}
              </div>
              <div className="rounded-[12px] border border-line p-3">
                <Toggle checked={wizard.excludeBoughtPpv} onChange={(excludeBoughtPpv) => setWizard({ ...wizard, excludeBoughtPpv })} label="No volver a vender lo ya comprado" detail="Quita a quien ya compró alguno de estos contenidos." />
              </div>
            </div>
            {priority ? (
              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-2 rounded-[12px] border border-primary/20 bg-primary/5 p-3">
                  <Toggle checked={wizard.unsend.enabled} onChange={(enabled) => setWizard({ ...wizard, unsend: { ...wizard.unsend, enabled } })} label="Desenvío automático" detail="Retira los mensajes gratis y los que no se hayan comprado, pasado este tiempo." />
                  {wizard.unsend.enabled ? (
                    <div className="flex gap-2">
                      <label className="text-xs text-muted">Horas<Field value={Number.isFinite(wizard.unsend.hours) ? String(wizard.unsend.hours) : ""} onChange={(event) => setWizard({ ...wizard, unsend: { ...wizard.unsend, hours: intValue(event.target.value) } })} inputMode="numeric" className="mt-1 block w-20" aria-label="Horas del desenvío" /></label>
                      <label className="text-xs text-muted">Minutos<Field value={Number.isFinite(wizard.unsend.minutes) ? String(wizard.unsend.minutes) : ""} onChange={(event) => setWizard({ ...wizard, unsend: { ...wizard.unsend, minutes: intValue(event.target.value) } })} inputMode="numeric" className="mt-1 block w-20" aria-label="Minutos del desenvío" /></label>
                    </div>
                  ) : null}
                </div>
                <div className="space-y-2 rounded-[12px] border border-primary/20 bg-primary/5 p-3">
                  <Toggle checked={wizard.stopOnReply} onChange={(stopOnReply) => setWizard({ ...wizard, stopOnReply })} label="Parar la secuencia si el fan responde" detail="No se le mandan los mensajes que quedan." />
                  <p className="text-xs font-semibold text-muted">Límite por fan</p>
                  <div className="flex flex-wrap gap-2">
                    {([
                      ["maxPerFan", "Máx. masivos"],
                      ["windowHours", "En (horas)"],
                      ["cooldownHours", "Espera (horas)"],
                    ] as const).map(([key, label]) => (
                      <label key={key} className="text-xs text-muted">
                        {label}
                        <Field value={Number.isFinite(wizard.limits[key]) ? String(wizard.limits[key]) : ""} onChange={(event) => setWizard({ ...wizard, limits: { ...wizard.limits, [key]: intValue(event.target.value) } })} inputMode="numeric" className="mt-1 block w-20" aria-label={label} />
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted">Solo cuenta los masivos enviados desde aquí.</p>
                </div>
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}

      {step === 4 ? (
        <Section title="Revisar" hint="Resumen de lo que haría el masivo.">
          <p className="text-sm" data-testid="mass-review-creator">Creadora: <span className="font-semibold text-fg">{creatorName(creatorId) || "—"}</span></p>
          <p className="rounded-[12px] border border-line bg-raised px-3 py-2 text-sm leading-relaxed">{summary}</p>
        </Section>
      ) : null}

      {errors.length ? <ul className="space-y-0.5 rounded-[10px] bg-red-50 px-3 py-2 text-xs text-danger">{errors.map((item) => <li key={item}>{item}</li>)}</ul> : null}
      <div className="flex flex-wrap gap-2">
        {step > 1 ? <Button variant="ghost" onClick={() => setStep((step - 1) as WizardStep)}>Atrás</Button> : null}
        {step < 4 ? <Button disabled={errors.length > 0} onClick={() => setStep((step + 1) as WizardStep)}>Siguiente</Button> : null}
        <Button disabled={busy} onClick={() => void trySave()}>{wizard.schedule.mode === "fecha" ? "Guardar programado" : "Guardar borrador"}</Button>
      </div>

      {confirmGeneral ? (
        <Modal title="¿Pasar a masivo general?" onClose={() => setConfirmGeneral(false)}>
          <p className="text-sm">El masivo general es el básico de OnlyFans. Se quitará: {lost.join(", ")}.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmGeneral(false)}>Seguir en prioritario</Button>
            <Button
              onClick={() => {
                setWizard(toGeneral(wizard));
                setConfirmGeneral(false);
              }}
            >
              Pasar a general
            </Button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
