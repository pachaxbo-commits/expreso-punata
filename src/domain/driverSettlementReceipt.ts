export interface DriverSettlementReceipt {
  settlementNumber: string
  branchId: string
  driverName: string
  receivedByName: string
  amountCents: number
  previousDriverBalanceCents: number
  remainingDriverBalanceCents: number
  reconciledShipmentIds: string[]
  shipmentIds: string[]
  createdAtIso: string
  notes: string
}

export function createDriverSettlementReceipt(
  result: {
    settlementNumber: string
    amountCents: number
    previousDriverBalanceCents?: number
    remainingDriverBalanceCents?: number
    reconciledShipmentIds?: string[]
    settledAtIso: string
  },
  context: {
    branchId: string
    driverName: string
    receivedByName: string
    pendingBeforeCents: number
    requestedShipmentIds: string[]
    notes: string
  },
): DriverSettlementReceipt {
  const reconciledShipmentIds = result.reconciledShipmentIds || context.requestedShipmentIds
  return {
    settlementNumber: result.settlementNumber,
    branchId: context.branchId,
    driverName: context.driverName,
    receivedByName: context.receivedByName,
    amountCents: result.amountCents,
    previousDriverBalanceCents: result.previousDriverBalanceCents ?? context.pendingBeforeCents,
    remainingDriverBalanceCents: result.remainingDriverBalanceCents ?? context.pendingBeforeCents - result.amountCents,
    reconciledShipmentIds,
    shipmentIds: reconciledShipmentIds,
    createdAtIso: result.settledAtIso,
    notes: context.notes,
  }
}
