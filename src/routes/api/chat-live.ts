import { createFileRoute } from "@tanstack/react-router";
import { authConfigured, DEV_USER_ID, requireUserId, UnauthorizedError } from "@/lib/auth/verify.server";
import { canAccessCreator, seesAllCreators } from "@/lib/access-policy";
import { getSql } from "@/lib/db";
import { ensureStaff } from "@/lib/workspace-store";
import { LIVE_PUSH_MS, liveCursorChanged, noteInboxOpen, noteThreadWatch, readLiveCursor, resolveChatLiveScope } from "../../../server/of-sessions/sync/live.ts";
import { createShortMemo } from "../../../server/of-sessions/sync/short-memo.ts";
import { scopedCreatorIds } from "../../../server/of-sessions/http/vault-accounts.ts";

/** Varias conexiones de la misma creadora (o del mismo conjunto permitido) comparten una consulta por segundo. */
const cursorMemo = createShortMemo<string | null>({ ttlMs: 1_000 });

export const Route = createFileRoute("/api/chat-live")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const userId = await requireUserId();
          const sql = await getSql();
          const access = await ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
          const allowed = await scopedCreatorIds(sql, access);
          const url = new URL(request.url);
          // `scope` es la creadora de la bandeja. Sin ella se usa `creatorId`, y sin ninguno
          // el cursor de las cuentas permitidas (la dueña, el global como antes).
          const requested = url.searchParams.get("scope")?.trim().slice(0, 80) || url.searchParams.get("creatorId")?.trim().slice(0, 80) || null;
          const resolved = resolveChatLiveScope({
            requested,
            watchCreatorId: url.searchParams.get("creatorId")?.trim().slice(0, 80) || null,
            allowed,
            canAccess: (creatorId) => canAccessCreator(access, creatorId),
            seesAll: seesAllCreators(access),
          });
          // Igual que /api/chat-media: una creadora no asignada es 403, sin leer su cursor.
          if (!resolved.ok) return new Response("Sin datos", { status: 403 });
          const closeInbox = noteInboxOpen();
          const closeThread = noteThreadWatch(resolved.watchCreatorId, url.searchParams.get("threadKey"));
          const { kickInboxWatch, rememberCreatorAccounts } = await import("@/lib/of-sessions-runtime.server");
          await rememberCreatorAccounts();
          kickInboxWatch();
          const encoder = new TextEncoder();
          let cursor: string | null = null;
          let timer: ReturnType<typeof setInterval> | null = null;
          const stream = new ReadableStream({
            start(controller) {
              const write = (chunk: string) => {
                try {
                  controller.enqueue(encoder.encode(chunk));
                } catch {
                  // El cliente ya cerró el stream.
                }
              };
              write(`event: ready\ndata: ${JSON.stringify({ pollMs: LIVE_PUSH_MS })}\n\n`);
              timer = setInterval(() => {
                void (async () => {
                  if (request.signal.aborted) return;
                  const next = await cursorMemo.get(resolved.memoKey, async () => readLiveCursor(await getSql(), resolved.cursorOf));
                  if (!liveCursorChanged(cursor, next)) return;
                  cursor = next;
                  write(`event: chats\ndata: ${JSON.stringify({ cursor: next })}\n\n`);
                })().catch(() => undefined);
              }, LIVE_PUSH_MS);
              request.signal.addEventListener("abort", () => {
                if (timer) clearInterval(timer);
                closeInbox();
                closeThread();
                try {
                  controller.close();
                } catch {
                  // Ya estaba cerrado.
                }
              });
            },
            cancel() {
              if (timer) clearInterval(timer);
              closeInbox();
              closeThread();
            },
          });
          return new Response(stream, {
            headers: {
              "content-type": "text/event-stream",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
              "x-accel-buffering": "no",
            },
          });
        } catch (error) {
          if (error instanceof UnauthorizedError) return new Response("Unauthorized", { status: 401 });
          throw error;
        }
      },
    },
  },
});
