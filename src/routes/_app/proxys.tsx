import { createFileRoute } from "@tanstack/react-router";
import { ProxysPage } from "@/features/proxys-page";

export const Route = createFileRoute("/_app/proxys")({
  component: ProxysPage,
});
