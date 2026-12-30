import { useEffect, useState } from 'react'
import type { CashShift, FinancialMovement as Movement } from '../../types'
import { printEngine } from '../../services/printing/printEngineService'
import { getDefaultPrinter } from '../../services/printing/printerProfiles'
import { subscribeShiftMovements } from '../../services/cashService'
import { formatCurrencyBob } from '../../domain/parcelEngine'

import { outgoing, movementLabel } from '../../domain/movementLabels'
export function PrintExpense({movement:m}:{movement:Movement}) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  async function print() {
    setBusy(true)
    setError('')
    try {
      const amount = Math.abs(m.amountCents)
      const result = await printEngine.printDocument({
        documentType:'general_expense_voucher', title:'COMPROBANTE DE EGRESO', subtitle:movementLabel(m),
        branchId:m.branchId,branchName:m.branchId === 'punata' ? 'Punata' : 'Cochabamba',operatorName:m.operatorName || 'Sin registro',
        documentNumber:m.receiptNumber || m.id, timestampIso:m.timestamp || '',items:[{quantity:1,description:m.concept}],
        financials:{amountCents:amount,totalBob:amount/100,subtotalBob:amount/100,paymentMethod:m.paymentMethod==='none' ? undefined : m.paymentMethod,
          paymentConditionLabel:({cash:'Efectivo',qr:'Pago QR',transfer:'Transferencia',none:'Sin método registrado'} as Record<string,string>)[m.paymentMethod] || 'Registrado'},
        footerNotes:['Turno '+m.shiftId],
      },getDefaultPrinter(m.branchId))
      if(!result.success) throw Error(result.message)
    } catch(e) { setError(e instanceof Error ? e.message : 'Revise la impresora.') } finally {setBusy(false)}
  }
  return <><button type="button" disabled={busy} className="rounded border border-emerald-700 bg-white px-2 py-1 text-xs font-bold text-emerald-800" onClick={()=>void print()}>Imprimir egreso</button>{error && <p role="alert">{error}</p>}</>
}
export function ShiftExpenses({shift,onClose}:{shift:CashShift;onClose:()=>void}) {
  const [items,setItems]=useState<Movement[]>()
  const [error,setError]=useState(false)
  useEffect(()=>subscribeShiftMovements(shift.id,shift.branchId,setItems,()=>setError(true)),[shift.id,shift.branchId])
  const expenses=items?.filter(outgoing)
  return <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 text-left" role="dialog" aria-label="Egresos del turno">
    <div className="max-h-[90dvh] w-full max-w-xl overflow-auto rounded-xl bg-white p-4 whitespace-normal">
      <button className="float-right font-bold" onClick={onClose}>Cerrar</button><h3 className="font-bold">Egresos del turno ({expenses?.length ?? '…'})</h3>
      {error ? 'No se pudo consultar este turno.' : !expenses ? 'Consultando…' : !expenses.length ? 'Sin egresos.' : expenses.map(m=><div className="my-3 border-t py-2" key={m.id}>
        <p>{m.timestamp && new Date(m.timestamp).toLocaleString('es-BO',{timeZone:'America/La_Paz'})} · {movementLabel(m)} · {formatCurrencyBob(Math.abs(m.amountCents),true)}</p>
        <p className="mb-2">{m.concept}</p><PrintExpense movement={m}/></div>)}
    </div></div>
}
