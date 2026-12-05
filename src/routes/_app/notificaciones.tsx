import { createFileRoute } from "@tanstack/react-router";
import { NotificationsLivePage } from "@/features/notifications-live-page";

export const Route = createFileRoute("/_app/notificaciones")({
  staticData: { shellBleed: true },
  component: NotificationsLivePage,
});
