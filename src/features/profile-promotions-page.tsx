import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button, Field, Select } from "@/components/ui";
import { CreatorMark } from "@/components/creator-mark";
import { useCrm } from "@/lib/crm";
import { useCreatorNoticeBadges } from "@/lib/use-creator-notice-badges";
import { useCreatorSessions } from "@/lib/use-creator-sessions";
import {
  createProfilePromotion,
  finishProfilePromotion,
  loadProfilePromoDetails,
  loadProfilePromotions,
  saveProfilePromoSettings,
  type PromoCreateInput,
  type PromoDetailsView,
  type PromoListView,
  type PromoRowView,
} from "@/lib/profile-promotions-api";
import {
  audienceLabel,
  claimsLabel,
  DISCOUNT_PERCENTS,
  durationOptions,
  formatPromoDate,
  formatPromoDateOnly,
  formatPromoMoney,
  offerExpiryOptions,
  promoTypeLabel,
  revenueLabel,
  type OfPromotion,
} from "@/lib/profile-promotions";

const BLUE = "#3b6cff";

export function ProfilePromotionsPage() {
  const creators = useCrm((s) => s.creators).filter((creator) => creator.id && creator.id !== "all");
  const sharedId = useCrm((s) => s.creatorId);
  const setSharedCreator = useCrm((s) => s.setCreator);
  const { sessions } = useCreatorSessions();
  const avatars = Object.fromEntries(sessions.map((session) => [session.creatorId, session.avatarUrl]));
  const live = new Set(sessions.filter((session) => session.connection === "live").map((session) => session.creatorId));
  const noticeBadges = useCreatorNoticeBadges(creators.map((creator) => creator.id));

  const [creatorId, setCreatorId] = useState<string>(sharedId && sharedId !== "all" ? sharedId : "all");
  const [creatorQuery, setCreatorQuery] = useState("");
  const [query, setQuery] = useState("");
  const [showFinished, setShowFinished] = useState(false);
  const [includeRevenue, setIncludeRevenue] = useState(false);
  const [view, setView] = useState<PromoListView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [details, setDetails] = useState<PromoDetailsView | null>(null);
  const [detailsBusy, setDetailsBusy] = useState(false);

  useEffect(() => {
    if (sharedId && sharedId !== "all" && creatorId !== "all" && creatorId !== sharedId) {
      setCreatorId(sharedId);
    }
  }, [sharedId]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(
    async (opts?: { offset?: number; revenue?: boolean }) => {
      setBusy(true);
      setError(null);
      try {
        const next = await loadProfilePromotions({
          data: {
            creatorId,
            offset: opts?.offset ?? 0,
            showFinished,
            includeRevenue: opts?.revenue ?? includeRevenue,
          },
        });
        setView(next);
        if (opts?.revenue) setIncludeRevenue(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se han podido leer las promociones.");
      } finally {
        setBusy(false);
      }
    },
    [creatorId, showFinished, includeRevenue],
  );

  useEffect(() => {
    setView(null);
    setDetails(null);
    setIncludeRevenue(false);
    void load({ offset: 0, revenue: false });
  }, [creatorId, showFinished]); // eslint-disable-line react-hooks/exhaustive-deps

  function pickCreator(id: string) {
    setCreatorId(id);
    if (id !== "all") setSharedCreator(id);
  }

  const filtered = useMemo(() => {
    const rows = view?.rows ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => {
      const hay = [row.promo.message, row.promo.rawMessage, promoTypeLabel(row.promo), row.creatorName, audienceLabel(row.promo.audience)].join(" ").toLowerCase();
      return hay.includes(q);
    });
  }, [view, query]);

  async function saveSettings(patch: Partial<PromoListView["settings"]>) {
    if (creatorId === "all") {
      toast.error("Elige una creadora para cambiar estos ajustes.");
      return;
    }
    setBusy(true);
    try {
      const settings = await saveProfilePromoSettings({ data: { creatorId, ...patch } });
      setView((current) => (current ? { ...current, settings } : current));
      toast.success("Ajuste guardado");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se ha podido guardar");
    } finally {
      setBusy(false);
    }
  }

  async function openDetails(row: PromoRowView) {
    setDetailsBusy(true);
    try {
      const next = await loadProfilePromoDetails({ data: { creatorId: row.creatorId, promoId: row.promo.id } });
      setDetails(next);
      if (next.canSeeRevenue && next.revenue != null) {
        setView((current) => {
          if (!current) return current;
          return {
            ...current,
            rows: current.rows.map((item) =>
              item.promo.id === row.promo.id && item.creatorId === row.creatorId
                ? { ...item, revenue: next.revenue, fansWithSpend: next.claimers.length, claimersLoaded: true, partialRevenue: next.partial }
                : item,
            ),
          };
        });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se han podido leer los detalles");
    } finally {
      setDetailsBusy(false);
    }
  }

  async function deactivate(row: PromoRowView) {
    if (!view?.sendEnabled) {
      toast.error(view?.sendReason || "Envío real desactivado");
      return;
    }
    if (!window.confirm("¿Desactivar esta promoción en OnlyFans? Los fans que ya la reclamaron conservan su descuento.")) return;
    setBusy(true);
    try {
      const result = await finishProfilePromotion({ data: { creatorId: row.creatorId, promoId: row.promo.id } });
      if (!result.ok) {
        toast.error(result.reason || "No se ha podido desactivar");
        return;
      }
      toast.success("Promoción desactivada");
      await load({ offset: 0, revenue: includeRevenue });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se ha podido desactivar");
    } finally {
      setBusy(false);
    }
  }

  const oneCreator = creatorId !== "all";

  return (
    <div className="flex min-h-[calc(100vh-8rem)] bg-white text-[#1d2433]">
      <aside className="flex w-[260px] shrink-0 flex-col border-r border-[#e6e8ee] bg-[#f7f8fa]">
        <div className="flex items-center gap-2 border-b border-[#e6e8ee] px-3 py-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b93a3]" />
            <input
              aria-label="Buscar creadora"
              placeholder="Buscar"
              value={creatorQuery}
              onChange={(event) => setCreatorQuery(event.target.value)}
              className="h-8 w-full rounded-md border border-[#e6e8ee] bg-white pl-8 pr-2 text-xs outline-none focus:border-[#3b6cff]"
            />
          </div>
          <button
            type="button"
            aria-label="Actualizar"
            title="Actualizar"
            disabled={busy}
            onClick={() => void load({ offset: 0, revenue: includeRevenue })}
            className="grid h-8 w-8 place-items-center rounded-md border border-[#e6e8ee] bg-white text-[#3b6cff] hover:bg-[#eef3ff] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>
        <button
          type="button"
          onClick={() => pickCreator("all")}
          className={`mx-2 mt-2 rounded-md px-3 py-2 text-left text-[13px] font-semibold ${creatorId === "all" ? "bg-[#3b6cff] text-white" : "text-[#1d2433] hover:bg-white"}`}
        >
          Todas las creadoras
        </button>
        <ul className="min-h-0 flex-1 overflow-y-auto px-1 py-2">
          {creators
            .filter((creator) => !creatorQuery.trim() || creator.name.toLowerCase().includes(creatorQuery.trim().toLowerCase()))
            .map((creator) => {
              const active = creatorId === creator.id;
              const notices = noticeBadges[creator.id] ?? 0;
              return (
                <li key={creator.id}>
                  <button
                    type="button"
                    onClick={() => pickCreator(creator.id)}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm ${active ? "bg-[#e7f3ff]" : "hover:bg-white"}`}
                  >
                    <span className="relative shrink-0">
                      <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={avatars[creator.id]} size="md" />
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${live.has(creator.id) ? "bg-[#1f9d55]" : "bg-[#c5cad3]"}`}
                        title={live.has(creator.id) ? "Sesión de OnlyFans en vivo" : "Sesión no comprobada o inactiva"}
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{creator.name}</span>
                    {notices > 0 ? (
                      <span className="min-w-5 rounded-full bg-[#3b6cff] px-1.5 text-center text-[10px] font-semibold leading-4 text-white">{notices}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
        </ul>
      </aside>

      <main className="min-w-0 flex-1 px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold">Campañas de promoción</h2>
          <Button
            type="button"
            disabled={!oneCreator}
            title={oneCreator ? "Crear promoción" : "Elige una creadora"}
            onClick={() => setCreating(true)}
            className="bg-[#3b6cff] hover:bg-[#2f5ae6]"
          >
            Crear promoción
          </Button>
        </div>

        <p className="mt-3 rounded-md border border-[#d9e3ff] bg-[#f3f6ff] px-3 py-2 text-[12.5px] leading-5 text-[#3c4a6b]">
          Los insights cubren hasta 10.000 campañas de los últimos 365 días. Los ingresos son el gasto que OnlyFans asocia a cada promoción; no atribuimos al último enlace clicado porque esa cifra no viene en la api2.
        </p>

        {!view?.sendEnabled ? (
          <p className="mt-2 rounded-md border border-[#f3d7b5] bg-[#fff8ef] px-3 py-2 text-[12.5px] text-[#8a5a12]">
            Crear, desactivar, auto-reactivar y añadir fans a una lista están conectados a OnlyFans, pero el candado de envío está cerrado ({view?.sendReason || "Envío real desactivado"}). Los ajustes se guardan; no se escribe en OnlyFans hasta que lo actives.
          </p>
        ) : null}

        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <SettingCard
            title="Auto-reactivar campaña"
            hint="Vuelve a crear en OnlyFans una promoción igual cuando caduca. Solo si hay plantilla guardada (creada desde aquí) y el candado está abierto."
          >
            <Toggle
              checked={view?.settings.autoReactivate === true}
              disabled={!oneCreator || busy}
              onChange={(value) => void saveSettings({ autoReactivate: value })}
            />
          </SettingCard>
          <SettingCard title="Caducidad de la oferta" hint="Se usa al auto-reactivar y como valor por defecto al crear.">
            <Select
              aria-label="Caducidad de la oferta"
              disabled={!oneCreator || busy}
              value={String(view?.settings.offerExpireDays ?? 0)}
              onChange={(event) => void saveSettings({ offerExpireDays: Number(event.target.value) })}
              className="w-full"
            >
              {offerExpiryOptions().map((option) => (
                <option key={option.days} value={option.days}>{option.label}</option>
              ))}
            </Select>
          </SettingCard>
          <SettingCard title="Añadir fans a lista" hint="Al leer los reclamos, se añade a la lista elegida. También pasa por el candado de envío.">
            <div className="flex items-center gap-2">
              <Select
                aria-label="Lista de fans"
                disabled={!oneCreator || busy || !view?.lists.length}
                value={view?.settings.listId ?? ""}
                onChange={(event) => void saveSettings({ listId: event.target.value || null })}
                className="min-w-0 flex-1"
              >
                <option value="">{view?.lists.length ? "Elegir lista" : "Sin listas"}</option>
                {(view?.lists ?? []).map((list) => (
                  <option key={list.id} value={list.id}>{list.name}</option>
                ))}
              </Select>
              <Toggle
                checked={view?.settings.addToList === true}
                disabled={!oneCreator || busy || !view?.settings.listId}
                onChange={(value) => void saveSettings({ addToList: value })}
              />
            </div>
          </SettingCard>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold">Insights de campañas</h3>
            {view ? (
              <p className="mt-0.5 text-xs text-[#6d7585]">
                {view.insights.counted} en 365 días
                {view.insights.claims != null ? ` · ${view.insights.claims} reclamos` : ""}
                {view.canSeeRevenue && view.insights.revenue != null ? ` · ${formatPromoMoney(view.insights.revenue)}` : ""}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8b93a3]" />
              <input
                aria-label="Buscar campaña"
                placeholder="Buscar campaña"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-8 w-52 rounded-md border border-[#e6e8ee] bg-white pl-8 pr-2 text-xs outline-none focus:border-[#3b6cff]"
              />
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-[#3c4a6b]">
              <span>Mostrar caducadas</span>
              <Toggle checked={showFinished} onChange={setShowFinished} />
            </label>
          </div>
        </div>

        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
        {view?.reason ? <p className="mt-3 text-sm text-[#8a5a12]">{view.reason}</p> : null}
        {view?.notices.map((notice) => (
          <p key={notice} className="mt-1 text-xs text-[#8a5a12]">{notice}</p>
        ))}

        <div className="mt-3 overflow-hidden rounded-lg border border-[#e6e8ee]">
          <table className="w-full text-left text-[13px]">
            <thead className="bg-[#f7f8fa] text-[11px] font-semibold uppercase tracking-wide text-[#6d7585]">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Promo</th>
                {creatorId === "all" ? <th className="px-3 py-2.5 font-semibold">Creadora</th> : null}
                <th className="px-3 py-2.5 font-semibold">Reclamos</th>
                <th className="px-3 py-2.5 font-semibold">Ingresos</th>
                <th className="px-4 py-2.5 text-right font-semibold">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {busy && !view ? (
                <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-[#6d7585]"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Leyendo OnlyFans…</td></tr>
              ) : null}
              {!busy && view && filtered.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-[#6d7585]">{view.reason ?? "No hay campañas en esta vista."}</td></tr>
              ) : null}
              {filtered.map((row) => (
                <tr key={`${row.creatorId}-${row.promo.id}`} className="border-t border-[#eef0f4]">
                  <td className="px-4 py-3 align-top">
                    <p className="font-medium leading-5">{row.promo.message || "Sin mensaje"}</p>
                    <p className="mt-0.5 text-[#3b6cff]">{promoTypeLabel(row.promo)}</p>
                    <p className="mt-0.5 text-[11px] text-[#6d7585]">
                      {formatPromoDateOnly(row.promo.createdAt)}
                      {audienceLabel(row.promo.audience) ? `  |  para ${audienceLabel(row.promo.audience)}` : ""}
                      {row.promo.isFinished ? "  ·  caducada" : ""}
                    </p>
                  </td>
                  {creatorId === "all" ? <td className="px-3 py-3 align-top text-[#3c4a6b]">{row.creatorName}</td> : null}
                  <td className="px-3 py-3 align-top tabular-nums">{claimsLabel(row.promo.claimsCount, row.promo.subscribeCounts)}</td>
                  <td className="px-3 py-3 align-top tabular-nums">
                    {revenueLabel({
                      revenue: row.revenue,
                      fans: row.fansWithSpend,
                      canSee: view?.canSeeRevenue ?? false,
                      loaded: row.claimersLoaded,
                      partial: row.partialRevenue,
                    })}
                  </td>
                  <td className="px-4 py-3 align-top">
                    <div className="flex justify-end gap-3 text-[13px] font-semibold">
                      <button type="button" className="text-[#3b6cff] hover:underline" onClick={() => void openDetails(row)} disabled={detailsBusy}>Detalles</button>
                      {!row.promo.isFinished ? (
                        <button type="button" className="text-[#c0352b] hover:underline" onClick={() => void deactivate(row)}>Desactivar</button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#6d7585]">
          <p>Datos actualizados el {view ? formatPromoDate(view.updatedAt) : "—"} (Europe/Madrid)</p>
          <div className="flex items-center gap-2">
            {!includeRevenue && view && view.rows.length > 0 && view.canSeeRevenue ? (
              <button type="button" className="font-semibold text-[#3b6cff] hover:underline" onClick={() => void load({ offset: 0, revenue: true })}>
                Cargar ingresos reales
              </button>
            ) : null}
            <span>Total: {filtered.length}{view?.hasMore ? "+" : ""}</span>
            <Button type="button" variant="ghost" disabled={busy || !view || (view.nextOffset <= 0)} onClick={() => void load({ offset: 0, revenue: includeRevenue })} className="h-8 px-3 text-xs">Primera</Button>
            <Button type="button" variant="ghost" disabled={busy || !view?.hasMore} onClick={() => void load({ offset: view?.nextOffset ?? 0, revenue: includeRevenue })} className="h-8 px-3 text-xs">Siguiente</Button>
          </div>
        </div>
      </main>

      {creating && oneCreator ? (
        <CreatePromoModal
          creatorId={creatorId}
          defaultExpireDays={view?.settings.offerExpireDays ?? 0}
          sendEnabled={view?.sendEnabled === true}
          sendReason={view?.sendReason ?? "Envío real desactivado"}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void load({ offset: 0, revenue: includeRevenue });
          }}
        />
      ) : null}
      {details ? <DetailsModal details={details} onClose={() => setDetails(null)} /> : null}
    </div>
  );
}

function SettingCard({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-[#e6e8ee] bg-white p-3 shadow-[0_8px_24px_-20px_rgba(15,23,42,0.4)]">
      <h3 className="text-[13px] font-semibold">{title}</h3>
      <p className="mt-1 text-[11px] leading-4 text-[#6d7585]">{hint}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Toggle({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 rounded-full transition-colors disabled:opacity-40 ${checked ? "bg-[#3b6cff]" : "bg-[#d5d9e1]"}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow ${checked ? "right-0.5" : "left-0.5"}`} />
    </button>
  );
}

function CreatePromoModal({
  creatorId,
  defaultExpireDays,
  sendEnabled,
  sendReason,
  onClose,
  onCreated,
}: {
  creatorId: string;
  defaultExpireDays: number;
  sendEnabled: boolean;
  sendReason: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [kind, setKind] = useState<PromoCreateInput["kind"]>("discount");
  const [audience, setAudience] = useState<PromoCreateInput["audience"]>("new");
  const [discountPercent, setDiscountPercent] = useState(50);
  const [subscribeDays, setSubscribeDays] = useState(30);
  const [freeTrialDays, setFreeTrialDays] = useState(7);
  const [offerLimit, setOfferLimit] = useState(0);
  const [expirationDays, setExpirationDays] = useState(defaultExpireDays);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!sendEnabled) {
      toast.error(sendReason);
      return;
    }
    setBusy(true);
    try {
      const result = await createProfilePromotion({
        data: {
          creatorId,
          create: {
            audience,
            kind,
            discountPercent: kind === "free_trial" ? 100 : discountPercent,
            subscribeDays: kind === "free_trial" ? freeTrialDays : subscribeDays,
            freeTrialDays: kind === "free_trial" ? freeTrialDays : undefined,
            offerLimit,
            expirationDays,
            message,
          },
        },
      });
      if (!result.ok) {
        toast.error(result.reason || "No se ha podido crear");
        return;
      }
      toast.success(result.created.length > 1 ? "OnlyFans ha creado dos promociones (nuevos y caducados)." : "Promoción creada");
      onCreated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se ha podido crear");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Crear promoción" onClose={onClose}>
      <div className="grid gap-3">
        <label className="text-xs font-semibold text-[#3c4a6b]">
          Tipo
          <Select className="mt-1 w-full" value={kind} onChange={(event) => setKind(event.target.value as PromoCreateInput["kind"])}>
            <option value="discount">Descuento (%)</option>
            <option value="free_trial">Prueba gratis (días)</option>
          </Select>
        </label>
        {kind === "discount" ? (
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-[#3c4a6b]">
              Descuento
              <Select className="mt-1 w-full" value={discountPercent} onChange={(event) => setDiscountPercent(Number(event.target.value))}>
                {DISCOUNT_PERCENTS.map((value) => (
                  <option key={value} value={value}>{value}%</option>
                ))}
              </Select>
            </label>
            <label className="text-xs font-semibold text-[#3c4a6b]">
              Duración
              <Select className="mt-1 w-full" value={subscribeDays} onChange={(event) => setSubscribeDays(Number(event.target.value))}>
                {durationOptions().map((option) => (
                  <option key={option.days} value={option.days}>{option.label}</option>
                ))}
              </Select>
            </label>
          </div>
        ) : (
          <label className="text-xs font-semibold text-[#3c4a6b]">
            Días de prueba
            <Select className="mt-1 w-full" value={freeTrialDays} onChange={(event) => setFreeTrialDays(Number(event.target.value))}>
              {durationOptions().map((option) => (
                <option key={option.days} value={option.days}>{option.label}</option>
              ))}
            </Select>
          </label>
        )}
        <label className="text-xs font-semibold text-[#3c4a6b]">
          Destinatarios
          <Select className="mt-1 w-full" value={audience} onChange={(event) => setAudience(event.target.value as PromoCreateInput["audience"])}>
            <option value="new">Nuevos suscriptores</option>
            <option value="expired">Suscriptores caducados</option>
            <option value="new_and_expired">Nuevos y caducados (OnlyFans crea dos promociones)</option>
          </Select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs font-semibold text-[#3c4a6b]">
            Límite de reclamos
            <Field type="number" min={0} max={100} className="mt-1" value={offerLimit} onChange={(event) => setOfferLimit(Number(event.target.value))} />
            <span className="mt-1 block font-normal text-[#6d7585]">0 = ilimitado (∞)</span>
          </label>
          <label className="text-xs font-semibold text-[#3c4a6b]">
            Caducidad de la oferta
            <Select className="mt-1 w-full" value={expirationDays} onChange={(event) => setExpirationDays(Number(event.target.value))}>
              {offerExpiryOptions().map((option) => (
                <option key={option.days} value={option.days}>{option.label}</option>
              ))}
            </Select>
          </label>
        </div>
        <label className="text-xs font-semibold text-[#3c4a6b]">
          Mensaje
          <textarea
            maxLength={500}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            rows={3}
            className="mt-1 w-full rounded-md border border-[#e6e8ee] px-3 py-2 text-sm outline-none focus:border-[#3b6cff]"
            placeholder="Texto que verá el fan en OnlyFans"
          />
          <span className="mt-1 block font-normal text-[#6d7585]">{message.length}/500</span>
        </label>
        {!sendEnabled ? <p className="text-xs text-[#8a5a12]">{sendReason}. El formulario está listo; no se enviará a OnlyFans.</p> : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="button" disabled={busy || !sendEnabled} onClick={() => void submit()} className="bg-[#3b6cff] hover:bg-[#2f5ae6]">
            {busy ? "Creando…" : sendEnabled ? "Crear en OnlyFans" : "Envío real desactivado"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DetailsModal({ details, onClose }: { details: PromoDetailsView; onClose: () => void }) {
  return (
    <Modal title="Detalles de la promoción" onClose={onClose}>
      <PromoSummary promo={details.promo} />
      <p className="mt-3 text-sm text-[#3c4a6b]">
        Ingresos: {details.canSeeRevenue ? (details.revenue != null ? `${formatPromoMoney(details.revenue)} de ${details.claimers.length} fan${details.claimers.length === 1 ? "" : "s"}${details.partial ? " (lectura parcial)" : ""}` : "Sin datos") : "Sin permiso"}
      </p>
      {details.reason ? <p className="mt-2 text-xs text-[#8a5a12]">{details.reason}</p> : null}
      <div className="mt-3 max-h-80 overflow-auto rounded-md border border-[#e6e8ee]">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#f7f8fa] text-[10px] uppercase tracking-wide text-[#6d7585]">
            <tr>
              <th className="px-3 py-2">Fan</th>
              <th className="px-3 py-2">Precio</th>
              <th className="px-3 py-2">Gasto</th>
              <th className="px-3 py-2">Alta</th>
            </tr>
          </thead>
          <tbody>
            {details.claimers.length === 0 ? (
              <tr><td colSpan={4} className="px-3 py-6 text-center text-[#6d7585]">Sin reclamos leídos.</td></tr>
            ) : details.claimers.map((fan) => (
              <tr key={fan.fanKey} className="border-t border-[#eef0f4]">
                <td className="px-3 py-2">
                  <p className="font-medium">{fan.name || fan.handle || fan.fanKey}</p>
                  {fan.handle ? <p className="text-[#6d7585]">@{fan.handle}</p> : null}
                </td>
                <td className="px-3 py-2 tabular-nums">{formatPromoMoney(fan.price) ?? "Sin datos"}</td>
                <td className="px-3 py-2 tabular-nums">{details.canSeeRevenue ? (formatPromoMoney(fan.totalSpend) ?? "Sin datos") : "Sin permiso"}</td>
                <td className="px-3 py-2">{formatPromoDateOnly(fan.subscribedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function PromoSummary({ promo }: { promo: OfPromotion }) {
  return (
    <div className="rounded-md bg-[#f7f8fa] px-3 py-2 text-sm">
      <p className="font-medium">{promo.message || "Sin mensaje"}</p>
      <p className="text-[#3b6cff]">{promoTypeLabel(promo)}</p>
      <p className="text-xs text-[#6d7585]">
        {formatPromoDateOnly(promo.createdAt)}
        {audienceLabel(promo.audience) ? `  |  para ${audienceLabel(promo.audience)}` : ""}
        {` · ${claimsLabel(promo.claimsCount, promo.subscribeCounts)} reclamos`}
      </p>
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#1d2433]/40 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-auto rounded-xl bg-white p-5 shadow-[0_24px_60px_-24px_rgba(15,23,42,0.5)]">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="font-display text-base font-semibold">{title}</h3>
          <button type="button" aria-label="Cerrar" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-md text-[#6d7585] hover:bg-[#f7f8fa]">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
