import { QueryClient } from "@tanstack/react-query";
import { isTransientError } from "@/lib/user-error";

/**
 * Un único QueryClient en el navegador: sobrevive al cambio de ruta (el AppShell también, en el layout `/_app`).
 * El servidor es siempre la fuente de verdad; esto solo evita pedir dos veces lo mismo y pinta al instante.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 30 * 60_000,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        // Móvil: con la pestaña oculta no se sondea; al volver se pide al momento.
        refetchIntervalInBackground: false,
        retry: (failures, error) => failures < 2 && isTransientError(error),
      },
      mutations: { retry: false },
    },
  });
}

let browserClient: QueryClient | null = null;

export function getQueryClient(): QueryClient {
  if (typeof window === "undefined") return makeQueryClient();
  browserClient ??= makeQueryClient();
  return browserClient;
}
