import type { GrowthLinkKind } from "./trial-links.ts";

/**
 * Las dos pantallas de Mensajes inteligentes que leen enlaces de OnlyFans. No son lo mismo:
 * - Prueba gratuita (trial links): /api2/v2/trials. Reclamos, gasto por reclamo, coste promo y ganancias.
 * - Seguimiento (tracking links o campañas): /api2/v2/campaigns. Clics, suscriptores y ganancias.
 * Cada una tiene su título, su botón de crear, sus columnas y su fuente de datos.
 * Los nombres de campo de OnlyFans de cada columna salen de la lista de módulos del catálogo y están
 * sin probar contra OnlyFans; la pantalla lo avisa.
 */
export type GrowthColumnId =
  | "enlace" | "fecha" | "reclamos" | "gastoReclamo" | "costePromo"
  | "clics" | "suscriptores" | "ganancias" | "acciones";

export type GrowthViewConfig = {
  kind: GrowthLinkKind;
  /** Pestaña de Funciones inteligentes que la monta. */
  tab: "prueba" | "enlaces";
  title: string;
  createLabel: string;
  /** Ruta de OnlyFans de la que se leen los enlaces. */
  source: string;
  columns: ReadonlyArray<{ id: GrowthColumnId; label: string; tip?: string }>;
  intro: string;
  unverified: string;
  csvName: string;
};

export const GROWTH_VIEWS: Record<GrowthLinkKind, GrowthViewConfig> = {
  trial: {
    kind: "trial",
    tab: "prueba",
    title: "Enlaces de prueba gratuita",
    createLabel: "Crear enlace de prueba gratuita",
    source: "/api2/v2/trials",
    columns: [
      { id: "enlace", label: "Enlace" },
      { id: "fecha", label: "Fecha creación" },
      { id: "reclamos", label: "Reclamos", tip: "Fans que han usado este enlace de prueba, según OnlyFans." },
      { id: "gastoReclamo", label: "Gasto/reclamo", tip: "Ganancias del enlace divididas entre sus reclamos. Solo aparece cuando hay cifras reales." },
      { id: "costePromo", label: "Coste promo", tip: "Lo que te ha costado promocionar el enlace (lo guardas tú). OnlyFans no lo calcula." },
      { id: "ganancias", label: "Ganancias" },
      { id: "acciones", label: "Acciones" },
    ],
    intro: "Un enlace de prueba deja a un fan suscribirse gratis unos días. Aquí ves cuántos lo han reclamado y cuánto gastan después.",
    unverified: "Datos de /api2/v2/trials: sin probar contra OnlyFans.",
    csvName: "enlaces-prueba",
  },
  campaign: {
    kind: "campaign",
    tab: "enlaces",
    title: "Enlaces de seguimiento",
    createLabel: "Crear enlace de seguimiento",
    source: "/api2/v2/campaigns",
    columns: [
      { id: "enlace", label: "Enlace" },
      { id: "fecha", label: "Fecha creación" },
      { id: "clics", label: "Clics", tip: "Visitas al enlace de seguimiento, según OnlyFans." },
      { id: "suscriptores", label: "Suscriptores", tip: "Suscripciones atribuidas a este enlace, según OnlyFans." },
      { id: "ganancias", label: "Ganancias" },
      { id: "acciones", label: "Acciones" },
    ],
    intro: "Un enlace de seguimiento (campaña) mide de dónde llegan los fans: clics, suscriptores y lo que ganan. No regala días de prueba.",
    unverified: "Datos de /api2/v2/campaigns: sin probar contra OnlyFans.",
    csvName: "enlaces-seguimiento",
  },
};

export function growthViewForTab(tab: string): GrowthViewConfig | null {
  return Object.values(GROWTH_VIEWS).find((view) => view.tab === tab) ?? null;
}
