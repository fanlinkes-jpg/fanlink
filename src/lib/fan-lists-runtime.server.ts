import { getSql } from "@/lib/db";
import { WorkspaceAccessError } from "@/lib/access-policy";
import {
  baseDef, canEditFanLists, canViewFanLists, CriteriaError, describeCriteria, editableFields, fansInCriteria, hasAnyCriterion, parseCriteria, type BaseKey, type ListCriteria, type NumericField,
} from "@/lib/fan-lists";
import { daysSince, lastInteractionMs, priceTierOf, type PriceTier } from "@/lib/smart-lists";
import { accessFor } from "@/lib/smart-runtime.server";
import {
  dataGaps, deleteCustomList, getFanList, listFanLists, memberKeys, refreshFanLists, refreshIfStale, resetBaseCriteria, saveBaseCriteria, saveCustomList,
  type DataGaps, type FanListRow,
} from "../../server/of-sessions/campaigns/fan-lists-store.ts";
import { loadPaymentsSince, loadSmartFans, loadSyncedLists } from "../../server/of-sessions/campaigns/smart-data.ts";
import { ofListsProgress, type OfListsProgress } from "../../server/of-sessions/sync/of-user-lists.ts";

export const FAN_LIST_ROW_CAP = 300;

export type FanListCard = {
  id: string;
  kind: "base" | "custom";
  baseKey: BaseKey | null;
  name: string;
  /** Frase corta de la lista base; en las propias, vacía. */
  detail: string;
  description: string;
  criteria: ListCriteria;
  defaults: ListCriteria | null;
  editable: NumericField[];
  /** Una lista base con cifras distintas a las de por defecto. */
  modified: boolean;
  count: number | null;
  noData: number | null;
  refreshedAt: string | null;
};

export type FanListsView = {
  creatorId: string;
  canEdit: boolean;
  lists: FanListCard[];
  gaps: DataGaps;
  /** Seguir a los fans nuevos: interruptor por creadora, apagado por defecto. Hoy no ejecuta ningún follow. */
  autofollow: { enabled: boolean; canChange: boolean };
  /** Lectura de las listas de OnlyFans en curso o la última, con sus errores. Solo para la dueña (null para el resto). */
  ofRead: (OfListsProgress & { kickReason: string | null }) | null;
};

export type FanListFanRow = {
  fanKey: string;
  label: string;
  handle: string | null;
  status: "active" | "expired";
  spentCents: number | null;
  tier: PriceTier;
  subscribedAt: string | null;
  lastPurchaseAt: string | null;
  lastInteractionAt: string | null;
  daysSinceInteraction: number | null;
  expiresAt: string | null;
  renewAuto: boolean | null;
};

export type FanListFansView = { listId: string; name: string; total: number; rows: FanListFanRow[]; refreshedAt: string | null };

async function viewAccess(userId: string, creatorId: string) {
  const access = await accessFor(userId);
  if (!creatorId || !canViewFanLists(access, creatorId)) throw new WorkspaceAccessError("No tienes acceso a las listas de esa creadora.");
  return access;
}

async function editAccess(userId: string, creatorId: string) {
  const access = await accessFor(userId);
  if (!creatorId || !canEditFanLists(access, creatorId)) throw new WorkspaceAccessError("No puedes editar las listas de esa creadora.");
  return access;
}

function same(a: ListCriteria, b: ListCriteria): boolean {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}

function cardOf(list: FanListRow): FanListCard {
  const def = list.baseKey ? baseDef(list.baseKey) : null;
  return {
    id: list.id,
    kind: list.kind,
    baseKey: list.baseKey,
    name: list.name,
    detail: def?.detail ?? "",
    description: describeCriteria(list.criteria),
    criteria: list.criteria,
    defaults: def?.criteria ?? null,
    editable: list.baseKey ? editableFields(list.baseKey) : [],
    modified: def ? !same(def.criteria, list.criteria) : false,
    count: list.count,
    noData: list.noData,
    refreshedAt: list.refreshedAt,
  };
}

async function viewOf(creatorId: string, canEdit: boolean, lists: FanListRow[], isOwner = false, kickReason: string | null = null): Promise<FanListsView> {
  const sql = await getSql();
  const flag = await sql.query<{ enabled: boolean | string }>("select enabled from fan_autofollow where creator_id = $1", [creatorId]);
  const enabled = flag[0]?.enabled === true || flag[0]?.enabled === "t" || flag[0]?.enabled === "true";
  const gaps = await dataGaps(sql, creatorId);
  // Los motivos técnicos (códigos de OnlyFans, sesión) solo los ve la dueña.
  if (!isOwner) gaps.ofLists = gaps.ofLists.map((item) => ({ ...item, reason: null }));
  const progress = isOwner ? ofListsProgress(creatorId) : null;
  const ofRead = isOwner && (progress || kickReason) ? { ...(progress ?? { running: false, startedAt: new Date().toISOString(), finishedAt: null, current: null, done: [], error: null }), kickReason } : null;
  return { creatorId, canEdit, lists: lists.map(cardOf), gaps, autofollow: { enabled, canChange: isOwner }, ofRead };
}

/** Las listas de una creadora. Si nunca se calcularon (o se pide), se calculan ahora. */
export async function fanListsView(userId: string, input: { creatorId: string; refresh?: boolean }): Promise<FanListsView> {
  const access = await viewAccess(userId, input.creatorId);
  const sql = await getSql();
  const isOwner = access.role === "owner";
  let kickReason: string | null = null;
  // «Actualizar» de la dueña también vuelve a leer las listas de OnlyFans (en segundo plano; el panel enseña el progreso).
  if (input.refresh === true && isOwner) {
    try {
      const { kickOfListsRead } = await import("./of-sessions-runtime.server");
      kickReason = (await kickOfListsRead(input.creatorId)).reason;
    } catch (error) {
      kickReason = error instanceof Error ? error.message.slice(0, 120) : "No se pudo lanzar la lectura de OnlyFans.";
    }
  }
  const lists = input.refresh === true ? await refreshFanLists(sql, input.creatorId) : await refreshIfStale(sql, input.creatorId);
  return viewOf(input.creatorId, canEditFanLists(access, input.creatorId), lists, isOwner, kickReason);
}

function asFail(error: unknown): never {
  if (error instanceof CriteriaError) throw new WorkspaceAccessError(error.message);
  throw error;
}

export async function saveFanListView(
  userId: string,
  input: { creatorId: string; id?: string | null; name?: string; criteria: unknown },
): Promise<FanListsView> {
  const access = await editAccess(userId, input.creatorId);
  const sql = await getSql();
  try {
    if (input.id) {
      const current = await getFanList(sql, input.creatorId, input.id);
      if (!current) throw new WorkspaceAccessError("Esa lista ya no existe.");
      const saved = current.kind === "base"
        ? await saveBaseCriteria(sql, input.creatorId, input.id, input.criteria, access.userId)
        : await saveCustomList(sql, input.creatorId, { id: input.id, name: input.name, criteria: input.criteria }, access.userId);
      await refreshFanLists(sql, input.creatorId, new Date(), saved.id);
    } else {
      const saved = await saveCustomList(sql, input.creatorId, { name: input.name, criteria: input.criteria }, access.userId);
      await refreshFanLists(sql, input.creatorId, new Date(), saved.id);
    }
  } catch (error) {
    asFail(error);
  }
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId), access.role === "owner");
}

export async function resetFanListView(userId: string, input: { creatorId: string; id: string }): Promise<FanListsView> {
  const access = await editAccess(userId, input.creatorId);
  const sql = await getSql();
  try {
    await resetBaseCriteria(sql, input.creatorId, input.id, access.userId);
    await refreshFanLists(sql, input.creatorId, new Date(), input.id);
  } catch (error) {
    asFail(error);
  }
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId), access.role === "owner");
}

export async function deleteFanListView(userId: string, input: { creatorId: string; id: string }): Promise<FanListsView> {
  const access = await editAccess(userId, input.creatorId);
  const sql = await getSql();
  const current = await getFanList(sql, input.creatorId, input.id);
  if (current?.kind === "base") throw new WorkspaceAccessError("Las listas base no se pueden borrar.");
  if (!(await deleteCustomList(sql, input.creatorId, input.id))) throw new WorkspaceAccessError("Esa lista ya no existe.");
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId), access.role === "owner");
}

/** Los fans de una lista (los del último cálculo), de mayor a menor gasto. Solo de esa creadora. */
export async function fanListFansView(userId: string, input: { creatorId: string; listId: string }): Promise<FanListFansView> {
  await viewAccess(userId, input.creatorId);
  const sql = await getSql();
  let list = await getFanList(sql, input.creatorId, input.listId);
  if (!list) throw new WorkspaceAccessError("Esa lista ya no existe.");
  if (list.refreshedAt == null) {
    await refreshFanLists(sql, input.creatorId, new Date(), input.listId);
    list = (await getFanList(sql, input.creatorId, input.listId))!;
  }
  const [keys, fans] = await Promise.all([memberKeys(sql, input.listId), loadSmartFans(sql, input.creatorId)]);
  const inList = new Set(keys);
  const now = new Date();
  const rows = fans
    .filter((fan) => inList.has(fan.fanKey))
    .map((fan): FanListFanRow => {
      const last = lastInteractionMs(fan, true);
      return {
        fanKey: fan.fanKey,
        label: fan.nickname?.trim() || fan.name?.trim() || fan.handle?.trim() || fan.fanKey,
        handle: fan.handle,
        status: fan.status,
        spentCents: fan.spentCents,
        tier: priceTierOf(fan),
        subscribedAt: fan.subscribedAt,
        lastPurchaseAt: fan.lastPurchaseAt,
        lastInteractionAt: last == null ? null : new Date(last).toISOString(),
        daysSinceInteraction: daysSince(last, now),
        expiresAt: fan.expiresAt,
        renewAuto: fan.renewAuto,
      };
    })
    .sort((a, b) => (b.spentCents ?? -1) - (a.spentCents ?? -1) || a.label.localeCompare(b.label));
  return { listId: list.id, name: list.name, total: rows.length, rows: rows.slice(0, FAN_LIST_ROW_CAP), refreshedAt: list.refreshedAt };
}

export type FanListPreview = { count: number; noData: number; sample: string[] };

/** Cuántos fans entrarían con estos criterios, sin guardar nada. Solo de esa creadora. */
export async function previewFanListView(userId: string, input: { creatorId: string; criteria: unknown }): Promise<FanListPreview> {
  await viewAccess(userId, input.creatorId);
  let criteria: ListCriteria;
  try {
    criteria = parseCriteria(input.criteria);
  } catch (error) {
    return asFail(error);
  }
  if (!hasAnyCriterion(criteria)) throw new WorkspaceAccessError("Pon al menos un criterio.");
  const sql = await getSql();
  const [fans, paymentsSinceMs, syncedLists] = await Promise.all([loadSmartFans(sql, input.creatorId), loadPaymentsSince(sql, input.creatorId), loadSyncedLists(sql, input.creatorId)]);
  const result = fansInCriteria(fans, criteria, { now: new Date(), paymentsSinceMs, syncedLists });
  const sample = [...result.fans]
    .sort((a, b) => (b.spentCents ?? -1) - (a.spentCents ?? -1))
    .slice(0, 5)
    .map((fan) => fan.nickname?.trim() || fan.name?.trim() || fan.handle?.trim() || fan.fanKey);
  return { count: result.fans.length, noData: result.sinDatos, sample };
}

/** Solo la dueña cambia el interruptor. Guardarlo no sigue a nadie: no hay ningún código que ejecute follows. */
export async function setAutofollowView(userId: string, input: { creatorId: string; enabled: boolean }): Promise<FanListsView> {
  const access = await accessFor(userId);
  if (access.role !== "owner") throw new WorkspaceAccessError("Solo la dueña puede cambiar el autofollow.");
  const sql = await getSql();
  await sql.query(
    `insert into fan_autofollow (creator_id, enabled, updated_by) values ($1, $2, $3)
     on conflict (creator_id) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
    [input.creatorId, input.enabled === true, access.userId],
  );
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId), true);
}
