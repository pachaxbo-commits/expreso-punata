import { test } from 'node:test'
import assert from 'node:assert/strict'
import { outgoing, movementLabel } from '../../src/domain/movementLabels.ts'
import { reportCell, reportLabel } from '../../src/modules/reports/reportSpanish.ts'
import type { FinancialMovement } from '../../src/types/index.ts'

test('Caja incluye los tres egresos y distingue correcciones y mensualidades', () => {
  const rows = [
    {type:'expense',amountCents:-20000},
    {type:'expense',amountCents:-5000},
    {type:'loan_disbursement',amountCents:-20000},
    {type:'contribution_income',amountCents:20000},
    {type:'contribution_income',category:'anulacion_mensualidad',amountCents:-20000},
  ] as FinancialMovement[]
  assert.deepEqual(rows.filter(outgoing),rows.slice(0,3))
  assert.equal(movementLabel(rows[3]),'Mensualidad')
  assert.equal(reportLabel('branchId'),'Agencia')
  assert.equal(reportCell(13050,'monthlyFeeCents'),130.5)
})
