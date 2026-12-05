/**
 * Mount once in `__root.tsx` so the Grok preview chrome can drive navigation
 * (and later receive registered routes). Noops when the app is not embedded.
 *
 * El puente (y zod, que valida sus mensajes) solo se descarga si la página está dentro de un iframe: fuera de la
 * vista previa no hace nada y así no pesa en la carga inicial. Dentro, `installPreviewHostBridge` hace la comprobación
 * completa del origen como antes.
 */

import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";

export function PreviewHostBridge() {
  const router = useRouter();

  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) return;
    let uninstall: (() => void) | null = null;
    let stopped = false;
    void import("@/lib/preview-host-bridge").then(({ collectRoutePathsFromTree, installPreviewHostBridge }) => {
      if (stopped) return;
      uninstall = installPreviewHostBridge({
        navigate: (path) => {
          router.history.push(path);
        },
        getRoutePaths: () => collectRoutePathsFromTree(router.routeTree),
      });
    });
    return () => {
      stopped = true;
      uninstall?.();
    };
  }, [router]);

  return null;
}
