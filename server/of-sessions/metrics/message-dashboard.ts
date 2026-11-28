/** Consulta del Dashboard de mensajes: solo lectura de los chats ya sincronizados. No envía nada. */
import { madridInstant } from "../../../src/lib/staff-shifts.ts";
import {
  plainText,
  responseSecondsOf,
  statusOf,
  typeOf,
  type MessageDashboardView,
  type MessageQuery,
  type MessageRow,
} from "../../../src/lib/message-dashboard.ts";
import type { InsightSql } from "./insights-store.ts";

export type MessageScope = {
  /** Creadoras que esta persona puede ver (ya recortadas por asignación). */
  creators: Array<{ id: string; name: string; avatar: string | null }>;
  selfId: string;
  /** Dueña, Admin y Supervisor: todo. Si no, solo los mensajes que envió esta persona. */
  agency: boolean;
};

/** «YYYY-MM-DDTHH:mm» de Madrid a instante. */
export function madridDateTime(value: string): Date {
  const [day, time] = value.split("T");
  const [year, month, date] = day!.split("-").map(Number);
  const [hour, minute] = time!.split(":").map(Number);
  return madridInstant(year!, month!, date!, hour! * 60 + minute!);
}

const likeEscape = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);
const iso = (value: Date | string | null) => (value == null ? null : new Date(value).toISOString());
const flag = (value: unknown): boolean | null => (value == null ? null : value === true || value === "t" || value === "true");

type Row = {
  creator_id: string; message_key: string; thread_key: string; fan_key: string | null; body: string | null; sent_at: Date | string;
  price_cents: number | string | null; purchased: unknown; seen: unknown; media_count: number | string | null;
  author_id: string | null; author_name: string | null; fan_name: string | null; fan_handle: string | null;
  fan_body: string | null; fan_at: Date | string | null; answered_before: unknown; total: number | string;
};

/**
 * Mensajes directos (no masivos, no automáticos, no eventos de compra) que envió una persona o la creadora.
 * Una fila es siempre de una sola creadora. Un chatter solo recibe sus propios mensajes.
 */
export async function loadMessageDashboard(sql: InsightSql, scope: MessageScope, query: MessageQuery, now: Date): Promise<MessageDashboardView> {
  const allowed = scope.creators.map((creator) => creator.id);
  const empty: MessageDashboardView = {
    rows: [], total: 0, offset: query.offset, hasMore: false, agency: scope.agency, creators: scope.creators,
    senders: scope.agency ? [] : null, fans: [], updatedAt: now.toISOString(), newestAt: null,
  };
  if (allowed.length === 0) return empty;
  const params: unknown[] = [];
  const add = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const where: string[] = [
    `m.creator_id = any(${add(allowed)}::text[])`,
    "m.from_fan is not true",
    "m.mass_id is null",
    "m.event_kind is null",
    "coalesce(m.automatic, false) = false",
    `m.sent_at >= ${add(madridDateTime(query.from).toISOString())}`,
    `m.sent_at < ${add(new Date(madridDateTime(query.to).getTime() + 60_000).toISOString())}`,
  ];
  // El chatter solo ve lo que envió él; el filtro de remitente no puede ampliarlo.
  if (!scope.agency) where.push(`m.author_id = ${add(scope.selfId)}`);
  else if (query.senderId === "creator") where.push("m.author_id is null");
  else if (query.senderId !== "all") where.push(`m.author_id = ${add(query.senderId)}`);
  if (query.creatorId !== "all") where.push(`m.creator_id = ${add(query.creatorId)}`);
  if (query.fan !== "all") {
    const cut = query.fan.indexOf("|");
    if (cut > 0) where.push(`m.creator_id = ${add(query.fan.slice(0, cut))} and m.fan_key = ${add(query.fan.slice(cut + 1))}`);
  }
  if (query.text) where.push(`m.body ilike ${add(`%${likeEscape(query.text)}%`)} escape '\\'`);
  if (query.priceMin != null) where.push(`m.price_cents >= ${add(Math.round(query.priceMin * 100))}`);
  if (query.priceMax != null) where.push(`m.price_cents <= ${add(Math.round(query.priceMax * 100))}`);
  if (query.purchased === "yes") where.push("m.purchased = true");
  if (query.purchased === "no") where.push("m.price_cents > 0 and m.purchased is not true");
  if (query.status === "read") where.push("m.seen = true");
  if (query.status === "unread") where.push("m.seen = false");
  if (query.status === "unknown") where.push("m.seen is null");
  if (query.type === "ppv") where.push("m.price_cents > 0");
  if (query.type === "media") where.push("coalesce(m.price_cents, 0) <= 0 and coalesce(m.media_count, 0) > 0");
  if (query.type === "text") where.push("coalesce(m.price_cents, 0) <= 0 and coalesce(m.media_count, 0) = 0");

  const rows = await sql.query<Row>(
    `select m.creator_id, m.message_key, m.thread_key, m.fan_key, m.body, m.sent_at, m.price_cents, m.purchased, m.seen, m.media_count,
            m.author_id, coalesce(p.display_name, m.author_name) as author_name, t.fan_name, t.fan_handle,
            f.body as fan_body, f.sent_at as fan_at,
            (f.sent_at is not null and exists (
               select 1 from of_chat_message o
                where o.creator_id = m.creator_id and o.thread_key = m.thread_key and o.from_fan is not true
                  and o.sent_at > f.sent_at and o.sent_at < m.sent_at)) as answered_before,
            count(*) over () as total
       from of_chat_message m
       left join staff_profile p on p.user_id = m.author_id
       left join of_chat_thread t on t.creator_id = m.creator_id and t.thread_key = m.thread_key
       left join lateral (
         select x.body, x.sent_at from of_chat_message x
          where x.creator_id = m.creator_id and x.thread_key = m.thread_key and x.from_fan = true and x.sent_at <= m.sent_at
          order by x.sent_at desc limit 1
       ) f on true
      where ${where.join(" and ")}
      order by m.sent_at desc, m.message_key desc
      limit ${add(query.limit)} offset ${add(query.offset)}`,
    params,
  );
  const creatorOf = new Map(scope.creators.map((creator) => [creator.id, creator]));
  const mapped = rows.map((row): MessageRow => {
    const creator = creatorOf.get(row.creator_id)!;
    const media = row.media_count == null ? 0 : Number(row.media_count);
    const price = row.price_cents == null ? null : Number(row.price_cents);
    const sentAt = iso(row.sent_at) ?? "";
    const fanAt = iso(row.fan_at);
    const fanName = row.fan_name?.trim() || (row.fan_handle ? `@${row.fan_handle.replace(/^@+/, "")}` : null);
    return {
      creatorId: row.creator_id,
      creatorName: creator.name,
      creatorAvatar: creator.avatar,
      messageKey: row.message_key,
      threadKey: row.thread_key,
      fanKey: row.fan_key,
      fanName,
      senderId: row.author_id,
      senderName: row.author_id ? row.author_name?.trim() || "Chatter" : creator.name,
      text: plainText(row.body),
      mediaCount: media,
      priceCents: price,
      purchased: flag(row.purchased),
      status: statusOf(flag(row.seen)),
      type: typeOf(price, media),
      sentAt,
      replyTo: fanAt ? { text: plainText(row.fan_body) || "(solo media)", at: fanAt } : null,
      responseSeconds: responseSecondsOf(fanAt, flag(row.answered_before) === true, sentAt),
    };
  });
  const total = rows.length > 0 ? Number(rows[0]!.total) : query.offset > 0 ? query.offset : 0;

  // Selectores de la barra de filtros: solo con la primera página (limit 1 es la consulta ligera de «hay mensajes nuevos»).
  let fans: MessageDashboardView["fans"] = [];
  let senders: MessageDashboardView["senders"] = scope.agency ? [] : null;
  if (query.offset === 0 && query.limit > 1) {
    const fanParams: unknown[] = [allowed];
    let mine = "";
    if (!scope.agency) {
      fanParams.push(scope.selfId);
      mine = "and o.author_id = $2";
    }
    const fanRows = await sql.query<{ creator_id: string; fan_key: string; fan_name: string | null; fan_handle: string | null }>(
      `select t.creator_id, t.fan_key, t.fan_name, t.fan_handle from of_chat_thread t
        where t.creator_id = any($1::text[]) and t.fan_key is not null
          and exists (select 1 from of_chat_message o where o.creator_id = t.creator_id and o.thread_key = t.thread_key and o.from_fan is not true ${mine})
        order by t.last_message_at desc nulls last limit 400`,
      fanParams,
    ).catch(() => []);
    fans = fanRows.flatMap((row) => {
      const label = row.fan_name?.trim() || (row.fan_handle ? `@${row.fan_handle.replace(/^@+/, "")}` : row.fan_key);
      return [{ value: `${row.creator_id}|${row.fan_key}`, label, creatorName: creatorOf.get(row.creator_id)?.name ?? row.creator_id }];
    });
    if (scope.agency) {
      const staff = await sql.query<{ id: string; name: string | null }>(
        `select distinct m.author_id as id, coalesce(p.display_name, m.author_name) as name
           from of_chat_message m left join staff_profile p on p.user_id = m.author_id
          where m.creator_id = any($1::text[]) and m.author_id is not null and m.from_fan is not true`,
        [allowed],
      ).catch(() => []);
      senders = staff.map((row) => ({ id: row.id, name: row.name?.trim() || "Chatter" })).sort((a, b) => a.name.localeCompare(b.name, "es"));
    }
  }
  return {
    rows: mapped,
    total,
    offset: query.offset,
    hasMore: query.offset + mapped.length < total,
    agency: scope.agency,
    creators: scope.creators,
    senders,
    fans,
    updatedAt: now.toISOString(),
    newestAt: mapped[0]?.sentAt ?? null,
  };
}
