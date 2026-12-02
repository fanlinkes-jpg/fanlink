import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  Copy, Info, Loader2, Plus, RefreshCw, Search, X,
} from "lucide-react";
import { Button, Field, Select } from "@/components/ui";
import { CreatorMark } from "@/components/creator-mark";
import { DateRangePicker } from "@/components/date-range-picker";
import { copyText } from "@/lib/fan-links";
import { useSmartCreator } from "@/features/smart-lists-panel";
import { listCreatorSessions } from "@/lib/of-sessions";
import {
  createGrowthLink, deactivateGrowthLink, loadGrowthLinkDetails, loadGrowthLinks, saveGrowthLinkMeta, shareGrowthLink,
  type GrowthChartSeries, type GrowthLink, type GrowthLinkDetailsView, type GrowthLinkKind, type GrowthLinksView,
} from "@/lib/trial-links-api";
import {
  TRIAL_CLAIM_LIMITS, TRIAL_SUBSCRIBE_DAYS, filterLinks, formatDayMadrid, formatMoneyCents, linksToCsv,
  madridOffsetLabel, spendPerClaim, trackingSubscribersDisplay, uniqueSources, uniqueTags,
} from "@/lib/trial-links";
import { friendlyError } from "@/lib/user-error";
import { GROWTH_VIEWS, type GrowthColumnId } from "@/lib/growth-link-views";

type TabId = "lista" | "dashboard" | "compartir";

const today = () => new Date().toISOString().slice(0, 10);

function earningsTip(showNet: boolean): string {
  return showNet ? "Neto si OnlyFans o el libro de cobros lo han dado; si falta el neto se muestra el bruto o —." : "Bruto sincronizado. No se inventa un neto.";
}

function Tip({ text }: { text: string }) {
  return (
    <span className="group relative inline-flex">
      <Info className="h-3.5 w-3.5 text-muted" aria-hidden />
      <span role="tooltip" className="pointer-events-none absolute left-1/2 top-full z-30 mt-1 hidden w-64 -translate-x-1/2 rounded-lg border border-line bg-white px-2.5 py-2 text-left text-[11px] font-normal leading-snug text-muted shadow-card group-hover:block group-focus-within:block">
        {text}
      </span>
    </span>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-white px-3 text-sm"
    >
      <span className={`relative h-5 w-9 rounded-full transition-colors ${checked ? "bg-primary" : "bg-line"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-toggle transition-[left] ${checked ? "left-4.5 left-[18px]" : "left-0.5"}`} />
      </span>
      <span className="text-fg">{label}</span>
    </button>
  );
}

/** Prueba gratuita (kind="trial") y seguimiento (kind="campaign") son dos pantallas distintas: título, columnas y datos propios. */
export function TrialLinksPage({ kind = "trial" }: { kind?: GrowthLinkKind }) {
  const config = GROWTH_VIEWS[kind];
  const { creators, creatorId, setCreatorId } = useSmartCreator();
  const [avatars, setAvatars] = useState<Record<string, string | null>>({});
  const [tab, setTab] = useState<TabId>("lista");
  const [view, setView] = useState<GrowthLinksView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [tag, setTag] = useState("");
  const [showDisabled, setShowDisabled] = useState(false);
  const [showNet, setShowNet] = useState(true);
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);
  const [details, setDetails] = useState<GrowthLinkDetailsView | null>(null);
  const [detailsBusy, setDetailsBusy] = useState(false);

  useEffect(() => {
    void listCreatorSessions().then((rows) => {
      const next: Record<string, string | null> = {};
      for (const row of rows) next[row.creatorId] = row.avatarUrl;
      setAvatars(next);
    }).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    if (!creatorId) return;
    setBusy(true);
    setError(null);
    try {
      const next = await loadGrowthLinks({ data: { creatorId, kind, start: range?.from ?? null, end: range?.to ?? null } });
      setView(next);
      if (next.reason) setError(next.reason);
    } catch (err) {
      setError(friendlyError(err, "No se han podido cargar los enlaces"));
      setView(null);
    } finally {
      setBusy(false);
    }
  }, [creatorId, kind, range]);

  useEffect(() => {
    setView(null);
    setSelected(new Set());
    setDetails(null);
    void load();
  }, [load]);

  const links = useMemo(() => (view?.links ?? []).filter((link) => link.kind === kind), [view, kind]);
  const visible = useMemo(
    () => filterLinks(links, {
      query, kind, source, tag, showDisabled,
      createdFrom: range?.from ?? null,
      createdTo: range?.to ?? null,
    }),
    [links, query, kind, source, tag, showDisabled, range],
  );
  const sources = uniqueSources(links);
  const tags = uniqueTags(links);
  const money = Boolean(view?.canSeeMoney);
  const creator = creators.find((item) => item.id === creatorId);
  const stamp = view?.fetchedAt ? new Date(view.fetchedAt).toLocaleString("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : null;

  function keyOf(link: GrowthLink) {
    return `${link.kind}:${link.id}`;
  }

  function earningsOf(link: GrowthLink): number | null {
    if (!money) return null;
    if (showNet) return link.earningsNetCents ?? link.earningsGrossCents;
    return link.earningsGrossCents;
  }

  async function copyLink(link: GrowthLink) {
    if (!link.url) {
      toast.error("OnlyFans no ha dado la URL de este enlace");
      return;
    }
    const ok = await copyText(link.url);
    toast[ok ? "success" : "error"](ok ? "Enlace copiado" : "No se ha podido copiar");
  }

  async function deactivate(link: GrowthLink) {
    if (!confirm(link.kind === "trial" ? "¿Desactivar este enlace de prueba en OnlyFans?" : "¿Desactivar este enlace de seguimiento en OnlyFans? No se puede deshacer.")) return;
    setBusy(true);
    try {
      const result = await deactivateGrowthLink({ data: { creatorId, kind: link.kind, id: link.id } });
      if (!result.ok) toast.error(result.reason ?? "No se ha podido desactivar");
      else {
        toast.success("Enlace desactivado en OnlyFans");
        await load();
      }
    } catch (err) {
      toast.error(friendlyError(err, "No se ha podido desactivar"));
    } finally {
      setBusy(false);
    }
  }

  async function openDetails(link: GrowthLink) {
    setDetailsBusy(true);
    setDetails({ link, claimers: [], reason: null });
    try {
      setDetails(await loadGrowthLinkDetails({ data: { creatorId, kind: link.kind, id: link.id } }));
    } catch (err) {
      setDetails({ link, claimers: [], reason: friendlyError(err, "No se han podido cargar los detalles") });
    } finally {
      setDetailsBusy(false);
    }
  }

  function exportCsv() {
    const csv = linksToCsv(visible, { net: showNet, showMoney: money });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${config.csvName}-${creatorId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("CSV exportado");
  }

  async function copySelected() {
    const urls = visible.filter((link) => selected.has(keyOf(link)) && link.url).map((link) => link.url!);
    if (!urls.length) {
      toast.error("No hay URLs para copiar");
      return;
    }
    const ok = await copyText(urls.join("\n"));
    toast[ok ? "success" : "error"](ok ? `${urls.length} enlaces copiados` : "No se ha podido copiar");
  }

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-semibold text-fg">{config.title}</h2>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
            <span aria-hidden>🕒</span>
            {madridOffsetLabel()}
            <Tip text="Las fechas se muestran en la zona horaria de Europe/Madrid, la misma que usa la agencia. OnlyFans devuelve las suyas en UTC." />
          </p>
        </div>
        <div className="flex gap-1 rounded-[12px] bg-raised p-1">
          {([
            ["lista", "Lista de enlaces"],
            ["dashboard", "Dashboard"],
            ["compartir", "Compartir enlaces"],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-[9px] px-3 py-2 font-display text-[13.5px] font-semibold ${tab === id ? "bg-white text-fg shadow-toggle" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex gap-2 rounded-xl border border-[#d9e4ff] bg-[#f3f7ff] px-3 py-2.5 text-sm text-[#1d2433]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
        <p>{config.intro} {config.unverified} El gasto de cada fan se atribuye siempre al último enlace de prueba, enlace de seguimiento o campaña de promoción en el que hizo clic.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-white px-2 text-sm">
          <CreatorMark name={creator?.name ?? "Creadora"} hue={creator?.hue ?? 210} avatarUrl={creator?.photoUrl || avatars[creatorId]} size="sm" />
          <select
            aria-label="Creadora"
            value={creatorId}
            onChange={(e) => setCreatorId(e.target.value)}
            className="max-w-[160px] bg-transparent text-sm outline-none"
          >
            {creators.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
          <Field value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nombre de enlace" className="pl-8" aria-label="Buscar por nombre de enlace" />
        </label>
        <Select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Fuente">
          <option value="">Fuente</option>
          {sources.map((item) => <option key={item} value={item}>{item}</option>)}
        </Select>
        <Select value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Etiqueta">
          <option value="">Etiqueta</option>
          {tags.map((item) => <option key={item} value={item}>{item}</option>)}
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted">Fecha de creación</span>
          {range ? (
            <DateRangePicker from={range.from} to={range.to} max={today()} onChange={setRange} />
          ) : (
            <button type="button" onClick={() => setRange({ from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10), to: today() })} className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm hover:border-primary">
              <span aria-hidden>📅</span> Todas las fechas
            </button>
          )}
          {range ? <button type="button" className="text-xs text-muted underline" onClick={() => setRange(null)}>Quitar rango</button> : null}
        </div>
        <Toggle checked={showDisabled} onChange={setShowDisabled} label="Mostrar enlaces desactivados" />
        <Toggle checked={showNet} onChange={setShowNet} label="Mostrar ganancias netas" />
        <Button onClick={() => setCreateOpen(true)} className="ml-auto">
          <Plus className="h-4 w-4" aria-hidden /> {config.createLabel}
        </Button>
        <Button variant="ghost" onClick={exportCsv} disabled={!visible.length}>Exportar</Button>
        <Button variant="ghost" onClick={() => void load()} disabled={busy || !creatorId} title="Leer de OnlyFans ahora">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Actualizar
        </Button>
      </div>

      <p className="text-xs text-muted">
        Los datos se leen de OnlyFans al pulsar Actualizar, no cada 2 horas.
        {stamp ? ` Última lectura: ${stamp} (Europe/Madrid).` : null}
        {view && !view.sendEnabled ? " Crear, desactivar o compartir queda detrás del candado de envío." : null}
      </p>
      {error ? <p className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p> : null}

      {tab === "lista" ? (
        <LinksTable
          config={config}
          links={visible}
          busy={busy}
          money={money}
          showNet={showNet}
          selected={selected}
          earningsOf={earningsOf}
          onToggle={(link, on) => setSelected((prev) => {
            const next = new Set(prev);
            if (on) next.add(keyOf(link));
            else next.delete(keyOf(link));
            return next;
          })}
          onToggleAll={(on) => setSelected(on ? new Set(visible.map(keyOf)) : new Set())}
          onCopy={copyLink}
          onDeactivate={(link) => void deactivate(link)}
          onDetails={(link) => void openDetails(link)}
        />
      ) : null}
      {tab === "dashboard" ? <DashboardPanel view={view} kind={kind} /> : null}
      {tab === "compartir" ? (
        <SharePanel
          view={view}
          kind={kind}
          creatorId={creatorId}
          busy={busy}
          onShare={async (link, user) => {
            const result = await shareGrowthLink({ data: { creatorId, kind: link.kind, id: link.id, userId: user } });
            if (!result.ok) toast.error(result.reason ?? "No se ha podido compartir");
            else toast.success("Estadísticas compartidas en OnlyFans");
            await load();
            return result.ok;
          }}
        />
      ) : null}

      {selected.size > 0 && tab === "lista" ? (
        <div className="sticky bottom-4 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 shadow-card">
          <p className="text-sm font-medium">Seleccionados {selected.size}</p>
          <Button variant="soft" onClick={() => void copySelected()}>Copiar URLs</Button>
          <Button variant="ghost" onClick={exportCsv}>Exportar selección</Button>
          <button type="button" className="ml-auto text-sm text-muted" onClick={() => setSelected(new Set())}>Quitar selección</button>
        </div>
      ) : null}

      {createOpen ? (
        <CreateLinkModal
          kind={kind}
          creatorId={creatorId}
          sendEnabled={view?.sendEnabled ?? false}
          sendReason={view?.sendReason ?? null}
          onClose={() => setCreateOpen(false)}
          onCreated={() => { setCreateOpen(false); void load(); }}
        />
      ) : null}
      {details ? (
        <DetailsDrawer
          details={details}
          busy={detailsBusy}
          money={money}
          showNet={showNet}
          onClose={() => setDetails(null)}
          onSaveMeta={async (patch) => {
            if (!details.link) return;
            const result = await saveGrowthLinkMeta({ data: { creatorId, kind: details.link.kind, id: details.link.id, ...patch } });
            if (!result.ok) toast.error(result.reason ?? "No se ha podido guardar");
            else {
              toast.success("Datos de agencia guardados");
              await load();
            }
          }}
        />
      ) : null}
    </div>
  );
}

function LinksTable({
  config, links, busy, money, showNet, selected, earningsOf, onToggle, onToggleAll, onCopy, onDeactivate, onDetails,
}: {
  config: (typeof GROWTH_VIEWS)[GrowthLinkKind];
  links: GrowthLink[];
  busy: boolean;
  money: boolean;
  showNet: boolean;
  selected: Set<string>;
  earningsOf: (link: GrowthLink) => number | null;
  onToggle: (link: GrowthLink, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
  onCopy: (link: GrowthLink) => void;
  onDeactivate: (link: GrowthLink) => void;
  onDetails: (link: GrowthLink) => void;
}) {
  const allOn = links.length > 0 && links.every((link) => selected.has(`${link.kind}:${link.id}`));
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white">
      <table className="w-full min-w-[1080px] text-left text-sm">
        <thead className="bg-[#f7f8fb] text-xs text-muted">
          <tr>
            <th className="w-10 px-3 py-3">
              <input type="checkbox" checked={allOn} onChange={(e) => onToggleAll(e.target.checked)} aria-label="Seleccionar todos" />
            </th>
            {config.columns.map((column) => (
              <th key={column.id} className="px-3 py-3 font-medium" data-column={column.id}>
                {column.tip || column.id === "ganancias" ? <span className="inline-flex items-center gap-1">{column.label} <Tip text={column.id === "ganancias" ? earningsTip(showNet) : column.tip ?? ""} /></span> : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!links.length ? (
            <tr>
              <td colSpan={config.columns.length + 1} className="px-3 py-16 text-center text-sm text-muted">{busy ? "Cargando enlaces de OnlyFans…" : "Sin datos"}</td>
            </tr>
          ) : links.map((link) => {
            const earn = earningsOf(link);
            const cell = (id: GrowthColumnId) => {
              switch (id) {
                case "enlace":
                  return (
                    <td className="px-3 py-3">
                      <p className="font-medium text-fg">{link.name}</p>
                      <p className="text-xs text-muted">{link.kind === "trial" ? "Prueba gratuita" : "Seguimiento"}{link.subscribeDays ? ` · ${link.subscribeDays} días` : ""}{link.isFinished ? " · Desactivado" : ""}</p>
                      {link.url ? <p className="max-w-xs truncate text-xs text-primary">{link.url}</p> : <p className="text-xs text-muted">Sin URL</p>}
                    </td>
                  );
                case "fecha":
                  return <td className="px-3 py-3 tabular-nums text-muted">{formatDayMadrid(link.createdAt)}</td>;
                case "reclamos":
                  return <td className="px-3 py-3 tabular-nums">{link.claims == null ? "—" : link.claimLimit ? `${link.claims} / ${link.claimLimit}` : link.claims}</td>;
                case "gastoReclamo":
                  return <td className="px-3 py-3 tabular-nums">{formatMoneyCents(spendPerClaim(earn, link.claims), !money)}</td>;
                case "costePromo":
                  return <td className="px-3 py-3 tabular-nums">{formatMoneyCents(link.promoCostCents, !money)}</td>;
                case "clics":
                  return <td className="px-3 py-3 tabular-nums">{link.clicks == null ? "—" : link.clicks}</td>;
                case "suscriptores":
                  return <td className="px-3 py-3 tabular-nums">{link.subscribers == null ? "—" : link.subscribers}</td>;
                case "ganancias":
                  return <td className="px-3 py-3 tabular-nums font-medium">{formatMoneyCents(earn, !money)}</td>;
                case "acciones":
                  return (
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => onCopy(link)} title="Copiar"><Copy className="h-3.5 w-3.5" /> Copiar</Button>
                        <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => onDeactivate(link)} disabled={link.isFinished}>{link.isFinished ? "Desactivado" : "Desactivar"}</Button>
                        <Button variant="soft" className="px-2 py-1 text-xs" onClick={() => onDetails(link)}>Detalles</Button>
                      </div>
                    </td>
                  );
              }
            };
            return (
              <tr key={`${link.kind}:${link.id}`} className="border-t border-line align-top hover:bg-[#fafbff]">
                <td className="px-3 py-3">
                  <input type="checkbox" checked={selected.has(`${link.kind}:${link.id}`)} onChange={(e) => onToggle(link, e.target.checked)} aria-label={`Seleccionar ${link.name}`} />
                </td>
                {config.columns.map((column) => (
                  <Fragment key={column.id}>{cell(column.id)}</Fragment>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DashboardPanel({ view, kind }: { view: GrowthLinksView | null; kind: GrowthLinkKind }) {
  const trials = view?.charts.trials ?? [];
  const campaigns = view?.charts.campaigns ?? [];
  const series = kind === "trial" ? trials : campaigns;
  if (!view) return <p className="rounded-xl border border-line bg-white px-4 py-16 text-center text-sm text-muted">Sin datos</p>;
  const mine = view.links.filter((l) => l.kind === kind);
  const active = mine.filter((l) => !l.isFinished).length;
  const total = (list: GrowthChartSeries[], key: string) => {
    const value = list.find((s) => s.key === key)?.total;
    return value != null ? String(value) : "—";
  };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Enlaces" value={String(mine.length)} hint={`${active} activos`} />
        {kind === "trial" ? (
          <StatCard label="Reclamos (prueba)" value={total(trials, "claims")} hint="OnlyFans, rango elegido" />
        ) : (
          <>
            <StatCard label="Clics (seguimiento)" value={total(campaigns, "clicks")} hint="OnlyFans, rango elegido. Sin probar contra OnlyFans" />
            <StatCard label="Suscriptores (seguimiento)" value={trackingSubscribersDisplay(campaigns)} hint="OnlyFans, rango elegido. Sin probar contra OnlyFans" />
          </>
        )}
      </div>
      {!series.some((item) => item.points.length) ? (
        <p className="rounded-xl border border-line bg-white px-4 py-16 text-center text-sm text-muted">Sin datos de gráfico en este rango.</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {series.filter((item) => item.points.length || item.total != null).map((item) => (
            <article key={`${item.key}-${item.label}`} className="rounded-xl border border-line bg-white p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="font-display text-sm font-semibold">{item.label}</h3>
                <p className="text-sm tabular-nums text-muted">Total {item.total ?? "—"}</p>
              </div>
              <Chart points={item.points} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <article className="rounded-xl border border-line bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted">{hint}</p>
    </article>
  );
}

function Chart({ points }: { points: Array<{ date: string; value: number }> }) {
  if (!points.length) return <p className="mt-6 text-sm text-muted">Sin datos</p>;
  const max = Math.max(...points.map((p) => p.value), 1);
  return (
    <div className="mt-4 flex h-36 items-end gap-1">
      {points.map((point) => (
        <div key={point.date} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="w-full rounded-t bg-primary/80" style={{ height: `${Math.max(4, (point.value / max) * 100)}%` }} title={`${point.date}: ${point.value}`} />
        </div>
      ))}
    </div>
  );
}

function SharePanel({
  view, kind, creatorId, busy, onShare,
}: {
  view: GrowthLinksView | null;
  kind: GrowthLinkKind;
  creatorId: string;
  busy: boolean;
  onShare: (link: GrowthLink, userId: string) => Promise<boolean>;
}) {
  const [target, setTarget] = useState("");
  const [linkKey, setLinkKey] = useState("");
  const links = view?.links.filter((l) => l.kind === kind && !l.isFinished) ?? [];
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <div className="rounded-xl border border-line bg-white p-4">
        <h3 className="font-display text-sm font-semibold">Compartir estadísticas</h3>
        <p className="mt-1 text-sm text-muted">OnlyFans permite compartir el rendimiento de un enlace con otro usuario (por su id). Esta escritura pasa por el candado de envío.</p>
        <form
          className="mt-4 grid gap-2 md:grid-cols-[1fr_160px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            const [kind, id] = linkKey.split(":");
            const link = links.find((item) => item.kind === kind && item.id === id);
            if (!link) return;
            void onShare(link, target.trim()).then((ok) => { if (ok) setTarget(""); });
          }}
        >
          <Select value={linkKey} onChange={(e) => setLinkKey(e.target.value)} aria-label="Enlace a compartir" required>
            <option value="">Elige un enlace</option>
            {links.map((link) => <option key={`${link.kind}:${link.id}`} value={`${link.kind}:${link.id}`}>{link.name}</option>)}
          </Select>
          <Field value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Id de usuario OF" required pattern="\d{1,18}" />
          <Button type="submit" disabled={busy || !view?.sendEnabled} title={view?.sendReason ?? undefined}>Compartir</Button>
        </form>
        {!view?.sendEnabled ? <p className="mt-2 text-xs text-muted">{view?.sendReason ?? "Envío real desactivado"}</p> : null}
        <ul className="mt-4 divide-y divide-line">
          {links.filter((l) => l.sharedWith.length).map((link) => (
            <li key={`${link.kind}:${link.id}`} className="py-2 text-sm">
              <p className="font-medium">{link.name}</p>
              <p className="text-xs text-muted">Compartido con {link.sharedWith.map((u) => u.username || u.name || u.id).join(", ")}</p>
            </li>
          ))}
        </ul>
      </div>
      <aside className="rounded-xl border border-line bg-white p-4">
        <h3 className="font-display text-sm font-semibold">Compartidos conmigo</h3>
        {view?.sharedWithMe.some((link) => link.kind === kind) ? (
          <ul className="mt-3 space-y-2 text-sm">
            {view.sharedWithMe.filter((link) => link.kind === kind).map((link) => (
              <li key={`me-${link.kind}:${link.id}`}>
                <p className="font-medium">{link.name}</p>
                <p className="text-xs text-muted">{link.kind === "trial" ? "Prueba" : "Seguimiento"}</p>
              </li>
            ))}
          </ul>
        ) : <p className="mt-6 text-sm text-muted">Sin datos</p>}
        <p className="sr-only">{creatorId}</p>
      </aside>
    </div>
  );
}

function CreateLinkModal({
  kind, creatorId, sendEnabled, sendReason, onClose, onCreated,
}: {
  kind: GrowthLinkKind;
  creatorId: string;
  sendEnabled: boolean;
  sendReason: string | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState(7);
  const [limit, setLimit] = useState(0);
  const [expire, setExpire] = useState(0);
  const [code, setCode] = useState("");
  const [source, setSource] = useState("");
  const [tags, setTags] = useState("");
  const [cost, setCost] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const meta = { source: source.trim() || undefined, tags: tags.split(",").map((t) => t.trim()).filter(Boolean), promoCostCents: cost ? Math.round(Number(cost) * 100) : null };
      const result = await createGrowthLink({
        data: kind === "trial"
          ? { creatorId, kind, trial: { name, subscribeDays: days, subscribeCounts: limit, expireDays: expire, ...meta } }
          : { creatorId, kind, campaign: { name, campaignCode: code || undefined, ...meta } },
      });
      if (!result.ok) toast.error(result.reason ?? "No se ha podido crear");
      else {
        toast.success(result.wrote ? "Enlace creado en OnlyFans" : "Listo");
        onCreated();
      }
    } catch (err) {
      toast.error(friendlyError(err, "No se ha podido crear"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#0b1220]/40 p-4" role="dialog" aria-labelledby="create-link-title">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-lg space-y-3 rounded-2xl border border-line bg-white p-5 shadow-card">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="create-link-title" className="font-display text-lg font-semibold">{GROWTH_VIEWS[kind].createLabel}</h3>
            <p className="text-sm text-muted">Se crea en OnlyFans con la sesión de esta creadora.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar"><X className="h-4 w-4" /></button>
        </div>
        <Field value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre del enlace" required maxLength={64} />
        {kind === "trial" ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="text-xs text-muted">Duración
              <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="mt-1 w-full">
                {TRIAL_SUBSCRIBE_DAYS.map((d) => <option key={d} value={d}>{d} días</option>)}
              </Select>
            </label>
            <label className="text-xs text-muted">Límite de reclamos
              <Select value={String(limit)} onChange={(e) => setLimit(Number(e.target.value))} className="mt-1 w-full">
                {TRIAL_CLAIM_LIMITS.map((d) => <option key={d} value={d}>{d === 0 ? "Sin límite" : d}</option>)}
              </Select>
            </label>
            <label className="text-xs text-muted">Caducidad de la oferta
              <Select value={String(expire)} onChange={(e) => setExpire(Number(e.target.value))} className="mt-1 w-full">
                <option value={0}>No caduca</option>
                {Array.from({ length: 30 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d} días</option>)}
              </Select>
            </label>
          </div>
        ) : (
          <Field value={code} onChange={(e) => setCode(e.target.value)} placeholder="Código (opcional)" maxLength={32} />
        )}
        <div className="grid gap-2 sm:grid-cols-3">
          <Field value={source} onChange={(e) => setSource(e.target.value)} placeholder="Fuente (Reddit…)" />
          <Field value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Etiquetas, separadas" />
          <Field value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Coste promo $" inputMode="decimal" />
        </div>
        {!sendEnabled ? <p className="rounded-lg bg-raised px-3 py-2 text-xs text-muted">{sendReason ?? "Envío real desactivado"}. El formulario queda listo; no se creará en OnlyFans hasta que se abra el candado.</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" disabled={busy}>{busy ? "Creando…" : GROWTH_VIEWS[kind].createLabel}</Button>
        </div>
      </form>
    </div>
  );
}

function DetailsDrawer({
  details, busy, money, showNet, onClose, onSaveMeta,
}: {
  details: GrowthLinkDetailsView;
  busy: boolean;
  money: boolean;
  showNet: boolean;
  onClose: () => void;
  onSaveMeta: (patch: { source?: string | null; tags?: string[]; promoCostCents?: number | null }) => Promise<void>;
}) {
  const link = details.link;
  const [source, setSource] = useState(link?.source ?? "");
  const [tags, setTags] = useState((link?.tags ?? []).join(", "));
  const [cost, setCost] = useState(link?.promoCostCents != null ? String(link.promoCostCents / 100) : "");
  useEffect(() => {
    setSource(link?.source ?? "");
    setTags((link?.tags ?? []).join(", "));
    setCost(link?.promoCostCents != null ? String(link.promoCostCents / 100) : "");
  }, [link]);
  const earn = showNet ? (link?.earningsNetCents ?? link?.earningsGrossCents ?? null) : (link?.earningsGrossCents ?? null);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0b1220]/40" role="dialog" aria-labelledby="link-details-title">
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-card">
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <h3 id="link-details-title" className="font-display text-lg font-semibold">{link?.name ?? "Detalles"}</h3>
            <p className="text-xs text-muted">{link?.kind === "campaign" ? "Enlace de seguimiento" : "Enlace de prueba"}{link?.isFinished ? " · Desactivado" : ""}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {link?.url ? <p className="break-all text-sm text-primary">{link.url}</p> : null}
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <div><dt className="text-xs text-muted">Creado</dt><dd>{formatDayMadrid(link?.createdAt ?? null)}</dd></div>
            {link?.kind === "campaign" ? (
              <>
                <div><dt className="text-xs text-muted">Clics</dt><dd>{link.clicks ?? "—"}</dd></div>
                <div><dt className="text-xs text-muted">Suscriptores</dt><dd>{link.subscribers ?? "—"}</dd></div>
                <div><dt className="text-xs text-muted">Ganancias</dt><dd>{formatMoneyCents(earn ?? null, !money)}</dd></div>
              </>
            ) : (
              <>
                <div><dt className="text-xs text-muted">Reclamos</dt><dd>{link?.claims ?? "—"}</dd></div>
                <div><dt className="text-xs text-muted">Ganancias</dt><dd>{formatMoneyCents(earn ?? null, !money)}</dd></div>
                <div><dt className="text-xs text-muted">Gasto/reclamo</dt><dd>{formatMoneyCents(spendPerClaim(earn ?? null, link?.claims ?? null), !money)}</dd></div>
              </>
            )}
          </dl>
          <form
            className="space-y-2 rounded-xl border border-line p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void onSaveMeta({ source: source.trim() || null, tags: tags.split(",").map((t) => t.trim()).filter(Boolean), promoCostCents: cost === "" ? null : Math.round(Number(cost) * 100) });
            }}
          >
            <p className="text-xs font-medium text-muted">Datos de la agencia (no van a OnlyFans)</p>
            <Field value={source} onChange={(e) => setSource(e.target.value)} placeholder="Fuente" />
            <Field value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Etiquetas" />
            <Field value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Coste promo $" inputMode="decimal" />
            <Button type="submit" variant="soft">Guardar</Button>
          </form>
          <div>
            <h4 className="font-display text-sm font-semibold">{link?.kind === "campaign" ? "Suscriptores" : "Reclamos"}</h4>
            {busy ? <p className="mt-3 text-sm text-muted">Leyendo reclamos de OnlyFans…</p> : null}
            {details.reason ? <p className="mt-2 text-sm text-danger">{details.reason}</p> : null}
            {!busy && !details.claimers.length ? <p className="mt-6 text-sm text-muted">Sin datos</p> : (
              <ul className="mt-2 divide-y divide-line">
                {details.claimers.map((row) => (
                  <li key={row.fanKey} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>
                      <p className="font-medium">{row.name || row.username || row.fanKey}</p>
                      <p className="text-xs text-muted">{row.username ? `@${row.username}` : ""} {row.claimedAt ? formatDayMadrid(row.claimedAt) : ""}</p>
                    </div>
                    <p className="tabular-nums text-muted">{formatMoneyCents(showNet ? (row.spentNetCents ?? row.spentGrossCents) : row.spentGrossCents, !money)}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
