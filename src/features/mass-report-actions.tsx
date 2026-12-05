import type { ReactNode } from "react";
import { Button } from "@/components/ui";
import { canCancelReportRow, canDuplicateReportRow, canUnsendReportRow, type MassReportRow } from "@/lib/mass/report";

/**
 * Botones de una fila del informe de masivos.
 * «Cancelar» para lo que aún no ha salido (cola del CRM). «Anular envío» retira en OnlyFans lo ya enviado.
 */
export function MassReportActions({
  row,
  onCancel,
  onUnsend,
  onDuplicate,
  children,
}: {
  row: Pick<MassReportRow, "source" | "status" | "anulables">;
  onCancel: () => void;
  onUnsend: () => void;
  onDuplicate: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-1" onClick={(event) => event.stopPropagation()}>
      {canCancelReportRow(row) ? <Button variant="soft" onClick={onCancel}>Cancelar</Button> : null}
      {canUnsendReportRow(row) ? <Button variant="soft" onClick={onUnsend}>Anular envío</Button> : null}
      {canDuplicateReportRow(row) ? <Button variant="soft" onClick={onDuplicate}>Duplicar</Button> : null}
      {children}
    </div>
  );
}
