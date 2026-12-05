import { createRouter } from "@tanstack/react-router";
import { AppErrorComponent } from "@/lib/error-component";
import { previewPathRewrite } from "@/lib/preview-path-prefix";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    rewrite: previewPathRewrite(),
    defaultErrorComponent: AppErrorComponent,
    scrollRestoration: true,
    // El shell es persistente: su contenido hace scroll dentro de <main>, no en la ventana. Al entrar en una sección
    // nueva vuelve arriba; con «atrás» el router restaura la posición guardada.
    scrollToTopSelectors: ['[data-scroll-restoration-id="app-main"]', '[data-scroll-restoration-id="app-content"]'],
  });
}
