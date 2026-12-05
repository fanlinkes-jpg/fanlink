import { createFileRoute } from "@tanstack/react-router";
import { authConfigured, DEV_USER_ID, requireUserId, UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { env } from "@/lib/env.server";
import { ensureStaff } from "@/lib/workspace-store";
import { handleTranslate } from "@/lib/translate-http";
import type { CacheRow, TranslateDeps } from "@/lib/translate-google";

/**
 * Traductor del chat en el servidor (Google Cloud Translation Basic v2) con caché en of_translation_cache.
 * Mismos permisos que el chat: dueño o miembro con «mensajes». Sin probar contra Google ni OnlyFans.
 */
async function deps(): Promise<TranslateDeps> {
  const sql = await getSql();
  return {
    apiKey: env("GOOGLE_TRANSLATE_API_KEY") || undefined,
    fetch: (url, init) => fetch(url, init),
    log: (line) => console.info(line),
    cache: {
      get: (hashes, target) =>
        sql.query<CacheRow>(
          "select text_hash, target, translated, source_lang, confidence from of_translation_cache where target = $1 and text_hash = any($2::text[])",
          [target, hashes],
        ),
      put: async (rows) => {
        for (const row of rows) {
          await sql.query(
            "insert into of_translation_cache (text_hash, target, translated, source_lang, confidence) values ($1, $2, $3, $4, $5) on conflict (text_hash, target) do nothing",
            [row.text_hash, row.target, row.translated, row.source_lang, row.confidence],
          );
        }
      },
    },
  };
}

async function actor() {
  const userId = await requireUserId();
  const sql = await getSql();
  const access = await ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
  return { userId: access.userId, role: access.role, perms: access.perms };
}

async function run(request: Request): Promise<Response> {
  try {
    return await handleTranslate(request, { session: actor, deps });
  } catch (error) {
    if (error instanceof UnauthorizedError) return new Response("Unauthorized", { status: 401 });
    throw error;
  }
}

export const Route = createFileRoute("/api/translate")({
  server: {
    handlers: {
      GET: ({ request }) => run(request),
      POST: ({ request }) => run(request),
    },
  },
});
