import {
  AlertTriangle, CalendarX, Clock, Coins, Crown, Gem, Gift, HandCoins, LifeBuoy, ListFilter, RefreshCw, RefreshCwOff,
  ShoppingBag, Star, TrendingUp, Trophy, UserCheck, Users, Wallet, Zap, Activity, type LucideIcon,
} from "lucide-react";

export type ListStyle = { icon: LucideIcon; accent: string };

/** Icono (lucide) y acento por lista. Los colores giran alrededor del azul de marca #3b6cff y son sutiles: solo el chip y el filo superior. */
const BY_KEY: Record<string, ListStyle> = {
  whale: { icon: Crown, accent: "#c28a12" },
  top: { icon: Trophy, accent: "#d9731a" },
  spender: { icon: Gem, accent: "#7c5cf0" },
  low: { icon: Coins, accent: "#3b6cff" },
  freeloader: { icon: Gift, accent: "#7b8497" },
  nuevos: { icon: Zap, accent: "#16a37a" },
  inactivos: { icon: Clock, accent: "#8a6ad8" },
  recuperar: { icon: LifeBuoy, accent: "#e0527a" },
  riesgo: { icon: AlertTriangle, accent: "#e08a1a" },
  "renovacion-on": { icon: RefreshCw, accent: "#16a37a" },
  "renovacion-off": { icon: RefreshCwOff, accent: "#e0527a" },
  seguidos: { icon: UserCheck, accent: "#3b6cff" },
  fans: { icon: Users, accent: "#2f8fe6" },
  caducados: { icon: CalendarX, accent: "#7b8497" },
  "caducados-con-gasto": { icon: Wallet, accent: "#b4637a" },
  "gasto-7d": { icon: TrendingUp, accent: "#16a37a" },
  "ppv-sin-propinas": { icon: HandCoins, accent: "#c28a12" },
};

export const CUSTOM_STYLE: ListStyle = { icon: ListFilter, accent: "#3b6cff" };

export function styleOf(baseKey: string | null): ListStyle {
  return (baseKey && BY_KEY[baseKey]) || CUSTOM_STYLE;
}

export type SectionDef = { id: string; title: string; hint: string; icon: LucideIcon; accent: string; keys: string[] };

export const SECTIONS: SectionDef[] = [
  { id: "gasto", title: "Por gasto", hint: "Segmentos por lo que han gastado en total", icon: Wallet, accent: "#c28a12", keys: ["whale", "top", "spender", "low", "freeloader"] },
  { id: "actividad", title: "Actividad", hint: "Quién llega y quién se enfría", icon: Activity, accent: "#16a37a", keys: ["nuevos", "inactivos", "recuperar"] },
  { id: "compra", title: "Compra", hint: "Qué han comprado y quién paga sin dar propinas", icon: ShoppingBag, accent: "#d9731a", keys: ["gasto-7d", "ppv-sin-propinas", "caducados-con-gasto"] },
  { id: "suscripcion", title: "Suscripción y renovación", hint: "Listas reales de OnlyFans y estado de la suscripción", icon: RefreshCw, accent: "#3b6cff", keys: ["fans", "seguidos", "caducados", "renovacion-on", "renovacion-off", "riesgo"] },
];

export const CUSTOM_SECTION: SectionDef = { id: "propias", title: "Mis listas", hint: "Listas con tus propios filtros", icon: Star, accent: "#3b6cff", keys: [] };
