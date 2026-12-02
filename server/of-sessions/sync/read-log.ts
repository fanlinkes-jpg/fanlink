import { messages, publicSyncReason } from "../messages.ts";

/**
 * Línea `[fanlink:lectura]`. El resultado lo decide el `last_status` de of_sync_state DESPUÉS de confirmFansFromLists y de la
 * lectura firmada de ingresos, no el motivo de la lectura pasiva: si las listas confirman los fans, «sin datos todavía (fans)» deja
 * de ser error. Un aviso guardado con estado ok (p. ej. fans a punto de caducar) sale como `aviso=`, no como error.
 */
export function creatorReadLogLine(
  creatorId: string,
  read: {
    reason: string | null;
    /** Estado guardado en of_sync_state (`last_status`). Manda sobre `reason`: la BD puede guardar un aviso con estado ok. */
    status?: "ok" | "error" | "idle" | null;
    alreadyRunning?: boolean;
    earnings?: Array<{ kind?: string }>;
    transactions?: Array<{ kind?: string }>;
    ofRanking?: number | null;
  },
): string {
  if (read.alreadyRunning) return `[fanlink:lectura] cuenta=${creatorId} resultado=en curso`;
  const decided = read.status === "ok" || read.status === "error" ? read.status : read.reason ? "error" : "ok";
  const text = read.reason ? (publicSyncReason(read.reason) ?? messages.loginRequired) : null;
  const motivo = text ? ` ${decided === "ok" ? "aviso" : "motivo"}=${text}` : "";
  return `[fanlink:lectura] cuenta=${creatorId} resultado=${decided} tipos=${earningsTypeSummary(read.earnings, read.transactions)} ranking=${read.ofRanking != null ? `top ${read.ofRanking}%` : "no"}${motivo}`;
}

/** Conteo de filas por tipo, sin importes ni datos sensibles. */
export function earningsTypeSummary(
  earnings: Array<{ kind?: string }> | undefined,
  transactions: Array<{ kind?: string }> | undefined,
): string {
  const counts: Record<string, number> = { subscribes: 0, messages: 0, tips: 0, posts: 0, streams: 0, referrals: 0, total: 0 };
  const bump = (kind: string | undefined) => {
    if (kind === "subscription" || kind === "renewal") counts.subscribes += 1;
    else if (kind === "message" || kind === "ppv" || kind === "mass") counts.messages += 1;
    else if (kind === "tip") counts.tips += 1;
    else if (kind === "post") counts.posts += 1;
    else if (kind === "stream") counts.streams += 1;
    else if (kind === "referral") counts.referrals += 1;
    else if (kind === "total") counts.total += 1;
  };
  for (const row of earnings ?? []) bump(row.kind);
  for (const row of transactions ?? []) bump(row.kind);
  return Object.entries(counts).map(([key, value]) => `${key}:${value}`).join(",");
}
