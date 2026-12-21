import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLoanSchedulePreview } from '../../src/modules/union/loanSchedulePreview.ts'

test('distributes cent remainders in the first installments', () => {
  const schedule = buildLoanSchedulePreview(10001, 3, '2024-01-31')
  assert.deepEqual(schedule.map((item) => item.amountCents), [3334, 3334, 3333])
  assert.deepEqual(schedule.map((item) => item.dueDate), ['2024-01-31', '2024-02-29', '2024-03-31'])
  assert.equal(schedule.reduce((sum, item) => sum + item.amountCents, 0), 10001)
})

test('rejects invalid inputs and respects the installment range', () => {
  assert.deepEqual(buildLoanSchedulePreview(0, 1, '2026-01-01'), [])
  assert.deepEqual(buildLoanSchedulePreview(100, 0, '2026-01-01'), [])
  assert.deepEqual(buildLoanSchedulePreview(100, 121, '2026-01-01'), [])
  assert.deepEqual(buildLoanSchedulePreview(100, 1, '2026-02-30'), [])
  assert.equal(buildLoanSchedulePreview(12000, 120, '2026-12-01').length, 120)
})
