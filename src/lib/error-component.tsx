import { useRouter, useRouterState, type ErrorComponentProps } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { canAutoRetryError, clearErrorRetries, consumeErrorRetry, ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS, errorRetryCount, isTransientError, logSafeError, retryDelayMs } from "./user-error.ts";

/**
 * Pone a 0 el recuento de reintentos cuando la app carga bien.
 * El recuento vive fuera de AppErrorComponent (módulo + sessionStorage):
 * un reset() que desmonte la pantalla no puede volverlo a 0.
 */
export function ErrorRetryReset() {
  const hasError = useRouterState({
    select: (s) => s.matches.some((m) => m.status === "error" || m.error != null),
  });
  useEffect(() => {
    if (!hasError) clearErrorRetries();
  }, [hasError]);
  return null;
}

/** Pantalla de error: en español y sin texto técnico. Si es un reinicio del servidor, reintenta sola. */
export function AppErrorComponent({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const restarting = isTransientError(error);
  useEffect(() => {
    console.error("[fanlink]", logSafeError(error));
  }, [error]);
  useEffect(() => {
    if (!restarting) return;
    if (!canAutoRetryError()) return;
    const delay = retryDelayMs(errorRetryCount(), ERROR_RETRY_BASE_MS, ERROR_RETRY_CAP_MS);
    const timer = setTimeout(() => {
      if (!consumeErrorRetry()) return;
      reset();
      void router.invalidate();
    }, delay);
    return () => clearTimeout(timer);
  }, [restarting, reset, router]);
  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-red-500" aria-hidden="true">
        <TriangleAlert className="size-10" strokeWidth={2} />
      </span>
      <h1 className="text-lg font-semibold">{restarting && canAutoRetryError() ? "Reconectando…" : "Algo no ha salido bien"}</h1>
      <p className="max-w-md text-sm text-zinc-500 dark:text-zinc-400">
        {restarting
          ? (canAutoRetryError()
            ? "El servidor se está reiniciando. Esta pantalla se recupera sola en unos segundos."
            : "Pulsa Reintentar")
          : "No se ha podido mostrar esta pantalla. Prueba a reintentar o a recargar la página."}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-zinc-50 dark:text-zinc-900"
          onClick={() => {
            reset();
            void router.invalidate();
          }}
        >
          Reintentar
        </button>
        <button
          type="button"
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium dark:border-zinc-700"
          onClick={() => {
            clearErrorRetries();
            window.location.reload();
          }}
        >
          Recargar
        </button>
      </div>
    </main>
  );
}
