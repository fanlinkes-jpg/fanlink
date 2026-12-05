import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { startClientCache, suspendClientCache } from "@/lib/cache-runtime";
import { getQueryClient } from "@/lib/query-client";

/**
 * QueryClient único + caché local por usuario. Solo se abre la base cuando la sesión ya está
 * verificada por el servidor: nunca se pinta lo guardado de otra persona.
 */
export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(getQueryClient);
  const { user, isPending } = useCurrentUserState();
  const userId = user?.id ?? null;
  useEffect(() => {
    if (isPending) return;
    if (userId) void startClientCache(client, userId);
    else void suspendClientCache(client);
  }, [client, userId, isPending]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
