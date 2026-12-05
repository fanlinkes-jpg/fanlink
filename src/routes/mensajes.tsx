import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { RealChatsPage } from "@/features/real-chats";
import { parseMensajesSearch, type MensajesSearch } from "@/lib/mobile-thread";

export const Route = createFileRoute("/mensajes")({
  validateSearch: (search: Record<string, unknown>): MensajesSearch => parseMensajesSearch(search),
  component: () => (
    <AppShell bleed>
      <RealChatsPage />
    </AppShell>
  ),
});
