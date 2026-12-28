import React, { useState } from 'react'
import { Printer, X } from 'lucide-react'
import type { CashShiftHandover } from '../../types/index.ts'
import { formatCurrencyBob } from '../../domain/parcelEngine.ts'
import { printEngine } from '../../services/printing/printEngineService.ts'

export const CashShiftHandoverReceipt: React.FC<{ handover: CashShiftHandover; onClose: () => void }> = ({ handover, onClose }) => {
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const print = async () => {
    setPrinting(true)
    setError('')
    try {
      await printEngine.printDocument(printEngine.buildFromCashShiftHandover(handover))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo abrir la impresión del comprobante.')
    } finally {
      setPrinting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-slate-950/60 p-3 sm:p-5 flex items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="handover-receipt-title">
      <section className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-center justify-between gap-3 bg-[#064e3b] px-4 py-3 text-white">
          <div><h2 id="handover-receipt-title" className="font-extrabold">Comprobante de cambio de turno</h2><p className="text-xs text-emerald-100">{handover.handoverNumber}</p></div>
          <button onClick={onClose} className="rounded-lg p-1 hover:bg-white/10" aria-label="Cerrar comprobante"><X className="h-5 w-5" /></button>
        </header>
        <div className="max-h-[70vh] overflow-y-auto bg-slate-100 p-4">
          <article className="mx-auto w-full max-w-[320px] border border-slate-300 bg-white p-4 font-mono text-[11px] text-slate-900 shadow-sm">
            <img src="/brand/expreso-punata-logo-thermal.png" alt="Logotipo Expreso Punata" className="mx-auto mb-2 h-11 w-auto max-w-[170px] object-contain" />
            <h3 className="text-center text-sm font-black">EXPRESO PUNATA</h3>
            <p className="text-center text-xs font-extrabold">COMPROBANTE DE CAMBIO DE TURNO</p>
            <p className="text-center">{handover.handoverNumber}</p>
            <hr className="my-2 border-dashed border-slate-400" />
            <p><b>Sucursal:</b> {handover.branchId}</p>
            <p><b>Fecha y hora:</b> {new Date(handover.timestampIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</p>
            <p><b>Responsable saliente:</b> {handover.outgoingOperatorName}</p>
            <p><b>Turno saliente:</b> {handover.outgoingShiftId}</p>
            <p><b>Responsable entrante:</b> {handover.incomingOperatorName}</p>
            <p><b>Turno entrante:</b> {handover.incomingShiftId}</p>
            <p><b>Registró:</b> {handover.initiatedByName}</p>
            <hr className="my-2 border-dashed border-slate-400" />
            <p><b>Efectivo esperado:</b> {formatCurrencyBob(handover.expectedCashCents, true)}</p>
            <p><b>Efectivo recibido:</b> {handover.receivedCashCents == null ? 'Sin conteo' : formatCurrencyBob(handover.receivedCashCents, true)}</p>
            <p className="font-black"><b>Diferencia:</b> {handover.differenceCents == null ? 'Sin verificar' : formatCurrencyBob(handover.differenceCents, true)}</p>
            {handover.notes && <p className="mt-2"><b>Observaciones:</b> {handover.notes}</p>}
            <hr className="my-2 border-dashed border-slate-400" />
            <p className="text-center font-bold">La transferencia de efectivo entre turnos no es un ingreso ni un egreso.</p>
            <p className="mt-2 text-center text-[9px]">DOCUMENTO OPERATIVO INTERNO · NO ES FACTURA FISCAL</p>
          </article>
        </div>
        {error && <p role="alert" className="px-4 pt-3 text-sm font-semibold text-red-700">{error}</p>}
        <footer className="flex justify-end gap-2 border-t border-slate-200 bg-white p-3">
          <button onClick={onClose} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700">Cerrar</button>
          <button disabled={printing} onClick={print} className="inline-flex items-center gap-2 rounded-xl bg-[#064e3b] px-4 py-2 text-sm font-extrabold text-white disabled:opacity-60"><Printer className="h-4 w-4 text-[#facc15]" />{printing ? 'Preparando…' : 'Imprimir / Reimprimir'}</button>
        </footer>
      </section>
    </div>
  )
}
