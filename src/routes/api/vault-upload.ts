import { createFileRoute } from "@tanstack/react-router";
import { authConfigured, DEV_USER_ID, requireUserId, UnauthorizedError } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { ensureStaff } from "@/lib/workspace-store";
import { canAccessCreator } from "@/lib/access-policy";
import { saveUpload, uploadRoot } from "../../../server/of-sessions/send/vault-upload-store.ts";

/**
 * Vault Pro: guarda un archivo en el servidor del CRM (carpeta privada, 24 h).
 * No sube nada a OnlyFans: eso solo pasa al enviar el mensaje, con el candado.
 * PUT con el archivo en el cuerpo; nombre en `x-file-name` (URI-encoded).
 */
export const Route = createFileRoute("/api/vault-upload")({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        try {
          const userId = await requireUserId();
          const sql = await getSql();
          const access = await ensureStaff(sql, userId, !authConfigured && userId === DEV_USER_ID);
          if (access.role !== "owner" && !access.perms.includes("mensajes")) {
            return Response.json({ ok: false, reason: "No tienes permiso para escribir." }, { status: 403 });
          }
          const url = new URL(request.url);
          const creatorId = url.searchParams.get("creatorId") ?? "";
          if (!creatorId || !canAccessCreator(access, creatorId)) {
            return Response.json({ ok: false, reason: "Esa cuenta no está asignada a tu usuario." }, { status: 403 });
          }
          let name = "archivo";
          try {
            name = decodeURIComponent(request.headers.get("x-file-name") ?? "archivo");
          } catch {
            name = "archivo";
          }
          const declared = Number(request.headers.get("x-file-size") ?? request.headers.get("content-length") ?? "0");
          const saved = await saveUpload({
            root: uploadRoot(),
            userId: access.userId,
            creatorId,
            name,
            type: request.headers.get("content-type"),
            declaredSize: declared,
            body: request.body,
          });
          if (!saved.ok) return Response.json({ ok: false, reason: saved.reason }, { status: 400 });
          console.info(`[fanlink:vault-pro] subida-local tipo=${saved.upload.kind} bytes=${saved.upload.size}`);
          return Response.json({ ok: true, id: saved.upload.id, kind: saved.upload.kind, size: saved.upload.size });
        } catch (error) {
          if (error instanceof UnauthorizedError) return new Response("Unauthorized", { status: 401 });
          throw error;
        }
      },
    },
  },
});
