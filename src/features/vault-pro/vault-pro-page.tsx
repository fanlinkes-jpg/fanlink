import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  Clock3,
  FolderPlus,
  GraduationCap,
  Image as ImageIcon,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  MoreHorizontal,
  Music,
  Plus,
  RefreshCw,
  Search,
  Send,
  Tag,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { CreatorMark } from "@/components/creator-mark";
import { SfwMedia } from "@/components/sfw-media";
import { VaultPlayback } from "@/features/vault-browser";
import { FolderChips, FolderGrid, type FolderTile } from "@/features/vault-folder-grid";
import { fileCountLabel, firstCoverId } from "@/lib/vault-folder-tile";
import { useOverlayEscape } from "@/lib/overlay-escape";
import { AddContentDialog } from "@/features/vault-pro/add-content-dialog";
import { vaultMediaSrc, VAULT_THUMB_MISSING } from "@/lib/chat-media";
import { useCrm } from "@/lib/crm";
import { queryVaultMirror } from "@/lib/of-sessions";
import { useCreatorSessions } from "@/lib/use-creator-sessions";
import { readVaultProGate, readVaultProStats, writeVaultPro, type VaultProGate, type VaultProStats } from "@/lib/vault-pro-api";
import {
  categoryRows,
  checkCategoryName,
  countLabel,
  durationLabel,
  ITEM_SORTS,
  kindCounts,
  matchesTag,
  moneyLabel,
  pctLabel,
  sortItems,
  toggleSelection,
  unlockPct,
  type CategorySort,
  type ItemSort,
  type ProList,
  type ProListRow,
  type VaultStat,
} from "@/lib/vault-pro";

export const BRAND = "#3b6cff";

type Card = {
  id: string;
  title: string;
  kind: "foto" | "video" | "audio" | "gif" | null;
  seconds: number | null;
  tags: string[];
  dateLabel?: string | null;
  priceLabel?: string | null;
  listIds?: string[];
  listId?: string | null;
  blocked?: boolean;
};

type Payload = {
  items?: Card[];
  lists?: Array<Omit<ProList, "covers"> & { parentId?: string | null; covers?: Array<{ id: string; kind: string | null }> }>;
  notice?: string | null;
};

const KINDS: Array<{ id: "" | "foto" | "video" | "gif" | "audio"; label: string }> = [
  { id: "", label: "Todo" },
  { id: "foto", label: "Foto" },
  { id: "video", label: "Vídeo" },
  { id: "gif", label: "GIF" },
  { id: "audio", label: "Audio" },
];

const PAGE = 48;

function baseQuery(input: { text: string; kind: string; folderId: string | null }) {
  return {
    text: input.text,
    kinds: input.kind ? [input.kind] : [],
    minSeconds: null,
    maxSeconds: null,
    uploadedFrom: null,
    uploadedTo: null,
    list: null,
    folderId: input.folderId,
    scope: input.folderId ? "carpeta" : "todas",
    couples: [],
    offer: "todas",
    minPriceCents: null,
    maxPriceCents: null,
    sent: "cualquiera",
    bought: "cualquiera",
    bestSeller: false,
    minBuyRate: null,
    sort: "fecha",
    themes: [],
  };
}

export function VaultProPage() {
  const creators = useCrm((s) => s.creators);
  const creatorId = useCrm((s) => s.creatorId);
  const setCreator = useCrm((s) => s.setCreator);
  const options = creators.filter((creator) => creator.id && creator.id !== "all");
  const current = options.find((creator) => creator.id === creatorId) ?? options[0] ?? null;

  if (!current) {
    return (
      <div className="p-6">
        <div className="rounded-2xl border border-[#e7eaf0] bg-white p-10 text-center text-sm text-[#6b7385]">Sin creadoras conectadas. Conecta una cuenta para ver su bóveda.</div>
      </div>
    );
  }
  return <VaultProScreen key={current.id} creator={current} creators={options} onCreator={setCreator} />;
}

function VaultProScreen({
  creator,
  creators,
  onCreator,
}: {
  creator: { id: string; name: string; hue: number; handle?: string };
  creators: Array<{ id: string; name: string; hue: number; handle?: string }>;
  onCreator: (id: string) => void;
}) {
  const creatorId = creator.id;
  const { sessions } = useCreatorSessions();
  const avatars = useMemo(() => Object.fromEntries(sessions.map((session) => [session.creatorId, session.avatarUrl])), [sessions]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [searchMode, setSearchMode] = useState<"texto" | "etiqueta">("texto");
  const [text, setText] = useState("");
  const [debounced, setDebounced] = useState("");
  const [kind, setKind] = useState<"" | "foto" | "video" | "gif" | "audio">("");
  const [sort, setSort] = useState<ItemSort>("recientes");
  const [view, setView] = useState<"cuadricula" | "lista">("cuadricula");
  const [items, setItems] = useState<Card[]>([]);
  const [allItems, setAllItems] = useState<Card[]>([]);
  const [lists, setLists] = useState<ProList[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState<VaultProStats | null>(null);
  const [gate, setGate] = useState<VaultProGate | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [preview, setPreview] = useState<Card | null>(null);
  const [adding, setAdding] = useState<null | { mode: "subir" } | { mode: "boveda"; items: Card[] }>(null);
  const [reload, setReload] = useState(0);
  /** Móvil: primero la cuadrícula de carpetas; al tocar una se ven sus medios con chips arriba. */
  const [mobileView, setMobileView] = useState<"carpetas" | "medios">("carpetas");
  const sentinel = useRef<HTMLDivElement | null>(null);
  const pageTop = useRef<HTMLDivElement | null>(null);
  const mediaTop = useRef<HTMLElement | null>(null);
  const seenView = useRef(mobileView);

  useEffect(() => {
    const handle = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(handle);
  }, [text]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void queryVaultMirror({
      data: {
        creatorId,
        fanKey: null,
        remember: false,
        listText: "",
        query: baseQuery({ text: searchMode === "texto" ? debounced : "", kind, folderId }),
      },
    }).then((payload) => {
      if (!alive) return;
      const view = payload as Payload;
      setItems(view.items ?? []);
      setLists((view.lists ?? []).map((list) => ({ id: String(list.id), name: list.name, photos: list.photos ?? null, videos: list.videos ?? null, gifs: list.gifs ?? null, audios: list.audios ?? null, covers: list.covers ?? [] })));
      setNotice(view.notice && view.notice !== "Sin datos" ? view.notice : null);
      if (!folderId && !debounced && !kind) setAllItems(view.items ?? []);
    }).catch(() => {
      if (!alive) return;
      setItems([]);
      setNotice("No se ha podido leer la bóveda.");
    }).finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [creatorId, folderId, debounced, kind, searchMode, reload]);

  useEffect(() => {
    let alive = true;
    void readVaultProStats({ data: { creatorId } }).then((value) => {
      if (alive) setStats(value);
    }).catch(() => {
      if (alive) setStats(null);
    });
    void readVaultProGate({ data: { creatorId } }).then((value) => {
      if (alive) setGate(value);
    }).catch(() => {
      if (alive) setGate(null);
    });
    return () => {
      alive = false;
    };
  }, [creatorId, reload]);

  useEffect(() => {
    setShown(PAGE);
  }, [folderId, debounced, kind, sort, searchMode]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((value) => value + PAGE);
    }, { rootMargin: "600px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [items.length, view]);

  const itemStats = useMemo(() => new Map<string, VaultStat>((stats?.items ?? []).map((row) => [row.itemId, row])), [stats]);
  const listStats = useMemo(() => new Map<string, VaultStat>((stats?.lists ?? []).map((row) => [row.listId, row])), [stats]);
  const visible = useMemo(() => {
    const filtered = searchMode === "etiqueta" ? items.filter((item) => matchesTag(item, debounced)) : items;
    return sortItems(filtered, sort, itemStats);
  }, [items, searchMode, debounced, sort, itemStats]);

  const openList = lists.find((list) => list.id === folderId) ?? null;
  const allList = lists.find((list) => list.id === "all") ?? null;
  const ownCounts = kindCounts(allItems.length > 0 ? allItems : items);
  const allCounts = allList && [allList.photos, allList.videos, allList.gifs, allList.audios].some((value) => value != null)
    ? { photos: allList.photos ?? 0, videos: allList.videos ?? 0, gifs: allList.gifs ?? 0, audios: allList.audios ?? 0 }
    : ownCounts;
  const headerStat: VaultStat | null = folderId ? (listStats.get(folderId) ?? null) : (stats?.total ?? null);
  const customLists = lists.filter((list) => list.id !== "all" && !categoryRows([list], new Map(), { search: "", sort: "nombre" }).system.length);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // La ruta de la bóveda lee una página de OnlyFans (firmada, por el proxy de la cuenta) y devuelve el espejo.
      await fetch("/api/vault-query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ creatorId, fanKey: null, remember: false, listText: "", query: baseQuery({ text: "", kind: "", folderId }) }),
      });
    } catch {
      // El espejo se vuelve a pintar igual.
    } finally {
      setRefreshing(false);
      setReload((value) => value + 1);
    }
  }, [creatorId, folderId]);

  const write = useCallback(async (action: Record<string, unknown>, done: string): Promise<boolean> => {
    try {
      const result = await writeVaultPro({ data: { creatorId, action } });
      if (!result.ok) {
        toast.error(result.reason ?? "No se hizo", { description: "No se ha tocado OnlyFans." });
        return false;
      }
      toast.success(done);
      setReload((value) => value + 1);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se hizo");
      return false;
    }
  }, [creatorId]);

  const mobileGrid = mobileView === "carpetas";
  // Móvil: al cambiar entre cuadrícula y medios, la pantalla se coloca arriba de lo nuevo (chips o carpetas).
  useEffect(() => {
    if (seenView.current === mobileView) return;
    seenView.current = mobileView;
    if (typeof window === "undefined" || !window.matchMedia("(max-width: 767px)").matches) return;
    (mobileView === "medios" ? mediaTop.current : pageTop.current)?.scrollIntoView({ block: "start" });
  }, [mobileView]);
  const allLabel = allList ? fileCountLabel([allList.photos, allList.videos, allList.gifs, allList.audios]) : null;
  const allCoverId = firstCoverId((allItems.length > 0 ? allItems : items).map((item) => ({ id: item.id, kind: item.kind })));
  const chipTiles = (() => {
    const rows = categoryRows(lists, listStats, { search: "", sort: "nombre" });
    return buildTiles(creatorId, [...rows.system, ...rows.custom], allLabel, allCoverId);
  })();

  const pickedCards = picked.map((id) => items.find((item) => item.id === id) ?? allItems.find((item) => item.id === id)).filter((item): item is Card => Boolean(item));

  return (
    <div ref={pageTop} className="flex min-h-[calc(100dvh-140px)] flex-col bg-[#f6f7fb] text-[#141a2a]">
      <header className="flex flex-wrap items-center gap-3 border-b border-[#e7eaf0] bg-white px-4 py-3 md:px-6">
        <h2 className="font-display text-xl font-semibold tracking-tight">Vault Pro</h2>
        <CreatorPicker creator={creator} creators={creators} avatars={avatars} onCreator={onCreator} />
        <GateChip gate={gate} />
        <div className="ml-auto flex items-center gap-2">
          <LearnButton />
          <button
            type="button"
            onClick={() => setAdding({ mode: "subir" })}
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white shadow-[0_6px_16px_-6px_rgba(59,108,255,0.7)] transition hover:brightness-110"
            style={{ background: BRAND }}
          >
            <Plus className="h-4 w-4" /> Añadir contenido
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <CategoryColumn
          creatorId={creatorId}
          lists={lists}
          listStats={listStats}
          total={stats?.total ?? null}
          allCounts={allCounts}
          activeId={folderId}
          moneyHidden={stats?.moneyHidden ?? true}
          mobileGrid={mobileGrid}
          allLabel={allLabel}
          allCoverId={allCoverId}
          onOpen={(id, stay) => {
            setFolderId(id);
            setPicked([]);
            if (!stay) setMobileView("medios");
          }}
          onWrite={write}
        />

        <section ref={mediaTop} className={`${mobileGrid ? "max-md:hidden " : ""}flex min-w-0 flex-1 flex-col`}>
          {mobileGrid ? null : (
            <div className="sticky top-0 z-20 md:hidden">
              <FolderChips
                tiles={chipTiles}
                activeKey={folderId ?? "todo"}
                onOpen={(key) => { setFolderId(key === "todo" ? null : key); setPicked([]); }}
                onBack={() => setMobileView("carpetas")}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 border-b border-[#e7eaf0] bg-white px-4 py-2.5">
            <div className="flex h-9 max-md:h-11 min-w-0 flex-1 basis-full items-center rounded-full sm:min-w-[280px] sm:basis-auto border border-[#e3e7ef] bg-[#f8f9fc] pl-1 focus-within:border-[#3b6cff] focus-within:bg-white">
              <label className="relative">
                <span className="sr-only">Buscar en</span>
                <select
                  value={searchMode}
                  onChange={(event) => setSearchMode(event.target.value as "texto" | "etiqueta")}
                  className="h-7 appearance-none rounded-full bg-white pl-3 pr-7 text-xs font-semibold text-[#3a4256] shadow-sm outline-none"
                >
                  <option value="texto">Texto</option>
                  <option value="etiqueta">Etiqueta</option>
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 top-1.5 h-4 w-4 text-[#8a93a6]" />
              </label>
              <Search className="ml-2 h-4 w-4 text-[#8a93a6]" />
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={searchMode === "texto" ? "Buscar por texto del PPV, título o descripción" : "Buscar por etiqueta"}
                className="h-full min-w-0 flex-1 bg-transparent px-2 text-sm outline-none placeholder:text-[#9aa2b3]"
              />
              {text ? (
                <button type="button" aria-label="Borrar búsqueda" onClick={() => setText("")} className="mr-2 rounded-full p-1 text-[#8a93a6] hover:bg-[#eef1f7]"><X className="h-3.5 w-3.5" /></button>
              ) : null}
            </div>
            <label className="relative">
              <span className="sr-only">Orden</span>
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value as ItemSort)}
                className="h-9 appearance-none rounded-full border border-[#e3e7ef] bg-white pl-3 pr-8 text-sm font-medium outline-none focus:border-[#3b6cff] max-md:h-11"
              >
                {ITEM_SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 h-4 w-4 text-[#8a93a6]" />
            </label>
            <div className="flex items-center gap-1">
              {KINDS.map((option) => (
                <button
                  key={option.id || "todo"}
                  type="button"
                  onClick={() => setKind(option.id)}
                  className={`h-8 rounded-full px-3.5 text-sm transition max-md:h-11 ${kind === option.id ? "font-semibold text-white" : "bg-[#f1f3f8] text-[#3a4256] hover:bg-[#e8ecf4]"}`}
                  style={kind === option.id ? { background: BRAND } : undefined}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              <button type="button" aria-label="Refrescar" title="Refrescar desde OnlyFans" onClick={() => void refresh()} className="grid h-9 w-9 max-md:h-11 max-md:w-11 place-items-center rounded-full text-[#4a5265] hover:bg-[#f1f3f8]">
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
              </button>
              <div className="flex rounded-full bg-[#f1f3f8] p-0.5">
                <button type="button" aria-label="Cuadrícula" aria-pressed={view === "cuadricula"} onClick={() => setView("cuadricula")} className={`grid h-8 w-8 max-md:h-10 max-md:w-11 place-items-center rounded-full ${view === "cuadricula" ? "bg-white text-[#141a2a] shadow-sm" : "text-[#7a8397]"}`}><LayoutGrid className="h-4 w-4" /></button>
                <button type="button" aria-label="Lista" aria-pressed={view === "lista"} onClick={() => setView("lista")} className={`grid h-8 w-8 max-md:h-10 max-md:w-11 place-items-center rounded-full ${view === "lista" ? "bg-white text-[#141a2a] shadow-sm" : "text-[#7a8397]"}`}><ListIcon className="h-4 w-4" /></button>
              </div>
            </div>
          </div>

          <SummaryStrip
            title={openList ? (categoryRows([openList], new Map(), { search: "", sort: "nombre" }).system[0]?.label ?? openList.name) : "Todo el contenido"}
            count={visible.length}
            stat={headerStat}
            moneyHidden={stats?.moneyHidden ?? true}
            loading={loading}
          />

          {notice ? <p className="mx-4 mt-3 rounded-lg border border-[#f3e2b8] bg-[#fff9ec] px-3 py-2 text-xs text-[#8a5a12]">{notice}</p> : null}

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-28 pt-3">
            {loading && items.length === 0 ? (
              <SkeletonGrid />
            ) : visible.length === 0 ? (
              <EmptyState onAdd={() => setAdding({ mode: "subir" })} filtered={Boolean(debounced || kind || folderId)} />
            ) : view === "cuadricula" ? (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                {visible.slice(0, shown).map((item) => (
                  <MediaCard
                    key={item.id}
                    creatorId={creatorId}
                    item={item}
                    stat={itemStats.get(item.id) ?? null}
                    moneyHidden={stats?.moneyHidden ?? true}
                    selected={picked.includes(item.id)}
                    order={picked.indexOf(item.id) + 1}
                    onToggle={() => setPicked((value) => toggleSelection(value, item.id))}
                    onOpen={() => setPreview(item)}
                  />
                ))}
              </div>
            ) : (
              <MediaTable
                creatorId={creatorId}
                items={visible.slice(0, shown)}
                stats={itemStats}
                moneyHidden={stats?.moneyHidden ?? true}
                picked={picked}
                onToggle={(id) => setPicked((value) => toggleSelection(value, id))}
                onOpen={setPreview}
              />
            )}
            {visible.length > shown ? <div ref={sentinel} className="h-10" /> : null}
          </div>
        </section>
      </div>

      {picked.length > 0 ? (
        <SelectionBar
          count={picked.length}
          lists={customLists}
          onClear={() => setPicked([])}
          onSelectAll={() => setPicked(visible.map((item) => item.id))}
          allSelected={picked.length === visible.length}
          onMove={async (listId) => {
            const ok = await write({ kind: "meter-en-lista", listId, mediaIds: picked }, `${picked.length} ${picked.length === 1 ? "medio añadido" : "medios añadidos"} a la categoría`);
            if (ok) setPicked([]);
          }}
          onCreateAndMove={async (name) => {
            const check = checkCategoryName(name, lists.map((list) => list.name));
            if (!check.ok) {
              toast.error(check.reason);
              return;
            }
            const result = await writeVaultPro({ data: { creatorId, action: { kind: "crear-lista", name: check.name } } }).catch(() => null);
            if (!result?.ok || !result.listId) {
              toast.error(result?.reason ?? "No se creó la categoría", { description: "No se ha tocado OnlyFans." });
              return;
            }
            const ok = await write({ kind: "meter-en-lista", listId: result.listId, mediaIds: picked }, `Categoría «${check.name}» creada con ${picked.length} medios`);
            if (ok) setPicked([]);
          }}
          onDelete={async () => {
            const ok = await write({ kind: "borrar-medios", mediaIds: picked }, `${picked.length} ${picked.length === 1 ? "medio borrado" : "medios borrados"} de la bóveda`);
            if (ok) setPicked([]);
          }}
          onSend={() => setAdding({ mode: "boveda", items: pickedCards })}
        />
      ) : null}

      {preview ? <PreviewModal creatorId={creatorId} item={preview} stat={itemStats.get(preview.id) ?? null} moneyHidden={stats?.moneyHidden ?? true} onClose={() => setPreview(null)} /> : null}

      {adding ? (
        <AddContentDialog
          creator={{ id: creatorId, name: creator.name, hue: creator.hue, avatarUrl: avatars[creatorId] ?? null }}
          gate={gate}
          vaultItems={adding.mode === "boveda" ? adding.items.map((item) => ({ id: item.id, title: item.title, kind: item.kind, seconds: item.seconds })) : []}
          onClose={(changed) => {
            setAdding(null);
            if (changed) {
              setPicked([]);
              setReload((value) => value + 1);
            }
          }}
        />
      ) : null}
    </div>
  );
}

function CreatorPicker({
  creator,
  creators,
  avatars,
  onCreator,
}: {
  creator: { id: string; name: string; hue: number; handle?: string };
  creators: Array<{ id: string; name: string; hue: number; handle?: string }>;
  avatars: Record<string, string | null>;
  onCreator: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-9 items-center gap-2 rounded-full border border-[#e3e7ef] bg-white pl-1 pr-3 text-sm font-medium hover:border-[#c9d3ea]"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={avatars[creator.id] ?? null} size="md" />
        <span className="max-w-[180px] truncate">{creator.name}</span>
        <ChevronDown className="h-4 w-4 text-[#8a93a6]" />
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Cerrar" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
          <ul role="listbox" className="absolute left-0 top-11 z-40 max-h-80 w-64 overflow-y-auto rounded-xl border border-[#e7eaf0] bg-white p-1 shadow-xl">
            {creators.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={item.id === creator.id}
                  onClick={() => {
                    onCreator(item.id);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${item.id === creator.id ? "bg-[#eef3ff] font-semibold" : "hover:bg-[#f5f7fb]"}`}
                >
                  <CreatorMark name={item.name} hue={item.hue} avatarUrl={avatars[item.id] ?? null} size="md" />
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {item.id === creator.id ? <Check className="h-4 w-4" style={{ color: BRAND }} /> : null}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function GateChip({ gate }: { gate: VaultProGate | null }) {
  if (!gate) return null;
  if (gate.realSend) {
    return <span className="inline-flex items-center gap-1.5 rounded-full bg-[#e9f8ef] px-2.5 py-1 text-[11px] font-semibold text-[#17804a]"><span className="h-1.5 w-1.5 rounded-full bg-[#22a35d]" />Envío real activo</span>;
  }
  return (
    <span title="Subir, mover, borrar y enviar no tocan OnlyFans hasta que la dueña active el envío." className="inline-flex items-center gap-1.5 rounded-full bg-[#fff4e0] px-2.5 py-1 text-[11px] font-semibold text-[#9a5b00]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#f0a020]" />{gate.reason ?? "Envío real desactivado"}
    </span>
  );
}

function LearnButton() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpen((value) => !value)} className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-[#3a4256] hover:bg-[#f1f3f8]">
        <GraduationCap className="h-4 w-4" /> Aprender
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Cerrar" className="fixed inset-0 z-30 cursor-default" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-11 z-40 w-[340px] rounded-2xl border border-[#e7eaf0] bg-white p-4 text-sm shadow-2xl">
            <p className="font-semibold">Cómo funciona Vault Pro</p>
            <ol className="mt-3 space-y-2.5 text-[13px] text-[#4a5265]">
              <li><b className="text-[#141a2a]">1. Vincula un fan.</b> Búscalo por usuario entre los fans de la creadora.</li>
              <li><b className="text-[#141a2a]">2. Elige el contenido.</b> Arrastra fotos, vídeos, GIF o audios. Se comprueban tipo, tamaño y dimensiones.</li>
              <li><b className="text-[#141a2a]">3. Edita y envía.</b> Etiqueta a quien sale, pon texto y precio, y reparte el contenido en uno o varios mensajes.</li>
            </ol>
            <p className="mt-3 text-[12px] text-[#6b7385]">Cada medio muestra veces enviado, % de desbloqueo y dinero generado con los datos reales de OnlyFans y de los chats. Si no hay dato, pone «Sin datos».</p>
          </div>
        </>
      ) : null}
    </div>
  );
}

function SummaryStrip({ title, count, stat, moneyHidden, loading }: { title: string; count: number; stat: VaultStat | null; moneyHidden: boolean; loading: boolean }) {
  const cells = [
    { label: "Medios", value: loading ? "…" : countLabel(count) },
    { label: "Veces enviado", value: countLabel(stat?.sent) },
    { label: "% desbloqueo", value: pctLabel(unlockPct(stat)) },
    { label: "Dinero generado", value: moneyHidden ? "Solo la dueña" : moneyLabel(stat?.earnedCents) },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-[#e7eaf0] bg-white px-4 py-2.5">
      <p className="min-w-0 truncate text-sm font-semibold">{title}</p>
      {cells.map((cell) => (
        <div key={cell.label} className="flex items-baseline gap-1.5">
          <span className="text-[11px] uppercase tracking-wide text-[#8a93a6]">{cell.label}</span>
          <span className={`text-sm font-semibold tabular-nums ${cell.value === "Sin datos" || cell.value === "Solo la dueña" ? "text-[#a0a7b6]" : ""}`}>{cell.value}</span>
        </div>
      ))}
    </div>
  );
}

function CategoryColumn({
  creatorId,
  lists,
  listStats,
  total,
  allCounts,
  activeId,
  moneyHidden,
  mobileGrid,
  allLabel,
  allCoverId,
  onOpen,
  onWrite,
}: {
  creatorId: string;
  lists: ProList[];
  listStats: ReadonlyMap<string, VaultStat>;
  total: VaultStat | null;
  allCounts: { photos: number; videos: number; gifs: number; audios: number };
  activeId: string | null;
  moneyHidden: boolean;
  mobileGrid: boolean;
  allLabel: string | null;
  allCoverId: string | null;
  onOpen: (id: string | null, stay?: boolean) => void;
  onWrite: (action: Record<string, unknown>, done: string) => Promise<boolean>;
}) {
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CategorySort>("nombre");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = categoryRows(lists, listStats, { search, sort });
  // Móvil: las carpetas son la primera vista, en cuadrícula (con el menú de cada categoría propia).
  const tiles = buildTiles(creatorId, [...rows.system, ...rows.custom], allLabel, allCoverId, (row) => (
    <CategoryMenu row={row} lists={lists} onWrite={onWrite} onDeleted={() => { if (activeId === row.id) onOpen(null, true); }} />
  ));
  const choose = onOpen;
  const sorts: Array<{ id: CategorySort; label: string }> = [
    { id: "nombre", label: "Nombre" },
    { id: "enviados", label: "Más enviados" },
    { id: "ganado", label: "Más ganado" },
    { id: "medios", label: "Más medios" },
  ];
  const nextSort = () => setSort((value) => sorts[(sorts.findIndex((item) => item.id === value) + 1) % sorts.length]?.id ?? "nombre");

  async function create() {
    const check = checkCategoryName(name, lists.map((list) => list.name));
    if (!check.ok) {
      setError(check.reason);
      return;
    }
    setBusy(true);
    const ok = await onWrite({ kind: "crear-lista", name: check.name }, `Categoría «${check.name}» creada`);
    setBusy(false);
    if (ok) {
      setCreating(false);
      setName("");
      setError(null);
    }
  }

  return (
    <aside className={`${mobileGrid ? "" : "max-md:hidden "}flex w-full shrink-0 flex-col border-b border-[#e7eaf0] bg-white md:w-[300px] md:border-b-0 md:border-r`} data-creator={creatorId}>
      <div className="flex items-center gap-1 border-b border-[#eef0f5] px-4 py-2 md:py-3">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-[#3a4256]"><span className="md:hidden">Carpetas</span><span className="max-md:hidden">Predeterminado</span></p>
        <div className="ml-auto flex items-center">
          <button type="button" title={`Ordenar: ${sorts.find((item) => item.id === sort)?.label}`} aria-label="Ordenar categorías" onClick={nextSort} className="grid h-8 w-8 place-items-center rounded-full max-md:h-11 max-md:w-11 text-[#5a6377] hover:bg-[#f1f3f8]"><ArrowDownUp className="h-4 w-4" /></button>
          <button type="button" aria-label="Buscar categorías" aria-pressed={searching} onClick={() => setSearching((value) => !value)} className={`grid h-8 w-8 place-items-center rounded-full max-md:h-11 max-md:w-11 hover:bg-[#f1f3f8] ${searching ? "text-[#3b6cff]" : "text-[#5a6377]"}`}><Search className="h-4 w-4" /></button>
          <button type="button" aria-label="Crear categoría" onClick={() => setCreating(true)} className="grid h-8 w-8 place-items-center rounded-full text-white max-md:h-11 max-md:w-11" style={{ background: BRAND }}><Plus className="h-4 w-4" /></button>
        </div>
      </div>
      {searching ? (
        <div className="border-b border-[#eef0f5] px-3 py-2">
          <input autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar categorías" className="h-8 w-full rounded-full border border-[#e3e7ef] bg-[#f8f9fc] px-3 text-sm outline-none focus:border-[#3b6cff] focus:bg-white" />
        </div>
      ) : null}
      {sort !== "nombre" ? <p className="px-4 pt-2 text-[11px] text-[#8a93a6]">Orden: {sorts.find((item) => item.id === sort)?.label}</p> : null}
      {creating ? (
        <div className="m-3 rounded-xl border border-[#dfe6fb] bg-[#f7f9ff] p-3">
          <p className="text-[13px] font-semibold">Nueva categoría</p>
          <input
            autoFocus
            value={name}
            maxLength={64}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
              if (event.key === "Escape") setCreating(false);
            }}
            placeholder="Nombre (se crea como lista en OnlyFans)"
            className="mt-2 h-9 w-full rounded-lg border border-[#d6def2] bg-white px-3 text-sm outline-none focus:border-[#3b6cff]"
          />
          {error ? <p className="mt-1 text-xs text-[#c4314b]">{error}</p> : null}
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => { setCreating(false); setError(null); }} className="h-8 rounded-full px-3 text-sm text-[#4a5265] hover:bg-white">Cancelar</button>
            <button type="button" disabled={busy} onClick={() => void create()} className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-sm font-semibold text-white disabled:opacity-50" style={{ background: BRAND }}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />} Crear
            </button>
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto py-1 max-md:hidden">
        <CategoryRow
          label="Todo el contenido"
          counts={allCounts}
          stat={total}
          moneyHidden={moneyHidden}
          active={activeId == null}
          onClick={() => choose(null)}
        />
        {rows.system.map((row) => (
          <CategoryRow key={row.id} label={row.label} counts={countsOf(row)} stat={row.stat} moneyHidden={moneyHidden} active={activeId === row.id} onClick={() => choose(row.id)} />
        ))}
        <div className="mt-2 flex items-center gap-2 px-4 pb-1 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#8a93a6]">Mis categorías</p>
          <span className="text-[11px] text-[#a0a7b6]">{rows.custom.length}</span>
        </div>
        {rows.custom.length === 0 ? (
          <p className="px-4 py-2 text-xs text-[#8a93a6]">{search ? "Ninguna categoría coincide." : "Sin categorías propias. Crea una con «+»."}</p>
        ) : null}
        {rows.custom.map((row) => (
          <CategoryRow
            key={row.id}
            label={row.label}
            counts={countsOf(row)}
            stat={row.stat}
            moneyHidden={moneyHidden}
            active={activeId === row.id}
            onClick={() => choose(row.id)}
            menu={<CategoryMenu row={row} lists={lists} onWrite={onWrite} onDeleted={() => { if (activeId === row.id) onOpen(null); }} />}
          />
        ))}
      </div>
      {mobileGrid ? <FolderGrid tiles={tiles} onOpen={(key) => choose(key === "todo" ? null : key)} empty={search ? "Ninguna carpeta coincide." : null} /> : null}
    </aside>
  );
}

/** Tarjetas de carpeta (móvil): «Todo» primero y luego las listas; recuentos y portadas son los que ya da la API. */
function buildTiles(creatorId: string, rows: ProListRow[], allLabel: string | null, allCoverId: string | null, menuFor?: (row: ProListRow) => React.ReactNode): FolderTile[] {
  return [
    { key: "todo", name: "Todo", count: allLabel, coverSrc: allCoverId ? vaultMediaSrc(creatorId, allCoverId, "preview") : null },
    ...rows.map((row) => {
      const cover = firstCoverId(row.covers);
      return {
        key: row.id,
        name: row.label,
        count: fileCountLabel([row.photos, row.videos, row.gifs, row.audios]),
        coverSrc: cover ? vaultMediaSrc(creatorId, cover, "preview") : null,
        menu: !row.system && menuFor ? menuFor(row) : undefined,
      };
    }),
  ];
}

function countsOf(row: ProListRow): { photos: number; videos: number; gifs: number; audios: number } | null {
  if ([row.photos, row.videos, row.gifs, row.audios].every((value) => value == null)) return null;
  return { photos: row.photos ?? 0, videos: row.videos ?? 0, gifs: row.gifs ?? 0, audios: row.audios ?? 0 };
}

function CategoryRow({
  label,
  counts,
  stat,
  moneyHidden,
  active,
  onClick,
  menu,
}: {
  label: string;
  counts: { photos: number; videos: number; gifs: number; audios: number } | null;
  stat: VaultStat | null;
  moneyHidden: boolean;
  active: boolean;
  onClick: () => void;
  menu?: React.ReactNode;
}) {
  return (
    <div className={`group relative mx-2 rounded-xl ${active ? "bg-[#eef3ff]" : "hover:bg-[#f6f7fb]"}`}>
      {active ? <span className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full" style={{ background: BRAND }} /> : null}
      <button type="button" onClick={onClick} title={label} className="block w-full px-3 py-2.5 text-left">
        <span className={`block truncate pr-6 text-sm ${active ? "font-semibold text-[#1d3fbf]" : "font-medium"}`}>{label}</span>
        {counts ? (
        <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] tabular-nums text-[#6b7385]">
          {(
            <>
              <span className="inline-flex items-center gap-1"><ImageIcon className="h-3 w-3" />{counts.photos}</span>
              <span className="inline-flex items-center gap-1"><Video className="h-3 w-3" />{counts.videos}</span>
              <span className="inline-flex items-center gap-1"><Music className="h-3 w-3" />{counts.audios}</span>
              <span className="inline-flex items-center gap-1"><span className="text-[9px] font-bold">GIF</span>{counts.gifs}</span>
            </>
          )}
        </span>
        ) : null}
        {counts == null && (stat == null || (stat.sent == null && stat.earnedCents == null)) ? (
          <span className="mt-1 block text-[11px] text-[#a0a7b6]">Sin datos de OnlyFans todavía</span>
        ) : (
        <span className="mt-1 flex flex-wrap gap-x-2 text-[11px] tabular-nums text-[#8a93a6]">
          <span><b className="font-semibold text-[#4a5265]">{countLabel(stat?.sent)}</b> enviados</span>
          <span>·</span>
          <span><b className="font-semibold text-[#4a5265]">{pctLabel(unlockPct(stat))}</b> desbloq.</span>
          {moneyHidden ? null : (
            <>
              <span>·</span>
              <span><b className="font-semibold text-[#17804a]">{moneyLabel(stat?.earnedCents)}</b></span>
            </>
          )}
        </span>
        )}
      </button>
      {menu ? <div className="absolute right-1.5 top-2">{menu}</div> : null}
    </div>
  );
}

function CategoryMenu({ row, lists, onWrite, onDeleted }: { row: ProListRow; lists: ProList[]; onWrite: (action: Record<string, unknown>, done: string) => Promise<boolean>; onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"menu" | "renombrar" | "borrar">("menu");
  const [name, setName] = useState(row.name);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setOpen(false);
    setMode("menu");
    setError(null);
  };
  return (
    <div className="relative">
      <button type="button" aria-label={`Opciones de ${row.label}`} onClick={() => setOpen((value) => !value)} className="grid h-7 w-7 max-md:h-11 max-md:w-11 max-md:bg-white/90 max-md:shadow place-items-center rounded-full text-[#7a8397] opacity-70 hover:bg-white hover:opacity-100 group-hover:opacity-100">
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Cerrar" className="fixed inset-0 z-30 cursor-default" onClick={close} />
          <div className="absolute right-0 top-8 z-40 w-60 rounded-xl border border-[#e7eaf0] bg-white p-1.5 text-sm shadow-xl">
            {mode === "menu" ? (
              <>
                <button type="button" onClick={() => setMode("renombrar")} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-[#f5f7fb]">Renombrar</button>
                <button type="button" onClick={() => setMode("borrar")} className="block w-full rounded-lg px-3 py-2 text-left text-[#c4314b] hover:bg-[#fff1f3]">Borrar categoría</button>
              </>
            ) : mode === "renombrar" ? (
              <div className="p-2">
                <input autoFocus value={name} maxLength={64} onChange={(event) => { setName(event.target.value); setError(null); }} className="h-8 w-full rounded-lg border border-[#d6def2] px-2 text-sm outline-none focus:border-[#3b6cff]" />
                {error ? <p className="mt-1 text-xs text-[#c4314b]">{error}</p> : null}
                <div className="mt-2 flex justify-end gap-1">
                  <button type="button" onClick={close} className="h-7 rounded-full px-3 text-xs hover:bg-[#f5f7fb]">Cancelar</button>
                  <button
                    type="button"
                    onClick={async () => {
                      const check = checkCategoryName(name, lists.filter((list) => list.id !== row.id).map((list) => list.name));
                      if (!check.ok) {
                        setError(check.reason);
                        return;
                      }
                      if (await onWrite({ kind: "renombrar-lista", listId: row.id, name: check.name }, "Categoría renombrada")) close();
                    }}
                    className="h-7 rounded-full px-3 text-xs font-semibold text-white"
                    style={{ background: BRAND }}
                  >Guardar</button>
                </div>
              </div>
            ) : (
              <div className="p-2">
                <p className="text-[13px]">¿Borrar «{row.label}»? Los medios siguen en la bóveda. En OnlyFans no se puede deshacer.</p>
                <div className="mt-2 flex justify-end gap-1">
                  <button type="button" onClick={close} className="h-7 rounded-full px-3 text-xs hover:bg-[#f5f7fb]">Cancelar</button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (await onWrite({ kind: "borrar-lista", listId: row.id }, "Categoría borrada")) {
                        close();
                        onDeleted();
                      }
                    }}
                    className="h-7 rounded-full bg-[#d7334f] px-3 text-xs font-semibold text-white"
                  >Borrar</button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Thumb({ creatorId, item, className = "" }: { creatorId: string; item: Card; className?: string }) {
  const [missing, setMissing] = useState(false);
  if (item.kind === "audio") {
    return <span className={`grid place-items-center bg-gradient-to-br from-[#eef3ff] to-[#dfe7ff] text-[#3b6cff] ${className}`}><Music className="h-8 w-8" /></span>;
  }
  if (missing) return <span className={`grid place-items-center bg-[#f1f3f8] px-2 text-center text-[11px] text-[#7a8397] ${className}`}>{VAULT_THUMB_MISSING}</span>;
  return (
    <SfwMedia className={`block ${className}`}>
      <img src={vaultMediaSrc(creatorId, item.id, "preview")} alt={item.title} loading="lazy" onError={() => setMissing(true)} className="h-full w-full object-cover" />
    </SfwMedia>
  );
}

function MediaCard({
  creatorId,
  item,
  stat,
  moneyHidden,
  selected,
  order,
  onToggle,
  onOpen,
}: {
  creatorId: string;
  item: Card;
  stat: VaultStat | null;
  moneyHidden: boolean;
  selected: boolean;
  order: number;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const duration = durationLabel(item.seconds);
  const pct = unlockPct(stat);
  return (
    <div className={`group overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(20,26,42,0.06)] ring-1 transition ${selected ? "ring-2" : "ring-[#e7eaf0] hover:shadow-[0_8px_24px_-12px_rgba(20,26,42,0.25)]"}`} style={selected ? { ["--tw-ring-color" as string]: BRAND } : undefined}>
      <div className="relative aspect-square w-full overflow-hidden bg-[#eef0f5]">
        <button type="button" onClick={onOpen} aria-label={`Ver ${item.title}`} className="absolute inset-0">
          <Thumb creatorId={creatorId} item={item} className="h-full w-full" />
        </button>
        <span className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/45 to-transparent" />
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/45 to-transparent" />
        {item.dateLabel && item.dateLabel !== "Sin datos" ? (
          <span className="pointer-events-none absolute left-2.5 top-2.5 text-[11px] font-semibold text-white drop-shadow">{item.dateLabel}</span>
        ) : null}
        <button
          type="button"
          aria-pressed={selected}
          aria-label={selected ? "Quitar de la selección" : "Seleccionar"}
          onClick={onToggle}
          className={`absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full border-2 text-[11px] font-bold transition ${selected ? "border-transparent text-white" : "border-white/90 bg-black/10 text-transparent opacity-80 group-hover:opacity-100"}`}
          style={selected ? { background: BRAND } : undefined}
        >
          {selected ? order : <Check className="h-3.5 w-3.5" />}
        </button>
        <span className="pointer-events-none absolute bottom-2 left-2.5 flex items-center gap-1.5 text-white">
          {item.kind === "video" ? <Video className="h-3.5 w-3.5 drop-shadow" /> : item.kind === "audio" ? <Music className="h-3.5 w-3.5 drop-shadow" /> : item.kind === "gif" ? <span className="text-[10px] font-bold drop-shadow">GIF</span> : <ImageIcon className="h-3.5 w-3.5 drop-shadow" />}
          {item.tags.filter((tag) => !/^(Feed|Sent)(:no)?$/.test(tag)).length > 0 ? <Tag className="h-3.5 w-3.5 drop-shadow" aria-label="Con etiquetas" /> : null}
        </span>
        {duration ? <span className="pointer-events-none absolute bottom-2 right-2.5 rounded bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white">{duration}</span> : null}
        {item.priceLabel && item.priceLabel !== "Sin datos" ? (
          <span className="pointer-events-none absolute left-2.5 top-8 rounded-full bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-[#141a2a]">{item.priceLabel === "Free" ? "Gratis" : item.priceLabel}</span>
        ) : null}
      </div>
      <div className="grid grid-cols-3 divide-x divide-[#eef0f5] px-1 py-2 text-center">
        <StatCell label="Enviado" value={countLabel(stat?.sent)} />
        <StatCell label="Desbloq." value={pctLabel(pct)} />
        <StatCell label="Generado" value={moneyHidden ? "—" : moneyLabel(stat?.earnedCents)} tone={stat?.earnedCents ? "money" : undefined} />
      </div>
    </div>
  );
}

function StatCell({ label, value, tone }: { label: string; value: string; tone?: "money" }) {
  const empty = value === "Sin datos" || value === "—";
  return (
    <div className="min-w-0 px-1">
      <p className={`truncate text-[13px] font-semibold tabular-nums ${empty ? "text-[#b2b8c5]" : tone === "money" ? "text-[#17804a]" : "text-[#141a2a]"}`}>{value}</p>
      <p className="text-[10px] uppercase tracking-wide text-[#8a93a6]">{label}</p>
    </div>
  );
}

function MediaTable({
  creatorId,
  items,
  stats,
  moneyHidden,
  picked,
  onToggle,
  onOpen,
}: {
  creatorId: string;
  items: Card[];
  stats: ReadonlyMap<string, VaultStat>;
  moneyHidden: boolean;
  picked: string[];
  onToggle: (id: string) => void;
  onOpen: (item: Card) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-[#e7eaf0]">
      <table className="w-full text-sm">
        <thead className="bg-[#f8f9fc] text-left text-[11px] uppercase tracking-wide text-[#8a93a6]">
          <tr>
            <th className="w-10 px-3 py-2" />
            <th className="px-2 py-2">Medio</th>
            <th className="px-2 py-2">Fecha</th>
            <th className="px-2 py-2">Duración</th>
            <th className="px-2 py-2 text-right">Enviado</th>
            <th className="px-2 py-2 text-right">% desbloqueo</th>
            <th className="px-3 py-2 text-right">Generado</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const stat = stats.get(item.id) ?? null;
            const selected = picked.includes(item.id);
            return (
              <tr key={item.id} className={`border-t border-[#eef0f5] ${selected ? "bg-[#f3f6ff]" : "hover:bg-[#fafbfd]"}`}>
                <td className="px-3 py-2">
                  <input type="checkbox" checked={selected} onChange={() => onToggle(item.id)} aria-label="Seleccionar" className="h-4 w-4 accent-[#3b6cff]" />
                </td>
                <td className="px-2 py-2">
                  <button type="button" onClick={() => onOpen(item)} className="flex items-center gap-3 text-left">
                    <span className="block h-11 w-11 shrink-0 overflow-hidden rounded-lg bg-[#eef0f5]"><Thumb creatorId={creatorId} item={item} className="h-full w-full" /></span>
                    <span className="min-w-0">
                      <span className="block max-w-[280px] truncate font-medium">{item.title}</span>
                      <span className="text-xs text-[#8a93a6]">{kindLabel(item.kind)}{item.priceLabel && item.priceLabel !== "Sin datos" ? ` · ${item.priceLabel === "Free" ? "Gratis" : item.priceLabel}` : ""}</span>
                    </span>
                  </button>
                </td>
                <td className="px-2 py-2 text-[#4a5265]">{item.dateLabel ?? "Sin datos"}</td>
                <td className="px-2 py-2 tabular-nums text-[#4a5265]">{durationLabel(item.seconds) ?? "—"}</td>
                <td className="px-2 py-2 text-right tabular-nums">{countLabel(stat?.sent)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{pctLabel(unlockPct(stat))}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-[#17804a]">{moneyHidden ? "—" : moneyLabel(stat?.earnedCents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function kindLabel(kind: Card["kind"]): string {
  if (kind === "video") return "Vídeo";
  if (kind === "audio") return "Audio";
  if (kind === "gif") return "GIF";
  if (kind === "foto") return "Foto";
  return "Medio";
}

function SelectionBar({
  count,
  lists,
  onClear,
  onSelectAll,
  allSelected,
  onMove,
  onCreateAndMove,
  onDelete,
  onSend,
}: {
  count: number;
  lists: ProList[];
  onClear: () => void;
  onSelectAll: () => void;
  allSelected: boolean;
  onMove: (listId: string) => Promise<void>;
  onCreateAndMove: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onSend: () => void;
}) {
  const [menu, setMenu] = useState<null | "mover" | "borrar">(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try {
      await job();
    } finally {
      setBusy(false);
      setMenu(null);
    }
  };
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-4">
      <div className="pointer-events-auto relative flex items-center gap-1 rounded-2xl bg-[#141a2a] py-2 pl-4 pr-2 text-sm text-white shadow-[0_18px_40px_-12px_rgba(20,26,42,0.6)]">
        <span className="font-semibold">Seleccionados {count}</span>
        <button type="button" aria-label="Quitar selección" onClick={onClear} className="ml-1 grid h-7 w-7 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        <span className="mx-2 h-5 w-px bg-white/15" />
        {!allSelected ? <button type="button" onClick={onSelectAll} className="h-8 rounded-full px-3 text-white/80 hover:bg-white/10 hover:text-white">Seleccionar todo</button> : null}
        <button type="button" disabled={busy} onClick={() => setMenu(menu === "mover" ? null : "mover")} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 hover:bg-white/10"><FolderPlus className="h-4 w-4" /> Añadir a categoría</button>
        <button type="button" disabled={busy} onClick={onSend} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 hover:bg-white/10"><Send className="h-4 w-4" /> Enviar a un fan</button>
        <button type="button" disabled={busy} onClick={() => setMenu(menu === "borrar" ? null : "borrar")} className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[#ff8da0] hover:bg-white/10"><Trash2 className="h-4 w-4" /> Borrar</button>
        {busy ? <Loader2 className="ml-1 h-4 w-4 animate-spin text-white/70" /> : null}
        {menu === "mover" ? (
          <div className="absolute bottom-14 left-1/2 w-72 -translate-x-1/2 rounded-2xl border border-[#e7eaf0] bg-white p-2 text-[#141a2a] shadow-2xl">
            <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-[#8a93a6]">Añadir a</p>
            <div className="max-h-56 overflow-y-auto">
              {lists.length === 0 ? <p className="px-2 py-2 text-xs text-[#8a93a6]">Sin categorías propias.</p> : null}
              {lists.map((list) => (
                <button key={list.id} type="button" onClick={() => void run(() => onMove(list.id))} className="block w-full truncate rounded-lg px-2 py-2 text-left text-sm hover:bg-[#f5f7fb]">{list.name}</button>
              ))}
            </div>
            <div className="mt-1 flex gap-1 border-t border-[#eef0f5] pt-2">
              <input value={name} maxLength={64} onChange={(event) => setName(event.target.value)} placeholder="Nueva categoría" className="h-8 min-w-0 flex-1 rounded-lg border border-[#d6def2] px-2 text-sm outline-none focus:border-[#3b6cff]" />
              <button type="button" disabled={!name.trim()} onClick={() => void run(() => onCreateAndMove(name))} className="h-8 rounded-lg px-3 text-xs font-semibold text-white disabled:opacity-40" style={{ background: BRAND }}>Crear</button>
            </div>
          </div>
        ) : null}
        {menu === "borrar" ? (
          <div className="absolute bottom-14 right-0 w-80 rounded-2xl border border-[#f2d4da] bg-white p-4 text-[#141a2a] shadow-2xl">
            <p className="font-semibold">¿Borrar {count} {count === 1 ? "medio" : "medios"} de la bóveda?</p>
            <p className="mt-1 text-[13px] text-[#5a6377]">Se quitan de la bóveda de OnlyFans. Los mensajes ya enviados no cambian. No se puede deshacer.</p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={() => setMenu(null)} className="h-8 rounded-full px-3 text-sm hover:bg-[#f5f7fb]">Cancelar</button>
              <button type="button" onClick={() => void run(onDelete)} className="h-8 rounded-full bg-[#d7334f] px-4 text-sm font-semibold text-white">Borrar {count}</button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PreviewModal({ creatorId, item, stat, moneyHidden, onClose }: { creatorId: string; item: Card; stat: VaultStat | null; moneyHidden: boolean; onClose: () => void }) {
  useOverlayEscape(true, onClose);
  const src = vaultMediaSrc(creatorId, item.id, "full");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0b0f1a]/80 p-6" role="dialog" aria-label="Vista previa">
      <button type="button" aria-label="Cerrar" className="absolute inset-0" onClick={onClose} />
      <div className="relative z-10 flex max-h-full w-full max-w-5xl overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex min-h-[60vh] flex-1 items-center justify-center bg-black">
          {item.kind === "video" ? (
            <SfwMedia className="block h-full w-full"><VaultPlayback src={src} /></SfwMedia>
          ) : item.kind === "audio" ? (
            <audio controls className="w-4/5" src={src} />
          ) : (
            <SfwMedia className="block h-full w-full"><img alt={item.title} className="h-full max-h-[80vh] w-full object-contain" src={src} /></SfwMedia>
          )}
        </div>
        <aside className="w-72 shrink-0 p-5">
          <div className="flex items-start justify-between gap-2">
            <p className="font-semibold">{item.title}</p>
            <button type="button" aria-label="Cerrar" onClick={onClose} className="grid h-7 w-7 place-items-center rounded-full hover:bg-[#f1f3f8]"><X className="h-4 w-4" /></button>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-[#8a93a6]"><Clock3 className="h-3.5 w-3.5" />{item.dateLabel ?? "Sin datos"}{durationLabel(item.seconds) ? ` · ${durationLabel(item.seconds)}` : ""}</p>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between"><dt className="text-[#6b7385]">Veces enviado</dt><dd className="font-semibold tabular-nums">{countLabel(stat?.sent)}</dd></div>
            <div className="flex justify-between"><dt className="text-[#6b7385]">Envíos de pago</dt><dd className="font-semibold tabular-nums">{countLabel(stat?.ppvSent)}</dd></div>
            <div className="flex justify-between"><dt className="text-[#6b7385]">Compras</dt><dd className="font-semibold tabular-nums">{countLabel(stat?.bought)}</dd></div>
            <div className="flex justify-between"><dt className="text-[#6b7385]">% desbloqueo</dt><dd className="font-semibold tabular-nums">{pctLabel(unlockPct(stat))}</dd></div>
            {moneyHidden ? null : <div className="flex justify-between"><dt className="text-[#6b7385]">Dinero generado</dt><dd className="font-semibold tabular-nums text-[#17804a]">{moneyLabel(stat?.earnedCents)}</dd></div>}
          </dl>
          {item.tags.filter((tag) => !/^(Feed|Sent)(:no)?$/.test(tag)).length > 0 ? (
            <div className="mt-4 flex flex-wrap gap-1">
              {item.tags.filter((tag) => !/^(Feed|Sent)(:no)?$/.test(tag)).map((tag) => <span key={tag} className="rounded-full bg-[#eef3ff] px-2 py-0.5 text-[11px] font-medium text-[#2a4fd6]">{tag}</span>)}
            </div>
          ) : null}
          <p className="mt-5 text-[11px] leading-4 text-[#8a93a6]">Datos de OnlyFans (contadores de la bóveda) y de los chats sincronizados en el CRM.</p>
        </aside>
      </div>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-2xl bg-white ring-1 ring-[#e7eaf0]">
          <div className="aspect-square animate-pulse bg-[#eef0f5]" />
          <div className="h-12" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ onAdd, filtered }: { onAdd: () => void; filtered: boolean }) {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-2xl border border-dashed border-[#d6def2] bg-white p-10 text-center">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-[#eef3ff]" style={{ color: BRAND }}><ImageIcon className="h-6 w-6" /></div>
      <p className="mt-3 font-semibold">{filtered ? "Nada coincide" : "Sin datos"}</p>
      <p className="mt-1 text-sm text-[#6b7385]">{filtered ? "Prueba con otro filtro o categoría." : "La bóveda de esta creadora todavía no se ha leído o está vacía."}</p>
      {!filtered ? (
        <button type="button" onClick={onAdd} className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white" style={{ background: BRAND }}><Plus className="h-4 w-4" /> Añadir contenido</button>
      ) : null}
    </div>
  );
}
