import { createFileRoute } from "@tanstack/react-router";
import { getSql } from "@/lib/db";

/**
 * Salud del proceso y de Postgres. Sin cookie: lo usan el healthcheck de
 * Compose y Uptime Kuma. No devuelve datos de negocio.
 */
export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const sql = await getSql();
          await sql.query("select 1 as ok");
          return Response.json(
            { ok: true },
            { headers: { "cache-control": "no-store" } },
          );
        } catch {
          return Response.json(
            { ok: false },
            { status: 503, headers: { "cache-control": "no-store" } },
          );
        }
      },
    },
  },
});
