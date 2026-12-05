import { massSendGate, type MassEnv } from "../../../src/lib/mass/gates.ts";
import { massDryRunForced } from "../campaigns/mass-launch.ts";
import { CREATOR_PAUSED_REASON, isPausedAccount } from "../store/creator-pause.ts";
import { itemSaleBlocked, type SaleFolder } from "../sync/vault-block.ts";

export type MassVaultSale = {
  folderId: string | null;
  folderName: string | null;
  title: string | null;
  folders: readonly SaleFolder[];
};

/** Lo que devuelve el transporte. Solo `delivered: true` cuenta como enviado. */
export type MassOpenResult = { delivered: boolean; reason: string | null };

export const MASS_NO_TRANSPORT = "Sin transporte de masivo: sin probar contra OnlyFans. No se ha enviado nada.";
export const MASS_DRY_RUN_REASON = "FANLINK_MASS_DRY_RUN no es «false»: el envío real no se ejecuta.";

/**
 * El masivo no sale si la compuerta está apagada, la cuenta en pausa, la pieza (o un padre) es NO VENDER
 * o FANLINK_MASS_DRY_RUN no es exactamente "false".
 * No abre red. `sent` solo es true si el transporte confirma la entrega; sin transporte, `sent: false`.
 */
export async function deliverMassVault(input: {
  accountId: string | null | undefined;
  env: MassEnv & { FANLINK_MASS_DRY_RUN?: string };
  sales: readonly MassVaultSale[];
  open?: () => Promise<MassOpenResult>;
}): Promise<{ sent: boolean; opened: boolean; reason: string | null }> {
  const gate = massSendGate(input.accountId, input.env);
  if (!gate.open) return { sent: false, opened: false, reason: gate.reason };
  if (isPausedAccount(input.accountId)) return { sent: false, opened: false, reason: CREATOR_PAUSED_REASON };
  if (input.sales.some((sale) => itemSaleBlocked(sale))) {
    return { sent: false, opened: false, reason: "NO VENDER" };
  }
  if (massDryRunForced(input.env)) return { sent: false, opened: false, reason: MASS_DRY_RUN_REASON };
  if (!input.open) return { sent: false, opened: false, reason: MASS_NO_TRANSPORT };
  const result = await input.open();
  const sent = result.delivered === true;
  return { sent, opened: true, reason: sent ? null : result.reason ?? "El transporte no confirmó la entrega." };
}
