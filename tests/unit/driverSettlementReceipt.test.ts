import test from 'node:test'
import assert from 'node:assert/strict'
import { createDriverSettlementReceipt } from '../../src/domain/driverSettlementReceipt.ts'

test('el recibo conserva la agencia de Cochabamba, guías conciliadas e importes del backend', () => {
  const receipt = createDriverSettlementReceipt({
    settlementNumber: 'REM-CBB-001',
    amountCents: 1000,
    previousDriverBalanceCents: 3000,
    remainingDriverBalanceCents: 2000,
    reconciledShipmentIds: ['CBB-001'],
    settledAtIso: '2026-11-28T12:00:00.000Z',
  }, {
    branchId: 'cochabamba', driverName: 'Chofer ficticio', receivedByName: 'Cajera ficticia',
    pendingBeforeCents: 3000, requestedShipmentIds: ['CBB-001'], notes: 'Rendición parcial',
  })
  assert.equal(receipt.branchId, 'cochabamba')
  assert.equal(receipt.amountCents, 1000)
  assert.equal(receipt.remainingDriverBalanceCents, 2000)
  assert.deepEqual(receipt.shipmentIds, ['CBB-001'])
})
