import { createFileRoute } from "@tanstack/react-router";
import { authConfigured, DEV_USER_ID, requireUserId, UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { netFetchOf } from "../../../server/of-sessions/net/account-net.ts";
import { getOfSessionManager } from "@/lib/of-sessions-runtime.server";
import { ensureStaff } from "@/lib/workspace-store";
import { creatorAllowed } from "../../../server/of-sessions/sync/vault-query.ts";
import { handleVaultQuery } from "../../../server/of-sessions/http/vault-http.ts";
import { scopedCreatorIds } from "../../../server/of-sessions/http/vault-accounts.ts";
import { fetchSignedVault } from "../../../server/of-sessions/sync/of-chat-api.ts";
import { persistVaultRead } from "../../../server/of-sessions/sync/vault-store.ts";
import { rememberVaultThumbs } from "../../../server/of-sessions/sync/vault-thumbs.ts";
import { vaultTailBusy } from "../../../server/of-sessions/sync/vault-pace.ts";
import { refreshVaultInBackground, vaultHasMirrorLists } from "../../../server/of-sessions/sync/vault-refresh.ts";
import { errorCode, vaultAccountProblem, vaultDiag } from "../../../server/of-sessions/sync/vault-diag.ts";
import { continueVaultSlowly, walkVault } from "../../../server/of-sessions/sync/vault-walk.ts";
import { openProfileThumbs } from "../../../server/of-sessions/sync/vault-owner.ts";

export const Route = createFileRoute("/api/vault-query")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const userId = await requireUserId();
          const sql = await getSql();
          const access = await ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
          const creatorIds = await scopedCreatorIds(sql, access);
          const raw = await request.text();
          const askedCreator = bodyCreatorId(raw);
          // Las carpetas salen de la copia al momento: el refresco de OnlyFans va por detrás y no se espera (salvo la primera vez, 3 s).
          if (creatorAllowed({ userId: access.userId, role: access.role, perms: access.perms, creatorIds }, askedCreator)) {
            await refreshVaultInBackground({ creatorId: askedCreator, run: () => refreshVault(sql, raw), hasMirror: () => vaultHasMirrorLists(sql, askedCreator) });
          }
          return handleVaultQuery(new Request(request.url, { method: "POST", headers: { "content-type": "application/json" }, body: raw }), {
            session: async () => ({ userId: access.userId, role: access.role, perms: access.perms, creatorIds }),
            sql,
          });
        } catch (error) {
          if (error instanceof UnauthorizedError) return new Response("Unauthorized", { status: 401 });
          throw error;
        }
      },
    },
  },
});

function bodyCreatorId(raw: string): string {
  try {
    const body = JSON.parse(raw) as { creatorId?: unknown };
    return typeof body.creatorId === "string" ? body.creatorId : "";
  } catch {
    return "";
  }
}

async function refreshVault(sql: Awaited<ReturnType<typeof getSql>>, raw: string): Promise<void> {
  let creatorId = "";
  try {
    const body = JSON.parse(raw) as { creatorId?: unknown };
    creatorId = typeof body.creatorId === "string" ? body.creatorId : "";
  } catch {
    return;
  }
  if (!creatorId) return;
  if (vaultTailBusy(creatorId)) {
    vaultDiag(`api sin-refresco creator=${creatorId} motivo=lectura-en-curso`);
    return;
  }
  try {
    const sessions = await getOfSessionManager();
    const listed = (await sessions.listAccounts()).find((item) => item.creatorId === creatorId);
    const problem = vaultAccountProblem(listed);
    if (!listed || problem) {
      // Sin esto, la carpeta enseña «No se ha podido actualizar» sin rastro en el log.
      vaultDiag(`api sin-refresco creator=${creatorId} motivo=${problem ?? "sin-cuenta"}`);
      return;
    }
    const account = listed;
    const state = await sessions.readStorageState(account.id);
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    // Por el proxy de la cuenta, como su Chrome. Si el proxy falla no se usa la IP del servidor.
    const fetch = netFetchOf(sessions, account.id, "boveda");
    const walked = await walkVault({
      creatorId,
      accountId: account.id,
      state,
      fetch,
      now: () => Date.now(),
      sql,
      sleep,
      singlePage: true,
      follow: false,
      background: false,
    });
    if (walked.hasMore && walked.retryAfterMs === 0 && walked.status !== 429) {
      continueVaultSlowly({
        creatorId,
        accountId: account.id,
        listId: "all",
        offset: walked.nextOffset,
        state,
        fetch,
        now: () => Date.now(),
        sql,
        sleep,
        follow: false,
      });
    }
    console.info(`[fanlink:vault] creator=${creatorId} status=${walked.status ?? "sin"}`);
    if (walked.sessionRejected || walked.signatureRejected || walked.retryAfterMs > 0) {
      vaultDiag(`api sin-refresco creator=${creatorId} status=${walked.status ?? "sin"} sesion=${walked.sessionRejected ? "rechazada" : "ok"} firma=${walked.signatureRejected ? "rechazada" : "ok"} espera=${walked.retryAfterMs}`);
      return;
    }
    const saved = walked.thumbItems.length > 0 ? walked.thumbItems : walked.items;
    console.info(`[fanlink:vault] api medios=${walked.items.length} fotos=${walked.items.filter((item) => item.preview).length}`);
    if (saved.length === 0) return;
    await rememberVaultThumbs({
      creatorId,
      items: saved,
      state,
      fetch,
      now: Date.now(),
      refreshPage: async () => {
        const again = await fetchSignedVault(state, { fetch, now: () => Date.now(), accountId: account.id, sleep, priority: "ui" }, "all", 0, { includeLists: false });
        if (again.sessionRejected || again.signatureRejected || again.retryAfterMs > 0) return saved;
        const next = await persistVaultRead(sql, creatorId, again.payloads, { listId: "all", offset: 0 });
        return next.length > 0 ? next : saved;
      },
      openBrowser: () => openProfileThumbs(sessions, account.id),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "no se pudo leer la bóveda";
    console.info(`[fanlink:vault] api error=${errorCode(error)} ${message.replace(/https?:\/\/\S+/gi, "").slice(0, 120)}`);
  }
}
