import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, RotateCcw, Search, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { CreatorChipPicker } from "@/components/creator-chip-picker";
import { CreatorMark } from "@/components/creator-mark";
import { Button, Select } from "@/components/ui";
import {
  compareAutofollowRows,
  formatFollowCount,
  formatLastFollowed,
  matchesAutofollowFilter,
  matchesCreatorQuery,
  sumKnown,
  type AutofollowFilter,
  type AutofollowRow,
  type AutofollowSortKey,
  type FollowCounts,
} from "@/lib/auto-follow";
import { loadAutofollowBoard, setAutofollowFlag } from "@/lib/auto-follow-api";
import { useCrm } from "@/lib/crm";
import { useCreatorSessions } from "@/lib/use-creator-sessions";
import { friendlyError } from "@/lib/user-error";

const FILTER_OPTIONS: Array<{ id: AutofollowFilter; label: string }> = [
  { id: "all", label: "Todas" },
  { id: "on", label: "Activado" },
  { id: "off", label: "Desactivado" },
];

const COLUMNS: Array<{ key: AutofollowSortKey; label: string; hint?: string; align?: "left" | "right" }> = [
  { key: "creator", label: "Creadora", align: "left" },
  { key: "total", label: "Total seguidos", align: "right" },
  { key: "today", label: "Hoy", align: "right" },
  { key: "yesterday", label: "Ayer", align: "right" },
  { key: "days7", label: "7 días", align: "right" },
  { key: "days30", label: "30 días", align: "right" },
  { key: "last", label: "Último seguido", hint: "Europe/Madrid", align: "left" },
];

export function AutoFollowPage() {
  const creators = useCrm((s) => s.creators);
  const creatorId = useCrm((s) => s.creatorId);
  const setCreator = useCrm((s) => s.setCreator);
  const { byCreator, sessions } = useCreatorSessions();
  const options = creators.filter((creator) => creator.id && creator.id !== "all");
  const avatars = Object.fromEntries(sessions.map((session) => [session.creatorId, session.avatarUrl]));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AutofollowFilter>("all");
  const [sortKey, setSortKey] = useState<AutofollowSortKey>("creator");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [boardRows, setBoardRows] = useState<AutofollowRow[]>([]);
  const [canChange, setCanChange] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const creatorIds = useMemo(() => creators.map((creator) => creator.id), [creators]);

  useEffect(() => {
    let cancelled = false;
    if (!creatorIds.length) {
      setBoardRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadAutofollowBoard({ data: { creatorIds } })
      .then((board) => {
        if (cancelled) return;
        setBoardRows(board.rows);
        setCanChange(board.canChange);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(friendlyError(err, "No se han podido leer las cifras de Auto-seguir."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [creatorIds]);

  const statsOf = useMemo(() => new Map(boardRows.map((row) => [row.creatorId, row])), [boardRows]);

  const rows = useMemo(() => {
    const list = creators
      .map((creator) => {
        const live = byCreator.get(creator.id);
        const stats = statsOf.get(creator.id);
        const counts: FollowCounts = stats?.counts ?? {
          total: null, today: null, yesterday: null, days7: null, days30: null,
          lastFollowedAt: null, followingSyncedAt: null, datesComplete: false,
        };
        return {
          id: creator.id,
          name: live?.identityName?.trim() || creator.name,
          handle: live?.identityHandle || creator.handle,
          hue: creator.hue,
          avatarUrl: creator.photoUrl || live?.avatarUrl || null,
          enabled: stats?.enabled === true,
          canChange: canChange && stats?.canChange === true,
          counts,
        };
      })
      .filter((row) => matchesCreatorQuery(row.name, row.handle, query) && matchesAutofollowFilter(row.enabled, filter));
    list.sort((a, b) => compareAutofollowRows(a, b, sortKey, sortDir));
    return list;
  }, [creators, byCreator, statsOf, canChange, query, filter, sortKey, sortDir]);

  const dirty = query.trim() !== "" || filter !== "all";

  function resetFilters() {
    setQuery("");
    setFilter("all");
  }

  function toggleSort(key: AutofollowSortKey) {
    if (sortKey === key) setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "creator" ? "asc" : "desc");
    }
  }

  async function onToggle(creatorId: string, enabled: boolean) {
    const current = statsOf.get(creatorId);
    if (!canChange || busyId) return;
    setBusyId(creatorId);
    setBoardRows((rows) => rows.map((row) => (row.creatorId === creatorId ? { ...row, enabled } : row)));
    try {
      const board = await setAutofollowFlag({ data: { creatorId, enabled } });
      setBoardRows((rows) => {
        const next = new Map(rows.map((row) => [row.creatorId, row]));
        for (const row of board.rows) next.set(row.creatorId, row);
        return [...next.values()];
      });
      setCanChange(board.canChange);
      toast.success(enabled ? "Auto-seguir marcado. Todavía no sigue a nadie: falta tu OK para ejecutarlo." : "Auto-seguir apagado.");
    } catch (err) {
      setBoardRows((rows) => rows.map((row) => (row.creatorId === creatorId ? { ...row, enabled: current?.enabled === true } : row)));
      toast.error(friendlyError(err, "No se ha podido guardar el interruptor."));
    } finally {
      setBusyId(null);
    }
  }

  const totals = {
    total: sumKnown(rows.map((row) => row.counts.total)),
    today: sumKnown(rows.map((row) => row.counts.today)),
    yesterday: sumKnown(rows.map((row) => row.counts.yesterday)),
    days7: sumKnown(rows.map((row) => row.counts.days7)),
    days30: sumKnown(rows.map((row) => row.counts.days30)),
    enabled: rows.filter((row) => row.enabled).length,
  };

  return (
    <div className="space-y-5 p-4 md:p-6">
      <header className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Auto-seguir</h1>
          <p className="text-sm text-muted">Sigue automáticamente a los fans cuya suscripción ha caducado.</p>
        </div>
        <CreatorChipPicker
          creator={options.find((creator) => creator.id === creatorId) ?? options[0] ?? null}
          creators={options}
          avatars={avatars}
          onCreator={setCreator}
        />
      </header>

      <div className="flex gap-3 rounded-xl border border-amber-200 bg-[#fff8e8] px-4 py-3 text-sm text-[#8a5a10]" role="note">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>
          Si el auto-seguir de OnlyFans está activo, el número incluye fans activos seguidos.
        </p>
      </div>

      <div className="flex gap-3 rounded-xl border border-[#d9e3ff] bg-[#f5f8ff] px-4 py-3 text-sm text-[#2a3d73]" role="status">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
        <p>
          El interruptor solo guarda la preferencia por creadora. Seguir de verdad en OnlyFans está bloqueado hasta tu OK:
          hoy no se dispara ningún follow.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[220px] flex-1">
          <span className="mb-1.5 block font-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Creadora</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar creadora"
              className="w-full rounded-lg border border-line-strong bg-white py-2 pl-9 pr-3 text-sm text-fg placeholder:text-muted outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
          </span>
        </label>
        <label>
          <span className="mb-1.5 block font-display text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Auto-seguir</span>
          <Select
            value={filter}
            onChange={(event) => setFilter(event.target.value as AutofollowFilter)}
            aria-label="Filtrar por auto-seguir"
            className="min-w-[160px] rounded-lg bg-white"
          >
            {FILTER_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </Select>
        </label>
        <Button type="button" variant="ghost" className="ml-auto rounded-lg" onClick={resetFilters} disabled={!dirty}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          Restablecer
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 text-xs text-muted">
        <SummaryChip label="Creadoras" value={String(rows.length)} />
        <SummaryChip label="Marcadas" value={String(totals.enabled)} />
        <SummaryChip label="Total seguidos" value={formatFollowCount(totals.total)} />
        <SummaryChip label="Hoy" value={formatFollowCount(totals.today)} />
        <span className="ml-auto self-center">Zona horaria: Europe/Madrid</span>
      </div>

      {error ? <p className="text-sm text-danger">{error}</p> : null}

      <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-[0_20px_40px_-28px_rgba(15,23,42,0.25)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-sm">
            <thead className="sticky top-0 z-10 bg-white">
              <tr className="border-b border-line text-[11px] font-display font-semibold uppercase tracking-[0.06em] text-muted">
                {COLUMNS.map((column) => (
                  <th key={column.key} className={`px-4 py-3 ${column.align === "right" ? "text-right" : "text-left"}`}>
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={`inline-flex items-center gap-1 hover:text-fg ${column.align === "right" ? "flex-row-reverse" : ""}`}
                    >
                      <span>
                        {column.label}
                        {column.hint ? <span className="block font-sans text-[10px] font-normal normal-case tracking-normal text-muted/80">{column.hint}</span> : null}
                      </span>
                      <SortIcon active={sortKey === column.key} dir={sortDir} />
                    </button>
                  </th>
                ))}
                <th className="px-4 py-3 text-right">Acción</th>
              </tr>
            </thead>
            <tbody>
              {loading && !boardRows.length ? (
                <tr>
                  <td colSpan={8} className="px-4 py-16 text-center text-sm text-muted">Cargando cifras reales de Seguidos…</td>
                </tr>
              ) : null}
              {!loading && !creators.length ? (
                <tr>
                  <td colSpan={8} className="px-4 py-16 text-center text-sm text-muted">Añade una creadora para ver el auto-seguir.</td>
                </tr>
              ) : null}
              {!loading && creators.length && !rows.length ? (
                <tr>
                  <td colSpan={8} className="px-4 py-16 text-center text-sm text-muted">No hay creadoras que coincidan con los filtros.</td>
                </tr>
              ) : null}
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-line/80 transition-colors hover:bg-[#f7f9fe]">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <CreatorMark name={row.name} hue={row.hue} avatarUrl={row.avatarUrl} size="md" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-fg">{row.name}</span>
                        {row.handle ? <span className="block truncate text-xs text-muted">@{row.handle.replace(/^@+/, "")}</span> : null}
                      </span>
                    </div>
                  </td>
                  <CountCell value={row.counts.total} />
                  <CountCell value={row.counts.today} />
                  <CountCell value={row.counts.yesterday} />
                  <CountCell value={row.counts.days7} />
                  <CountCell value={row.counts.days30} />
                  <td className="px-4 py-3">
                    <span className={row.counts.lastFollowedAt ? "tabular-nums text-fg" : "text-muted"}>
                      {formatLastFollowed(row.counts.lastFollowedAt)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex flex-col items-end gap-1">
                      <Toggle
                        enabled={row.enabled}
                        disabled={!row.canChange || busyId === row.id}
                        label={`Auto-seguir de ${row.name}`}
                        onToggle={() => void onToggle(row.id, !row.enabled)}
                      />
                      {row.enabled ? <span className="text-[10px] font-medium text-muted">Marcado · sin ejecutar</span> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            {rows.length ? (
              <tfoot>
                <tr className="border-t border-line bg-[#f8fafc] text-xs font-medium text-muted">
                  <td className="px-4 py-3">Suma de las cifras conocidas</td>
                  <CountCell value={totals.total} muted />
                  <CountCell value={totals.today} muted />
                  <CountCell value={totals.yesterday} muted />
                  <CountCell value={totals.days7} muted />
                  <CountCell value={totals.days30} muted />
                  <td className="px-4 py-3" />
                  <td className="px-4 py-3 text-right">{totals.enabled} activado{totals.enabled === 1 ? "" : "s"}</td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </div>
    </div>
  );
}

function SummaryChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-1">
      <span className="text-muted">{label}</span>
      <span className="font-display text-[12px] font-semibold text-fg">{value}</span>
    </span>
  );
}

function CountCell({ value, muted }: { value: number | null; muted?: boolean }) {
  const missing = value == null;
  return (
    <td className={`px-4 py-3 text-right tabular-nums ${missing || muted ? "text-muted" : "text-fg"}`}>
      {formatFollowCount(value)}
    </td>
  );
}

function Toggle({ enabled, disabled, label, onToggle }: { enabled: boolean; disabled: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${enabled ? "bg-[#3b6cff]" : "bg-line"}`}
    >
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${enabled ? "left-[22px]" : "left-0.5"}`} />
    </button>
  );
}

function SortIcon({ active, dir }: { active: boolean; dir: "asc" | "desc" }) {
  if (!active) return <ArrowUpDown className="h-3 w-3 opacity-40" aria-hidden />;
  return dir === "asc" ? <ArrowUp className="h-3 w-3 text-primary" aria-hidden /> : <ArrowDown className="h-3 w-3 text-primary" aria-hidden />;
}
