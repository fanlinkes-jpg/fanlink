/**
 * Avisos en la campana del navegador: fan escribe, compra, suscripción nueva y propina.
 * La fuente son las lecturas que el CRM ya hace de OnlyFans (notificaciones cada 45 s y chats cada 15 s).
 * No es instantáneo: el retraso real es de unos 15–45 s.
 */
export const ALERT_KINDS = ["mensaje", "compra", "suscripcion", "propina", "whale"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_LABELS: Record<AlertKind, string> = {
  mensaje: "Un fan escribe",
  compra: "Un fan compra",
  suscripcion: "Suscripción nueva",
  propina: "Propina",
  whale: "Whale en línea (201 $ o más)",
};

export type AlertEvent = {
  id: string;
  kind: AlertKind;
  creatorId: string;
  fanKey: string | null;
  fanName: string | null;
  threadKey: string | null;
  /** Compra, propina y suscripción; en un whale, su gasto total en esa creadora. Nunca un total de la agencia. */
  amountCents: number | null;
  excerpt: string | null;
  at: string;
};

export type AlertFeed = { now: string; events: AlertEvent[] };

export type AlertPrefs = {
  kinds: Record<AlertKind, boolean>;
  sound: boolean;
  /** Notificación del sistema (hace falta el permiso del navegador). */
  system: boolean;
};

export const DEFAULT_ALERT_PREFS: AlertPrefs = {
  kinds: { mensaje: true, compra: true, suscripcion: true, propina: true, whale: true },
  sound: true,
  system: false,
};

export const ALERT_PREFS_KEY = "fanlink:alert-prefs";

/** Tipo de notificación de OnlyFans a tipo de aviso. Renovaciones y el resto no avisan. */
export function alertKindOfNotification(kind: string): AlertKind | null {
  if (kind === "ppv") return "compra";
  if (kind === "subscription") return "suscripcion";
  if (kind === "tip") return "propina";
  return null;
}

export function parseAlertPrefs(raw: string | null): AlertPrefs {
  if (!raw) return DEFAULT_ALERT_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<AlertPrefs> & { kinds?: Partial<Record<AlertKind, unknown>> };
    const kinds = { ...DEFAULT_ALERT_PREFS.kinds };
    for (const kind of ALERT_KINDS) if (typeof parsed.kinds?.[kind] === "boolean") kinds[kind] = parsed.kinds[kind] as boolean;
    return {
      kinds,
      sound: typeof parsed.sound === "boolean" ? parsed.sound : DEFAULT_ALERT_PREFS.sound,
      system: typeof parsed.system === "boolean" ? parsed.system : DEFAULT_ALERT_PREFS.system,
    };
  } catch {
    return DEFAULT_ALERT_PREFS;
  }
}

/** Eventos que el usuario quiere ver y que aún no ha visto. Marca como vistos todos, también los que no avisan. */
export function freshAlerts(seen: Set<string>, events: readonly AlertEvent[], prefs: AlertPrefs): AlertEvent[] {
  const out: AlertEvent[] = [];
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    if (prefs.kinds[event.kind]) out.push(event);
  }
  return out;
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function alertTitle(event: AlertEvent): string {
  const who = event.fanName?.trim() || "Un fan";
  switch (event.kind) {
    case "mensaje":
      return `${who} te ha escrito`;
    case "compra":
      return `${who} ha comprado${event.amountCents != null ? ` ${money(event.amountCents)}` : ""}`;
    case "suscripcion":
      return `${who} se ha suscrito${event.amountCents != null ? ` (${money(event.amountCents)})` : ""}`;
    case "propina":
      return `${who} ha dado una propina${event.amountCents != null ? ` de ${money(event.amountCents)}` : ""}`;
    case "whale":
      return `Whale en línea: ${who}${event.amountCents != null ? ` (${money(event.amountCents)} gastados)` : ""}`;
  }
}

/** Con muchos avisos a la vez se junta uno por tipo, para no llenar la pantalla. */
export function summarizeAlerts(events: readonly AlertEvent[], max = 3): Array<{ title: string; event: AlertEvent | null }> {
  if (events.length <= max) return events.map((event) => ({ title: alertTitle(event), event }));
  const counts = new Map<AlertKind, number>();
  for (const event of events) counts.set(event.kind, (counts.get(event.kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ title: `${count} × ${ALERT_LABELS[kind].toLowerCase()}`, event: null }));
}
