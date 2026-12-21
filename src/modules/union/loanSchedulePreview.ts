/**
 * Vista previa informativa del cronograma que genera createUnionLoan.
 * El servidor calcula y guarda siempre el cronograma definitivo.
 */
export function buildLoanSchedulePreview(principalCents: number, count: number, firstDueDate: string) {
  if (!Number.isSafeInteger(principalCents) || principalCents <= 0 ||
    !Number.isInteger(count) || count < 1 || count > 120 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(firstDueDate)) return []
  const first = new Date(`${firstDueDate}T00:00:00Z`)
  if (Number.isNaN(first.getTime()) || first.toISOString().slice(0, 10) !== firstDueDate) return []
  const [year, month, day] = firstDueDate.split('-').map(Number)
  const baseCents = Math.floor(principalCents / count)
  const remainder = principalCents % count
  return Array.from({ length: count }, (_, index) => {
    const target = month - 1 + index
    const targetYear = year + Math.floor(target / 12)
    const targetMonth = target % 12
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
    const dueDate = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
    return { sequence: index + 1, dueDate, amountCents: baseCents + (index < remainder ? 1 : 0) }
  })
}
