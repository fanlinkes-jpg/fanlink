/** Guarda en `of_stat_value` las cifras de las pantallas de Estadísticas de OnlyFans, tal cual. */
import { extractStats, statsLogLine, type StatRow } from "../sync/stats-capture.ts";
import type { InsightSql } from "./insights-store.ts";

export async function saveStatValues(
  sql: InsightSql,
  creatorId: string,
  stats: Array<{ url: string; json: unknown }> | undefined,
  now = new Date(),
): Promise<number> {
  if (!stats || stats.length === 0) return 0;
  const rows = new Map<string, StatRow>();
  for (const item of stats) {
    console.info(statsLogLine(creatorId, item.url, item.json, now));
    for (const row of extractStats(item.url, item.json, now)) rows.set(`${row.key}|${row.startDay}|${row.endDay}`, row);
  }
  let saved = 0;
  for (const row of rows.values()) {
    const payload = row.payload == null ? null : JSON.stringify(row.payload);
    if (payload && payload.length > 400_000) continue;
    await sql.query(
      `insert into of_stat_value (creator_id, stat_key, start_day, end_day, value_num, payload, captured_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7)
       on conflict (creator_id, stat_key, start_day, end_day)
       do update set value_num = excluded.value_num, payload = excluded.payload, captured_at = excluded.captured_at`,
      [creatorId, row.key, row.startDay, row.endDay, row.value, payload, now.toISOString()],
    );
    saved += 1;
  }
  const named = [...rows.values()].filter((row) => !row.key.startsWith("raw:") && !row.key.startsWith("num:")).map((row) => row.key);
  console.info(`[fanlink:estadisticas] cuenta=${creatorId} guardadas=${saved} cifras=${[...new Set(named)].join(",") || "ninguna con nombre"}`);
  return saved;
}
