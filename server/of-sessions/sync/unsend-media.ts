import { decodeMedia } from "./history.ts";
import type { MediaBytes } from "./media-bytes.ts";
import type { ReadSql } from "./store.ts";

/** Tope por miniatura guardada al anular. */
export const KEPT_THUMB_MAX_BYTES = 2 * 1024 * 1024;
/** Máximo de miniaturas por mensaje anulado. */
export const KEPT_THUMB_MAX_ITEMS = 10;

async function collect(bytes: MediaBytes): Promise<Uint8Array | null> {
  if (bytes.body) return bytes.body.byteLength <= KEPT_THUMB_MAX_BYTES ? bytes.body : null;
  if (!bytes.stream) return null;
  const reader = bytes.stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > KEPT_THUMB_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/**
 * Al anular: baja la miniatura (preview) de cada medio del mensaje con el mismo lector que usa /api/chat-media
 * y la guarda en of_chat_media_kept. No falla nunca: devuelve cuántas guardó.
 */
export async function keepUnsentThumbs(
  sql: ReadSql,
  input: { creatorId: string; messageKey: string },
  fetchBytes: (url: string) => Promise<MediaBytes | null>,
): Promise<number> {
  try {
    const rows = await sql.query<{ media_json: string | null }>(
      "select media_json from of_chat_message where creator_id = $1 and message_key = $2",
      [input.creatorId, input.messageKey],
    );
    const items = decodeMedia(rows[0]?.media_json ?? null) ?? [];
    let kept = 0;
    for (let idx = 0; idx < Math.min(items.length, KEPT_THUMB_MAX_ITEMS); idx++) {
      const url = items[idx]?.preview ?? items[idx]?.full ?? null;
      if (!url) continue;
      try {
        const bytes = await fetchBytes(url);
        if (!bytes || bytes.status < 200 || bytes.status >= 300) continue;
        if (!/^image\//i.test(bytes.contentType)) continue;
        const body = await collect(bytes);
        if (!body || body.byteLength === 0) continue;
        await sql.query(
          `insert into of_chat_media_kept (creator_id, message_key, idx, content_type, body_b64)
           values ($1, $2, $3, $4, $5)
           on conflict (creator_id, message_key, idx) do update set content_type = excluded.content_type, body_b64 = excluded.body_b64, saved_at = now()`,
          [input.creatorId, input.messageKey, idx, bytes.contentType, Buffer.from(body).toString("base64")],
        );
        kept++;
      } catch {
        // Una miniatura que no baja no corta las demás.
      }
    }
    return kept;
  } catch {
    return 0;
  }
}

export async function readKeptThumb(
  sql: ReadSql,
  creatorId: string,
  messageKey: string,
  idx: number,
): Promise<{ body: Uint8Array; contentType: string } | null> {
  try {
    const rows = await sql.query<{ content_type: string; body_b64: string }>(
      "select content_type, body_b64 from of_chat_media_kept where creator_id = $1 and message_key = $2 and idx = $3",
      [creatorId, messageKey, idx],
    );
    const row = rows[0];
    if (!row) return null;
    return { body: new Uint8Array(Buffer.from(row.body_b64, "base64")), contentType: row.content_type };
  } catch {
    return null;
  }
}
