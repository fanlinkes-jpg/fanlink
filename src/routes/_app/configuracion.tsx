import { createFileRoute } from "@tanstack/react-router";
import { ConfigPage } from "@/features/config-page";

export const Route = createFileRoute("/_app/configuracion")({
  component: ConfigPage,
});
