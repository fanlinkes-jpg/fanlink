import { createFileRoute } from "@tanstack/react-router";
import { ComingSoonPage } from "@/features/coming-soon-page";
import { legacyRedirect } from "@/lib/nav-config";
import { legacyRedirectThrow } from "@/lib/route-redirect";

export const Route = createFileRoute("/_app/proximamente/$seccion")({
  beforeLoad: ({ params }) => {
    const path = `/proximamente/${params.seccion}`;
    if (legacyRedirect(path)) legacyRedirectThrow(path);
  },
  component: ComingSoonRoute,
});

function ComingSoonRoute() {
  const { seccion } = Route.useParams();
  return <ComingSoonPage title="Esta sección" hint={seccion} />;
}
