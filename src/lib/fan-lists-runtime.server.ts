import { getSql } from "@/lib/db";
import { WorkspaceAccessError } from "@/lib/access-policy";
import {
  baseDef, canEditFanLists, canViewFanLists, CriteriaError, describeCriteria, editableFields, type BaseKey, type ListCriteria, type NumericField,
} from "@/lib/fan-lists";
import { daysSince, lastInteractionMs, priceTierOf, type PriceTier } from "@/lib/smart-lists";
import { accessFor } from "@/lib/smart-runtime.server";
import {
  dataGaps, deleteCustomList, getFanList, listFanLists, memberKeys, refreshFanLists, refreshIfStale, resetBaseCriteria, saveBaseCriteria, saveCustomList,
  type DataGaps, type FanListRow,
} from "../../server/of-sessions/campaigns/fan-lists-store.ts";
import { loadSmartFans } from "../../server/of-sessions/campaigns/smart-data.ts";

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

async function viewOf(creatorId: string, canEdit: boolean, lists: FanListRow[]): Promise<FanListsView> {
  return { creatorId, canEdit, lists: lists.map(cardOf), gaps: await dataGaps(await getSql(), creatorId) };
}

/** Las listas de una creadora. Si nunca se calcularon (o se pide), se calculan ahora. */
export async function fanListsView(userId: string, input: { creatorId: string; refresh?: boolean }): Promise<FanListsView> {
  const access = await viewAccess(userId, input.creatorId);
  const sql = await getSql();
  const lists = input.refresh === true ? await refreshFanLists(sql, input.creatorId) : await refreshIfStale(sql, input.creatorId);
  return viewOf(input.creatorId, canEditFanLists(access, input.creatorId), lists);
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
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId));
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
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId));
}

export async function deleteFanListView(userId: string, input: { creatorId: string; id: string }): Promise<FanListsView> {
  await editAccess(userId, input.creatorId);
  const sql = await getSql();
  const current = await getFanList(sql, input.creatorId, input.id);
  if (current?.kind === "base") throw new WorkspaceAccessError("Las listas base no se pueden borrar.");
  if (!(await deleteCustomList(sql, input.creatorId, input.id))) throw new WorkspaceAccessError("Esa lista ya no existe.");
  return viewOf(input.creatorId, true, await listFanLists(sql, input.creatorId));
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
