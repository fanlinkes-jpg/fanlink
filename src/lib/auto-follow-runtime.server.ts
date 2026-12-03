import { getSql } from "@/lib/db";
import { WorkspaceAccessError } from "@/lib/access-policy";
import { canViewFanLists } from "@/lib/fan-lists";
import { accessFor } from "@/lib/smart-runtime.server";
import {
  AUTOFOLLOW_EXECUTION,
  emptyCounts,
  followCountsOf,
  type AutofollowBoard,
  type AutofollowRow,
  type FollowCounts,
} from "@/lib/auto-follow";

function asIso(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === "string") {
    const time = Date.parse(value);
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  return null;
}

function asBool(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function asInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function countsFor(
  sync: { complete: boolean; total: number; syncedAt: string | null } | undefined,
  followedAt: Array<string | null>,
): FollowCounts {
  if (!sync?.complete) return emptyCounts(sync?.syncedAt ?? null);
  return followCountsOf({
    complete: true,
    total: sync.total,
    followedAt,
    followingSyncedAt: sync.syncedAt,
  });
}

/** Tablero de Auto-seguir: lecturas reales de Seguidos e interruptor por creadora. No sigue a nadie. */
export async function autofollowBoardView(userId: string, creatorIds: string[]): Promise<AutofollowBoard> {
  const access = await accessFor(userId);
  const allowed = [...new Set(creatorIds.filter((id) => typeof id === "string" && id && canViewFanLists(access, id)))];
  const canChange = access.role === "owner";
  if (!allowed.length) return { canChange, executionEnabled: AUTOFOLLOW_EXECUTION, rows: [] };

  const sql = await getSql();
  const [flags, syncs, members] = await Promise.all([
    sql.query<{ creator_id: string; enabled: boolean | string }>(
      "select creator_id, enabled from fan_autofollow where creator_id = any($1)",
      [allowed],
    ),
    sql.query<{ creator_id: string; fans_count: number | string; complete: boolean | string; synced_at: Date | string | null }>(
      "select creator_id, fans_count, complete, synced_at from of_list_sync where list_key = 'following' and creator_id = any($1)",
      [allowed],
    ),
    sql.query<{ creator_id: string; followed_at: Date | string | null }>(
      "select creator_id, followed_at from of_list_member where list_key = 'following' and creator_id = any($1)",
      [allowed],
    ),
  ]);

  const enabledOf = new Map(flags.map((row) => [row.creator_id, asBool(row.enabled)]));
  const syncOf = new Map(syncs.map((row) => [row.creator_id, {
    complete: asBool(row.complete),
    total: asInt(row.fans_count),
    syncedAt: asIso(row.synced_at),
  }]));
  const datesOf = new Map<string, Array<string | null>>();
  for (const row of members) {
    const list = datesOf.get(row.creator_id) ?? [];
    list.push(asIso(row.followed_at));
    datesOf.set(row.creator_id, list);
  }

  const rows: AutofollowRow[] = allowed.map((creatorId) => ({
    creatorId,
    enabled: enabledOf.get(creatorId) === true,
    canChange,
    counts: countsFor(syncOf.get(creatorId), datesOf.get(creatorId) ?? []),
  }));

  return { canChange, executionEnabled: AUTOFOLLOW_EXECUTION, rows };
}

/**
 * Solo la dueña cambia el interruptor. Guardarlo no sigue a nadie:
 * la ejecución está apagada (AUTOFOLLOW_EXECUTION) y no hay ningún código que haga follows.
 */
export async function setAutofollowFlagView(userId: string, input: { creatorId: string; enabled: boolean }): Promise<AutofollowBoard> {
  const access = await accessFor(userId);
  if (access.role !== "owner") throw new WorkspaceAccessError("Solo la dueña puede cambiar el auto-seguir.");
  if (!input.creatorId || !canViewFanLists(access, input.creatorId)) {
    throw new WorkspaceAccessError("No tienes acceso a esa creadora.");
  }
  const sql = await getSql();
  await sql.query(
    `insert into fan_autofollow (creator_id, enabled, updated_by) values ($1, $2, $3)
     on conflict (creator_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
    [input.creatorId, input.enabled === true, access.userId],
  );
  return autofollowBoardView(userId, [input.creatorId]);
}
