import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";

/**
 * Layout único de las pantallas con menú. El AppShell (menú lateral, columna de creadoras, cabecera, barra inferior
 * del móvil, avisos y la sincronización del espacio) se monta una vez y sobrevive a la navegación: al cambiar de
 * sección solo se cambia el contenido del <Outlet />.
 */
export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
