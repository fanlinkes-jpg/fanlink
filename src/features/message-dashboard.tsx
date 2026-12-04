import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Button, Field, Panel, Select } from "@/components/ui";
import { DateRangePicker } from "@/components/date-range-picker";
import { getMessageDashboard, type MessageDashboardView } from "@/lib/of-sessions";
import { dayKey } from "@/lib/dashboard-insights";
import {
  defaultMessageQuery,
  formatResponse,
  formatSentAt,
  MESSAGE_EXPORT_LIMIT,
  MESSAGE_PAGE_SIZE,
  messageText,
  messagesCsv,
  STATUS_LABELS,
  TYPE_LABELS,
  type MessageQuery,
  type MessageRow,
} from "@/lib/message-dashboard";
import { rememberOpenThread } from "@/lib/open-thread";
import { SIN_DATOS } from "@/lib/dashboard-config";
import { cn } from "@/lib/cn";

type Draft = Omit<MessageQuery, "offset" | "limit" | "priceMin" | "priceMax"> & { priceMin: string; priceMax: string };

const toDraft = (query: MessageQuery): Draft => ({ ...query, priceMin: query.priceMin == null ? "" : String(query.priceMin), priceMax: query.priceMax == null ? "" : String(query.priceMax) });
const toQuery = (draft: Draft, offset: number, limit: number): MessageQuery => ({
  ...draft,
  priceMin: draft.priceMin.trim() === "" ? null : Number(draft.priceMin.replace(",", ".")),
  priceMax: draft.priceMax.trim() === "" ? null : Number(draft.priceMax.replace(",", ".")),
  offset,
  limit,
});

function download(name: string, text: string) {
  const blob = new Blob([`\ufeff${text}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const clock = (iso: string) => new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));

/**
 * Dashboard de mensajes (como el «Message dashboard» de Infloww): quién envía cada mensaje directo, a qué creadora,
 * a qué fan, qué mensaje del fan responde y cuánto tarda. Solo lee los chats sincronizados; no envía nada.
 * El servidor recorta: el chatter solo recibe sus mensajes y sus creadoras.
 */
export function MessageDashboard() {
  const navigate = useNavigate();
  const [initial] = useState(() => defaultMessageQuery(new Date()));
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  const [applied, setApplied] = useState<Draft>(() => toDraft(initial));
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [meta, setMeta] = useState<MessageDashboardView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const token = useRef(0);

  const load = useCallback(async (query: Draft, offset: number) => {
    const mine = ++token.current;
    setLoading(true);
    setError(null);
    try {
      const view = await getMessageDashboard({ data: toQuery(query, offset, MESSAGE_PAGE_SIZE) });
      if (mine !== token.current) return;
      setRows((current) => (offset === 0 ? view.rows : [...current, ...view.rows]));
      setMeta((current) => (offset === 0 ? view : { ...view, fans: current?.fans ?? view.fans, senders: current?.senders ?? view.senders }));
      if (offset === 0) setFresh(0);
    } catch {
      if (mine === token.current) setError("No se han podido cargar los mensajes.");
    } finally {
      if (mine === token.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(applied, 0);
  }, [applied, load]);

  // «Hay mensajes nuevos»: consulta ligera (1 fila) cada minuto con los mismos filtros.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!meta || document.visibilityState === "hidden") return;
      void getMessageDashboard({ data: toQuery(applied, 0, 1) })
        .then((view) => setFresh(Math.max(view.total - meta.total, 0)))
        .catch(() => undefined);
    }, 60_000);
    return () => clearInterval(timer);
  }, [applied, meta]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const reset = () => {
    const next = toDraft(defaultMessageQuery(new Date()));
    setDraft(next);
    setApplied(next);
  };
  const open = (row: MessageRow) => {
    rememberOpenThread({ creatorId: row.creatorId, threadKey: row.threadKey, fanKey: row.fanKey });
    void navigate({ to: "/mensajes" });
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const view = await getMessageDashboard({ data: toQuery(applied, 0, MESSAGE_EXPORT_LIMIT) });
      download(`mensajes-${applied.from.slice(0, 10)}_${applied.to.slice(0, 10)}.csv`, messagesCsv(view.rows));
    } catch {
      setError("No se ha podido descargar el CSV.");
    } finally {
      setExporting(false);
    }
  };

  const agency = meta?.agency ?? true;
  const fans = (meta?.fans ?? []).filter((fan) => draft.creatorId === "all" || fan.value.startsWith(`${draft.creatorId}|`));
  const today = dayKey(new Date());
  const label = "mb-1 block text-[11px] text-muted";

  return (
    <div className="space-y-4" data-testid="message-dashboard">
      <p className="rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted" data-testid="message-dashboard-notice">
        Este panel solo muestra mensajes directos: no incluye los envíos masivos ni los mensajes automáticos.
        {agency ? "" : " Ves únicamente los mensajes que has enviado tú, de tus creadoras."}
      </p>
      <form
        className="space-y-3 rounded-lg border border-line bg-surface p-3"
        onSubmit={(event) => {
          event.preventDefault();
          setApplied(draft);
        }}
        data-testid="message-filters"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Field
            type="search"
            aria-label="Buscar en el mensaje de la creadora"
            placeholder="Buscar en el texto del mensaje de la creadora"
            className="min-w-64 flex-1"
            value={draft.text}
            onChange={(event) => set("text", event.target.value)}
          />
          <DateRangePicker
            from={draft.from.slice(0, 10)}
            to={draft.to.slice(0, 10)}
            max={today}
            onChange={(range) => setDraft((current) => ({ ...current, from: `${range.from}T${current.from.slice(11, 16)}`, to: `${range.to}T${current.to.slice(11, 16)}` }))}
            times={{ from: draft.from.slice(11, 16), to: draft.to.slice(11, 16) }}
            onTimes={(times) => setDraft((current) => ({ ...current, from: `${current.from.slice(0, 10)}T${times.from}`, to: `${current.to.slice(0, 10)}T${times.to}` }))}
          />
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
          {agency ? (
            <label className="block">
              <span className={label}>Remitente</span>
              <Select aria-label="Remitente" className="w-full" value={draft.senderId} onChange={(event) => set("senderId", event.target.value)}>
                <option value="all">Todos</option>
                <option value="creator">La creadora</option>
                {(meta?.senders ?? []).map((sender) => <option key={sender.id} value={sender.id}>{sender.name}</option>)}
              </Select>
            </label>
          ) : null}
          <label className="block">
            <span className={label}>Creadora</span>
            <Select aria-label="Creadora" className="w-full" value={draft.creatorId} onChange={(event) => setDraft((current) => ({ ...current, creatorId: event.target.value, fan: "all" }))}>
              <option value="all">Todas</option>
              {(meta?.creators ?? []).map((creator) => <option key={creator.id} value={creator.id}>{creator.name}</option>)}
            </Select>
          </label>
          <label className="block">
            <span className={label}>Enviado a</span>
            <Select aria-label="Enviado a" className="w-full" value={draft.fan} onChange={(event) => set("fan", event.target.value)}>
              <option value="all">Todos los fans</option>
              {fans.map((fan) => <option key={fan.value} value={fan.value}>{draft.creatorId === "all" ? `${fan.label} · ${fan.creatorName}` : fan.label}</option>)}
            </Select>
          </label>
          <label className="block">
            <span className={label}>Precio mín. ($)</span>
            <Field aria-label="Precio mínimo" inputMode="decimal" placeholder="0" value={draft.priceMin} onChange={(event) => set("priceMin", event.target.value)} />
          </label>
          <label className="block">
            <span className={label}>Precio máx. ($)</span>
            <Field aria-label="Precio máximo" inputMode="decimal" placeholder="Sin tope" value={draft.priceMax} onChange={(event) => set("priceMax", event.target.value)} />
          </label>
          <label className="block">
            <span className={label}>Comprado</span>
            <Select aria-label="Comprado" className="w-full" value={draft.purchased} onChange={(event) => set("purchased", event.target.value as Draft["purchased"])}>
              <option value="all">Todos</option>
              <option value="yes">Sí</option>
              <option value="no">No</option>
            </Select>
          </label>
          <label className="block">
            <span className={label}>Estado</span>
            <Select aria-label="Estado" className="w-full" value={draft.status} onChange={(event) => set("status", event.target.value as Draft["status"])}>
              <option value="all">Todos</option>
              {(Object.keys(STATUS_LABELS) as Array<keyof typeof STATUS_LABELS>).map((id) => <option key={id} value={id}>{STATUS_LABELS[id]}</option>)}
            </Select>
          </label>
          <label className="block">
            <span className={label}>Tipo</span>
            <Select aria-label="Tipo" className="w-full" value={draft.type} onChange={(event) => set("type", event.target.value as Draft["type"])}>
              <option value="all">Todos</option>
              {(Object.keys(TYPE_LABELS) as Array<keyof typeof TYPE_LABELS>).map((id) => <option key={id} value={id}>{TYPE_LABELS[id]}</option>)}
            </Select>
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={reset} data-testid="message-reset">Restablecer</Button>
          <Button type="submit" data-testid="message-search">Buscar</Button>
        </div>
      </form>

      <Panel title="Mensajes">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs" data-testid="message-status-bar">
          <p className={cn(fresh > 0 ? "font-medium text-primary" : "text-muted")}>
            {fresh > 0 ? `Hay ${fresh} ${fresh === 1 ? "mensaje nuevo" : "mensajes nuevos"}` : "No hay mensajes nuevos"}
            {meta ? ` · Última actualización ${clock(meta.updatedAt)}` : ""}
            {meta ? ` · ${meta.total} ${meta.total === 1 ? "mensaje" : "mensajes"}` : ""}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="soft" onClick={() => void load(applied, 0)} disabled={loading} aria-label="Actualizar" data-testid="message-refresh">↻ Actualizar</Button>
            <Button type="button" variant="soft" onClick={() => void exportCsv()} disabled={exporting || !meta || meta.total === 0} data-testid="message-csv">{exporting ? "Preparando…" : "Descargar CSV"}</Button>
          </div>
        </div>
        {error ? <p className="mb-2 text-sm text-[#8a5a12]">{error}</p> : null}
        {!meta ? (
          <p className="text-sm text-muted">{loading ? "Cargando…" : SIN_DATOS}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted" data-testid="message-empty">No hay mensajes directos con estos filtros en los chats sincronizados.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="message-table">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="pb-2">Remitente</th>
                  <th className="pb-2">Creadora</th>
                  <th className="pb-2">Mensaje</th>
                  <th className="pb-2 whitespace-nowrap">Hora de envío</th>
                  <th className="pb-2 whitespace-nowrap">Tiempo de respuesta</th>
                  <th className="pb-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.creatorId}|${row.messageKey}`} className="border-t border-line align-top" data-testid="message-row" data-creator={row.creatorName}>
                    <td className="py-2 pr-3">{row.senderName}{row.senderId == null ? <span className="ml-1 text-[10px] text-muted">(creadora)</span> : null}</td>
                    <td className="py-2 pr-3">
                      <span className="flex items-center gap-2">
                        {row.creatorAvatar ? (
                          <img src={row.creatorAvatar} alt="" className="h-6 w-6 rounded-full object-cover" referrerPolicy="no-referrer" />
                        ) : (
                          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-[10px] font-medium text-primary" aria-hidden>{row.creatorName.slice(0, 1).toUpperCase()}</span>
                        )}
                        <span>{row.creatorName}</span>
                      </span>
                    </td>
                    <td className="max-w-xl py-2 pr-3">
                      <p className="line-clamp-2 text-xs text-muted" data-testid="message-reply-to">{row.replyTo ? row.replyTo.text : "--"}</p>
                      <p className="mt-0.5 font-semibold" data-testid="message-text">
                        {row.mediaCount > 0 ? <span className="mr-1 font-normal text-muted" title="Archivos adjuntos">🖼 {row.mediaCount}</span> : null}
                        {messageText(row)}
                      </p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {row.fanName ? `Para ${row.fanName} · ` : ""}{TYPE_LABELS[row.type]}
                        {row.priceCents != null && row.priceCents > 0 ? ` · $${(row.priceCents / 100).toFixed(2)} · ${row.purchased ? "Comprado" : "Sin comprar"}` : ""}
                        {` · ${STATUS_LABELS[row.status]}`}
                      </p>
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap tabular-nums">{formatSentAt(row.sentAt)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap tabular-nums" data-testid="message-response">{formatResponse(row.responseSeconds)}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button type="button" className="mr-1 rounded-md px-2 py-1 text-xs text-primary hover:bg-primary/10" onClick={() => open(row)} title="Abrir el chat de este fan" data-testid="message-open">Abrir chat</button>
                      <button type="button" className="rounded-md bg-primary px-2 py-1 text-xs text-primary-fg" onClick={() => open(row)} title="Abrir el chat para responder" data-testid="message-reply">Responder</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {meta?.hasMore ? (
          <div className="mt-3 flex justify-center">
            <Button type="button" variant="soft" onClick={() => void load(applied, rows.length)} disabled={loading} data-testid="message-more">{loading ? "Cargando…" : `Cargar más (${rows.length} de ${meta.total})`}</Button>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
