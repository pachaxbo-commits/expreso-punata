import React, { useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, Banknote, CheckCircle2, LoaderCircle, ShieldCheck, UsersRound } from 'lucide-react'
import type { CashShift, CashShiftHandover } from '../../types/index.ts'
import { formatCurrencyBob, parseBobToCents } from '../../domain/parcelEngine.ts'
import { handoverCashShiftThroughBackend, listCashHandoverOperators, type CashHandoverOperator } from '../../services/cashService.ts'

interface CashShiftHandoverModalProps {
  shift: CashShift
  branchId: string
  onClose: () => void
  onSuccess: (handover: CashShiftHandover, incomingShift: CashShift) => void
}

export const CashShiftHandoverModal: React.FC<CashShiftHandoverModalProps> = ({ shift, branchId, onClose, onSuccess }) => {
  const [operators, setOperators] = useState<CashHandoverOperator[]>([])
  const [selectedUid, setSelectedUid] = useState('')
  const [password, setPassword] = useState('')
  const [cashInput, setCashInput] = useState('')
  const [notes, setNotes] = useState('')
  const [isLoadingOperators, setIsLoadingOperators] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [authError, setAuthError] = useState('')

  useEffect(() => {
    let active = true
    listCashHandoverOperators(branchId)
      .then((result) => { if (active) setOperators(result) })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'No se pudieron cargar los responsables.') })
      .finally(() => { if (active) setIsLoadingOperators(false) })
    return () => { active = false }
  }, [branchId])

  const selectedOperator = useMemo(() => operators.find((operator) => operator.uid === selectedUid), [operators, selectedUid])
  const receivedCashCents = cashInput.trim() ? (parseBobToCents(cashInput) ?? -1) : null
  const differenceCents = (receivedCashCents ?? 0) - (shift.expectedCashCents || 0)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setAuthError('')
    if (!selectedOperator) { setError('Selecciona al operador que recibirá la Caja.'); return }
    if (receivedCashCents !== null && (!Number.isSafeInteger(receivedCashCents) || receivedCashCents < 0)) { setError('Ingresa un efectivo contado válido.'); return }
    if (!password) { setAuthError('El operador entrante debe confirmar con su contraseña.'); return }
    setIsSubmitting(true)
    try {
      const idempotencyKey = globalThis.crypto?.randomUUID?.() || `handover-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
      const result = await handoverCashShiftThroughBackend({
        branchId,
        shiftId: shift.id,
        incomingOperatorUid: selectedOperator.uid,
        incomingEmail: selectedOperator.email,
        incomingPassword: password,
        receivedCashCents,
        notes,
        idempotencyKey,
      })
      if (!result.incomingShift) throw new Error('El servidor no devolvió el turno que recibió la Caja. Solicita revisión antes de operar.')
      setPassword('')
      onSuccess(result.handover, result.incomingShift)
    } catch (cause: unknown) {
      const message = cause instanceof Error ? cause.message : 'No se pudo completar el cambio de turno.'
      if (/contraseña|autentic|credencial|coincide/i.test(message)) setAuthError(message)
      else setError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[70] overflow-y-auto bg-slate-950/60 p-3 sm:p-6 flex items-center justify-center" role="dialog" aria-modal="true" aria-labelledby="cash-handover-title">
      <form onSubmit={submit} className="w-full max-w-xl rounded-2xl border border-emerald-900/20 bg-white shadow-2xl overflow-hidden">
        <header className="flex items-center gap-3 bg-[#064e3b] px-5 py-4 text-white">
          <div className="rounded-xl bg-[#facc15] p-2 text-[#064e3b]"><ArrowLeftRight className="h-5 w-5" /></div>
          <div className="min-w-0 flex-1">
            <h2 id="cash-handover-title" className="font-extrabold">Cambio de turno</h2>
            <p className="text-xs text-emerald-100">La Caja seguirá abierta con el nuevo responsable.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-sm font-bold hover:bg-white/10" aria-label="Cerrar">✕</button>
        </header>

        <div className="space-y-4 p-4 sm:p-5">
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
            <div><p className="text-[11px] font-bold uppercase text-slate-500">Responsable saliente</p><p className="mt-1 font-bold text-slate-900">{shift.operatorName}</p><p className="text-xs text-slate-600">Turno {shift.shiftNumber || shift.id}</p></div>
            <div><p className="text-[11px] font-bold uppercase text-slate-500">Inicio del turno</p><p className="mt-1 font-semibold text-slate-800">{new Date(shift.openedAt).toLocaleString('es-BO', { dateStyle: 'short', timeStyle: 'short' })}</p><p className="text-xs text-slate-600">Efectivo esperado: {formatCurrencyBob(shift.expectedCashCents || 0, true)}</p></div>
          </div>

          <label className="block">
            <span className="mb-1.5 flex items-center gap-2 text-sm font-bold text-slate-800"><UsersRound className="h-4 w-4 text-emerald-700" /> Responsable entrante</span>
            <select required value={selectedUid} onChange={(event) => setSelectedUid(event.target.value)} disabled={isLoadingOperators || operators.length === 0} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-3 text-sm text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20">
              <option value="">{isLoadingOperators ? 'Cargando responsables…' : operators.length ? 'Seleccionar operador registrado' : 'No hay otro operador activo autorizado'}</option>
              {operators.map((operator) => <option key={operator.uid} value={operator.uid}>{operator.fullName} · {operator.role}</option>)}
            </select>
            {selectedOperator && <span className="mt-1 block text-xs text-slate-600">Cuenta registrada: {selectedOperator.email}</span>}
          </label>

          <label className="block">
            <span className="mb-1.5 flex items-center gap-2 text-sm font-bold text-slate-800"><Banknote className="h-4 w-4 text-emerald-700" /> Efectivo contado (Bs, opcional)</span>
            <input placeholder="Sin conteo" inputMode="decimal" value={cashInput} onChange={(event) => setCashInput(event.target.value)} className="w-full rounded-xl border border-slate-300 px-3 py-3 text-lg font-extrabold text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20" />
            <span className={`mt-1 block text-xs font-semibold ${differenceCents === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>Esperado {formatCurrencyBob(shift.expectedCashCents || 0, true)} · {receivedCashCents === null ? 'Sin conteo se traspasa el saldo del sistema.' : 'Diferencia ' + formatCurrencyBob(differenceCents, true)}</span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-bold text-slate-800">Observaciones <span className="font-normal text-slate-500">(opcional)</span></span>
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} maxLength={1000} className="w-full resize-y rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20" />
          </label>

          <section className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-amber-950"><ShieldCheck className="h-4 w-4" /> Confirmación individual del responsable entrante</h3>
            <p className="mt-1 text-xs text-amber-900">El nuevo operador debe autenticarse con su propia cuenta. Después del cambio, cierre la sesión saliente y entre con la nueva cuenta.</p>
            <label className="mt-3 block"><span className="mb-1 block text-xs font-bold text-amber-950">Contraseña de {selectedOperator?.fullName || 'operador entrante'}</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-amber-500/30" /></label>
          </section>

          {authError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{authError}</p>}
          {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{error}</p>}

          <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:justify-end">
            <button type="button" disabled={isSubmitting} onClick={onClose} className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancelar</button>
            <button type="submit" disabled={isSubmitting || isLoadingOperators || !operators.length} className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#064e3b] px-4 py-2.5 text-sm font-extrabold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60">
              {isSubmitting ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4 text-[#facc15]" />}
              Confirmar cambio y entregar Caja
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
