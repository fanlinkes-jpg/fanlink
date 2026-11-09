import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { MensajesPage } from "@/features/onlyfans-desk";

export const Route = createFileRoute("/mensajes")({
  component: () => (
    <AppShell bleed>
      <MensajesPage />
    </AppShell>
  ),
});
