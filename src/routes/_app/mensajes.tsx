import { createFileRoute } from "@tanstack/react-router";
import { RealChatsPage } from "@/features/real-chats";

export const Route = createFileRoute("/_app/mensajes")({
  staticData: { shellBleed: true },
  component: RealChatsPage,
});
