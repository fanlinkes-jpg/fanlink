import { canManageOfSessions, hasPerm, type TeamAccess, type TeamPerm } from "./access-policy.ts";
import { parseScreen, parseScreenFocus, type ScreenId } from "./dashboard-config.ts";

export const NAV_ROLES = ["owner", "manager", "chatter", "model"] as const;
export type NavRole = (typeof NAV_ROLES)[number];

/** Dueña y admin: secciones de agencia que el chatter no debe ver. */
export const AGENCY_ROLES = ["owner", "manager"] as const;
export const STAFF_ROLES = ["owner", "manager", "chatter"] as const;
export const ALL_NAV_ROLES = NAV_ROLES;
export const OWNER_ROLES = ["owner"] as const;

export const FUNCTION_TABS = [
  { id: "masivos", label: "Mensajes masivos", perm: "campanas" },
  { id: "listas", label: "Listas inteligentes", perm: "campanas" },
  { id: "auto-seguir", label: "Auto-seguir", perm: "campanas" },
  { id: "vault", label: "Vault Pro", perm: "vault" },
  { id: "guiones", label: "Guiones", perm: "campanas" },
  { id: "promocion", label: "Promoción de perfil", perm: "campanas" },
  { id: "prueba", label: "Enlaces de prueba gratuita", perm: "campanas" },
  { id: "enlaces", label: "Enlaces de seguimiento", perm: "campanas" },
] as const;

export type FunctionTabId = (typeof FUNCTION_TABS)[number]["id"];
export type AdminTab = "creadoras" | "empleados";

/** Una sola zona: las pantallas de Informes (Resumen, Creadoras, Chatters, Fans, Campañas, Masivos, Message dashboard). */
export type DashboardZone = { kind: "metricas"; screen: ScreenId; focus: string | null };

export type NavSearch = Record<string, string>;

export type NavLink = {
  id: string;
  label: string;
  hint: string;
  to: string;
  params?: Record<string, string>;
  search?: NavSearch;
  roles: readonly NavRole[];
  perm?: TeamPerm;
  anyPerm?: readonly TeamPerm[];
};

export type AppRedirect = {
  to: "/" | "/funciones" | "/administrar" | "/configuracion";
  search?: NavSearch;
  hash?: string;
};

type PathGate = {
  prefix: string;
  roles: readonly NavRole[];
  perm?: TeamPerm;
  anyPerm?: readonly TeamPerm[];
};

const FUNCTION_PERMS = ["campanas", "vault"] as const satisfies readonly TeamPerm[];

export const NAV_LINKS: NavLink[] = [
  { id: "dashboard", label: "Dashboard", hint: "Informes", to: "/", roles: ALL_NAV_ROLES },
  { id: "operativa", label: "Operaciones", hint: "Página real de OnlyFans", to: "/notificaciones", roles: AGENCY_ROLES },
  { id: "chat", label: "Chat", hint: "Conversaciones en curso", to: "/mensajes", roles: ALL_NAV_ROLES, perm: "mensajes" },
  {
    id: "funciones-inteligentes",
    label: "Mensajes inteligentes",
    hint: "Masivos, listas, bóveda y guiones",
    to: "/funciones",
    roles: STAFF_ROLES,
    anyPerm: FUNCTION_PERMS,
  },
  { id: "administrar", label: "Personal", hint: "Creadoras y empleados", to: "/administrar", roles: STAFF_ROLES, perm: "equipo" },
  { id: "proxys", label: "Proxy", hint: "IP de cada cuenta", to: "/proxys", roles: AGENCY_ROLES, perm: "equipo" },
  { id: "configuracion", label: "Configuración", hint: "Plan, facturación y ajustes", to: "/configuracion", roles: AGENCY_ROLES },
];

const LEGACY_GATED_PATHS: PathGate[] = [
  { prefix: "/creadoras", roles: AGENCY_ROLES, perm: "equipo" },
  { prefix: "/equipo", roles: AGENCY_ROLES, perm: "equipo" },
  { prefix: "/conectar", roles: AGENCY_ROLES, perm: "equipo" },
  { prefix: "/analitica", roles: ALL_NAV_ROLES, perm: "analitica" },
  { prefix: "/auditoria", roles: AGENCY_ROLES, perm: "analitica" },
  { prefix: "/campanas", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/listas", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/automatizaciones", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/guiones", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/enlaces", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/vault", roles: STAFF_ROLES, perm: "vault" },
  { prefix: "/ajustes", roles: AGENCY_ROLES },
  { prefix: "/proximamente/facturacion", roles: AGENCY_ROLES },
  { prefix: "/proximamente/promocion-perfil", roles: STAFF_ROLES, perm: "campanas" },
  { prefix: "/proximamente/enlaces-prueba", roles: STAFF_ROLES, perm: "campanas" },
];

/**
 * La sesión solo guarda `owner` o `member`. Un miembro con el permiso «estadisticas» (Admin, Supervisor)
 * entra como `manager`: ve las secciones de agencia. El resto entra como chatter.
 */
export function navRoleFromAccess(access: (Pick<TeamAccess, "role"> & { perms?: readonly string[] }) | null | undefined): NavRole | null {
  if (!access) return null;
  if (access.role === "owner") return "owner";
  if (access.perms?.includes("estadisticas")) return "manager";
  return "chatter";
}

export function allNavLinks(): NavLink[] {
  return NAV_LINKS;
}

export function isNavLinkVisible(item: NavLink, role: NavRole | null, access: TeamAccess | null): boolean {
  if (!role || !item.roles.includes(role)) return false;
  if (item.id === "operativa") return canManageOfSessions(access);
  if (item.anyPerm && !item.anyPerm.some((perm) => hasPerm(access, perm))) return false;
  if (item.perm && !hasPerm(access, item.perm)) return false;
  return true;
}

export function visibleNavBlocks(role: NavRole | null, access: TeamAccess | null): NavLink[] {
  return NAV_LINKS.filter((item) => isNavLinkVisible(item, role, access));
}

export function dashboardZone(hash: string): DashboardZone {
  return { kind: "metricas", screen: parseScreen(hash), focus: parseScreenFocus(hash) };
}

export function functionTab(value: unknown): FunctionTabId {
  const found = FUNCTION_TABS.find((tab) => tab.id === value);
  return found?.id ?? "masivos";
}

export function visibleFunctionTabs(role: NavRole | null, access: TeamAccess | null): FunctionTabId[] {
  if (!role || !includesRole(STAFF_ROLES, role)) return [];
  return FUNCTION_TABS.filter((tab) => hasPerm(access, tab.perm)).map((tab) => tab.id);
}

export function adminTab(value: unknown): AdminTab {
  // Chatters era la pestaña antigua; ahora es Empleados.
  if (value === "empleados" || value === "chatters" || value === "equipos") return "empleados";
  return "creadoras";
}

/**
 * Pestaña de Personal leída de la URL. Vive aquí (y no en admin-page) para que el `validateSearch` de la ruta no
 * arrastre Creadoras y Empleados al bundle inicial.
 */
export function readAdminTab(value: unknown): AdminTab | undefined {
  if (value === "creadoras" || value === "creadores" || value === "empleados" || value === "chatters" || value === "equipos") return adminTab(value);
  return undefined;
}

export function canOpenReports(role: NavRole | null, access: TeamAccess | null): boolean {
  if (!role) return false;
  return hasPerm(access, "analitica");
}

export function legacyRedirect(pathname: string, search: Record<string, unknown> = {}): AppRedirect | null {
  switch (pathname) {
    case "/analitica":
      return { to: "/", hash: search.vista === "equipo" ? "chatters" : search.vista === "fans" ? "fans" : "creadoras" };
    case "/auditoria":
      return { to: "/", hash: "mensajes" };
    case "/ajustes":
      return { to: "/configuracion", hash: "ajustes" };
    case "/creadoras":
      return { to: "/administrar", search: { tab: "creadoras" } };
    case "/equipo":
      return { to: "/administrar", search: { tab: "empleados" } };
    case "/campanas":
      return { to: "/funciones", search: { tab: "masivos" } };
    case "/listas":
      return { to: "/funciones", search: { tab: "listas" } };
    case "/automatizaciones":
      return { to: "/funciones", search: { tab: "auto-seguir" } };
    case "/vault":
      return { to: "/funciones", search: { tab: "vault" } };
    case "/guiones":
      return { to: "/funciones", search: { tab: "guiones" } };
    case "/enlaces":
      return { to: "/funciones", search: { tab: "enlaces" } };
    case "/proximamente/facturacion":
      return { to: "/configuracion", hash: "facturacion" };
    case "/proximamente/promocion-perfil":
      return { to: "/funciones", search: { tab: "promocion" } };
    case "/proximamente/enlaces-prueba":
      return { to: "/funciones", search: { tab: "prueba" } };
    default:
      return null;
  }
}

function includesRole(roles: readonly NavRole[], role: NavRole): boolean {
  return roles.includes(role);
}

export function navPathOf(item: NavLink): string {
  return item.to;
}

export function pathMatchesNavLink(pathname: string, item: NavLink): boolean {
  if (item.to === "/") return pathname === "/";
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export function canAccessPath(pathname: string, role: NavRole | null, access: TeamAccess | null): boolean {
  if (!role) return false;
  if (pathname === "/conectar" || pathname.startsWith("/conectar/")) {
    return canManageOfSessions(access);
  }
  const matches = allNavLinks().filter((item) => pathMatchesNavLink(pathname, item));
  if (matches.length > 0) return matches.some((item) => isNavLinkVisible(item, role, access));
  const legacy = LEGACY_GATED_PATHS.filter((item) => pathname === item.prefix || pathname.startsWith(`${item.prefix}/`)).sort(
    (left, right) => right.prefix.length - left.prefix.length,
  )[0];
  if (!legacy) return true;
  if (!legacy.roles.includes(role)) return false;
  if (legacy.anyPerm && !legacy.anyPerm.some((perm) => hasPerm(access, perm))) return false;
  if (legacy.perm && !hasPerm(access, legacy.perm)) return false;
  return true;
}
