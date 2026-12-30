import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, Check, RefreshCw, ShieldCheck, UserCheck, UserX } from 'lucide-react'
import type { UnionMember, UnionSportsAttendance, UnionSportsEvent } from '../../types/index.ts'
import {
  completeUnionSportsEventThroughBackend,
  createUnionSportsEventThroughBackend,
  decideUnionSportsJustificationThroughBackend,
  listUnionSportsEventsThroughBackend,
  requestUnionSportsJustificationThroughBackend,
  setUnionSportsAttendanceThroughBackend,
} from '../../services/unionService.ts'
import { formatCurrencyBob } from '../../domain/parcelEngine.ts'
import { readableError } from '../../utils/readableError.ts'
import { memberMatchesSearch, unionCard, unionField, unionLabel, unionPrimary } from './UnionFormUi.tsx'

const attendanceLabels: Record<UnionSportsAttendance, string> = {
  pending: 'Pendiente de control', present: 'Presente', late: 'Tardanza', absent: 'Ausente', exempt: 'Exento autorizado',
}
function fineFor(event: UnionSportsEvent, mark: UnionSportsAttendance) {
  const amount = mark === 'absent' ? event.finePolicy?.absentFineCents : mark === 'late' ? event.finePolicy?.lateFineCents : 0
  return amount && Number.isSafeInteger(amount) && amount > 0 ? amount : 0
}

const attendanceTone: Record<UnionSportsAttendance, string> = {
  pending: 'text-slate-600', present: 'text-emerald-700', late: 'text-amber-700', absent: 'text-red-700', exempt: 'text-blue-700',
}
const makeKey = (prefix: string) => `${prefix}-${crypto.randomUUID()}`

export const UnionSportsView: React.FC<{
  members: UnionMember[]
  canManage: boolean
  canDecide: boolean
}> = ({ members, canManage, canDecide }) => {
  const [events, setEvents] = useState<UnionSportsEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [memberFilter, setMemberFilter] = useState('')
  const [eventFilter, setEventFilter] = useState('')
  const [customRates,setCustomRates] = useState(false)
  const [lateRate,setLateRate] = useState('')
  const [absentRate,setAbsentRate] = useState('')
  const [dateFilter, setDateFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [justificationReasons, setJustificationReasons] = useState<Record<string, string>>({})
  const [memberSearch, setMemberSearch] = useState('')
  const [attendancePending, setAttendancePending] = useState<{ event: UnionSportsEvent; memberId: string; attendance: UnionSportsAttendance } | null>(null)
  const [form, setForm] = useState({ date: '', scheduledTime: '09:00', activityName: '', place: '', notes: '', memberIds: [] as string[] })
  const createOperationRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const visibleMembers = members.filter((member) => member.status === 'active' && memberMatchesSearch(member, memberSearch))

  const reload = useCallback(async () => {
    setLoading(true); setError('')
    try {
      setEvents(await listUnionSportsEventsThroughBackend({
        ...(eventFilter ? { eventId: eventFilter } : {}),
        ...(memberFilter ? { memberId: memberFilter } : {}),
        ...(dateFilter ? { startDate: dateFilter, endDate: dateFilter } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter as 'scheduled' | 'completed' } : {}),
      }))
    } catch (e: unknown) { setError(readableError(e, 'No se pudieron consultar las jornadas deportivas.')) }
    finally { setLoading(false) }
  }, [memberFilter, eventFilter, dateFilter, statusFilter])
  useEffect(() => { void reload() }, [reload])

  const visibleEvents = useMemo(() => events, [events])
  const createEvent = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('')
    try {
      const payload = { ...form, ...(customRates ? {eventRates: {lateFineCents:Math.round(Number(lateRate)*100), absentFineCents:Math.round(Number(absentRate)*100)}} : {}) }
      const fingerprint = JSON.stringify(payload)
      if (!createOperationRef.current || createOperationRef.current.fingerprint !== fingerprint) createOperationRef.current = { fingerprint, key: makeKey('sports-event') }
      await createUnionSportsEventThroughBackend({ ...payload, idempotencyKey: createOperationRef.current.key })
      setNotice('Jornada creada y afiliados convocados. La asistencia quedó pendiente de control.')
      setForm((current) => ({ ...current, activityName: '', place: '', notes: '', memberIds: [] }))
      setMemberSearch('')
      setCustomRates(false); setLateRate(''); setAbsentRate('')
      createOperationRef.current = null
      await reload()
    } catch (e: unknown) { setError(readableError(e, 'No se pudo crear la jornada.')) }
    finally { setSaving(false) }
  }

  const setAttendance = async (event: UnionSportsEvent, memberId: string, attendance: UnionSportsAttendance) => {
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await setUnionSportsAttendanceThroughBackend({ eventId: event.id, memberId, attendance, reason: 'Registro de asistencia', idempotencyKey: makeKey('sports-attendance') })
      setNotice(result.financialReviewRequired ? 'Asistencia actualizada. La multa ya tiene pagos y requiere revisión financiera autorizada.' : result.fineId && fineFor(event, attendance) ? 'Asistencia registrada con multa de ' + formatCurrencyBob(fineFor(event, attendance), true) : 'Asistencia actualizada. No se generó una nueva multa.')
      await reload()
    } catch (e: unknown) { setError(readableError(e, 'No se pudo actualizar la asistencia.')) }
    finally { setSaving(false) }
  }

  const requestJustification = async (event: UnionSportsEvent, memberId: string) => {
    const key = `${event.id}:${memberId}`
    const reason = (justificationReasons[key] || '').trim()
    if (reason.length < 3) { setError('Describe el motivo de la justificación.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      await requestUnionSportsJustificationThroughBackend({ eventId: event.id, memberId, reason, requestDate: new Date().toLocaleDateString('en-CA'), idempotencyKey: makeKey('sports-justification') })
      setJustificationReasons((current) => ({ ...current, [key]: '' }))
      setNotice('Justificación registrada. No concede exención hasta la decisión del Directorio.')
      await reload()
    } catch (e: unknown) { setError(readableError(e, 'No se pudo registrar la justificación.')) }
    finally { setSaving(false) }
  }

  const decideJustification = async (event: UnionSportsEvent, memberId: string, justificationId: string, decision: 'approved' | 'rejected') => {
    setSaving(true); setError(''); setNotice('')
    try {
      const result = await decideUnionSportsJustificationThroughBackend({ eventId: event.id, memberId, justificationId, decision, idempotencyKey: makeKey('sports-decision') })
      setNotice(decision === 'approved'
        ? result.financialReviewRequired ? 'Exención autorizada. La multa ya tiene pagos; la situación financiera requiere revisión autorizada.' : 'Exención autorizada por el Directorio; la deuda impaga fue anulada sin movimiento de Caja.'
        : 'Justificación rechazada por el Directorio. Se conserva la asistencia registrada.')
      await reload()
    } catch (e: unknown) { setError(readableError(e, 'No se pudo guardar la decisión del Directorio.')) }
    finally { setSaving(false) }
  }

  const completeEvent = async (event: UnionSportsEvent) => {
    setSaving(true); setError(''); setNotice('')
    try {
      await completeUnionSportsEventThroughBackend({ eventId: event.id, idempotencyKey: makeKey('sports-complete') })
      setNotice('Jornada completada. El historial de asistencia quedó disponible.')
      await reload()
    } catch (e: unknown) { setError(readableError(e, 'No se pudo completar la jornada.')) }
    finally { setSaving(false) }
  }

  return <div className="space-y-4">
    {canManage && <form onSubmit={(event) => void createEvent(event)} className={unionCard + ' space-y-4'}>
      <div><h3 className="text-lg font-extrabold text-emerald-950">Crear jornada deportiva</h3><p className="text-sm text-slate-600">Los campos con * son obligatorios.</p></div>
      <fieldset className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
        <label className="font-bold"><input type="checkbox" checked={customRates} onChange={e=>setCustomRates(e.target.checked)}/> Definir multas para esta jornada</label>
        {customRates ? <div className="grid gap-2 sm:grid-cols-2">
          <label>Tardanza (Bs)<input type="number" required min="0" step="0.01" className={unionField} value={lateRate} onChange={e=>setLateRate(e.target.value)}/></label>
          <label>Ausencia (Bs)<input type="number" required min="0" step="0.01" className={unionField} value={absentRate} onChange={e=>setAbsentRate(e.target.value)}/></label>
          <p>Escriba 0 si no corresponde multa. Cobre en Multas después de confirmar la falta.</p>
        </div> : <p>Se usará la tarifa vigente. Sin tarifa, la asistencia no genera deuda. Para una jornada ya creada sin tarifa, registre la multa una sola vez en Multas → Deportes.</p>}
        <p>Pendiente de control deja la marca sin definir y anula la multa automática sin pagos. No devuelve dinero.</p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className={unionLabel}>Fecha *<input required type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={unionField} /></label>
        <label className={unionLabel}>Hora programada *<input required type="time" value={form.scheduledTime} onChange={(e) => setForm({ ...form, scheduledTime: e.target.value })} className={unionField} /></label>
        <label className={unionLabel}>Actividad *<input required maxLength={200} value={form.activityName} onChange={(e) => setForm({ ...form, activityName: e.target.value })} className={unionField} placeholder="Ej. Campeonato de fútbol" /></label>
        <label className={unionLabel}>Lugar (opcional)<input maxLength={300} value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} className={unionField} /></label>
      </div>
      <fieldset className="space-y-3 rounded-lg border border-slate-300 p-3">
        <legend className={unionLabel}>Afiliados convocados *</legend>
        <div className="flex flex-wrap items-center gap-2">
          <label className={unionLabel + ' min-w-0 basis-full sm:flex-1 sm:basis-auto'}><span className="sr-only">Buscar afiliados activos</span><input type="search" placeholder="Buscar por nombre o código" value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} className={unionField} /></label>
          <button type="button" onClick={() => setForm((current) => ({ ...current, memberIds: Array.from(new Set([...current.memberIds, ...visibleMembers.map((m) => m.id)])).slice(0, 300) }))} className="rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-emerald-900">Seleccionar todos los resultados</button>
          <button type="button" onClick={() => setForm((current) => ({ ...current, memberIds: [] }))} className="rounded-lg border border-slate-400 px-3 py-2 text-sm font-bold">Deseleccionar todos</button>
        </div>
        <p role="status" className="text-sm font-bold text-emerald-900">{form.memberIds.length} convocados · {visibleMembers.length} resultados</p>
        <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-300">
          {visibleMembers.length ? visibleMembers.map((member) => <label key={member.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-2 text-sm text-slate-900 hover:bg-emerald-50">
            <input type="checkbox" className="h-4 w-4 accent-emerald-700" checked={form.memberIds.includes(member.id)} disabled={form.memberIds.length >= 300 && !form.memberIds.includes(member.id)}
              onChange={(e) => setForm((current) => ({ ...current, memberIds: e.target.checked ? [...current.memberIds, member.id] : current.memberIds.filter((id) => id !== member.id) }))} />
            {member.memberNumber} · {member.fullName}</label>) : <p className="p-3 text-sm text-slate-600">Sin resultados.</p>}
        </div>
        <p className="text-xs text-slate-600">Seleccionar resultados añade los visibles hasta un máximo de 300. La búsqueda conserva las selecciones.</p>
      </fieldset>
      <label className={unionLabel}>Observaciones (opcional)<textarea maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={unionField} /></label>
      <button disabled={saving || form.memberIds.length === 0} className={unionPrimary}><Check className="h-4 w-4" />{saving ? 'Guardando…' : 'Crear y convocar'}</button>
    </form>}

    <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-white p-3">
      <label className="text-xs font-bold">Afiliado<select value={memberFilter} onChange={(e) => setMemberFilter(e.target.value)} className="mt-1 block rounded border p-2"><option value="">Todos</option>{members.map((member) => <option key={member.id} value={member.id}>{member.memberNumber} · {member.fullName}</option>)}</select></label>
      <label className="text-xs font-bold">Jornada<select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} className="mt-1 block rounded border p-2"><option value="">Todas</option>{events.map((event) => <option key={event.id} value={event.id}>{event.date} · {event.activityName}</option>)}</select></label>
      <label className="text-xs font-bold">Fecha<input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="mt-1 block rounded border p-2" /></label>
      <label className="text-xs font-bold">Estado<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="mt-1 block rounded border p-2"><option value="all">Todas</option><option value="scheduled">Programada</option><option value="completed">Completada</option></select></label>
    </div>
    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</p>}
    {loading ? <div className="p-8 text-center text-sm text-slate-500"><RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin" />Cargando jornadas…</div> : visibleEvents.length === 0 ? <div className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-slate-500"><CalendarDays className="mx-auto mb-2 h-5 w-5" />No hay jornadas para los filtros seleccionados.</div> : <div className="space-y-4">{visibleEvents.map((event) => {
      const allControlled = event.participants.length > 0 && event.participants.every((participant) => participant.attendance !== 'pending')
      return <article key={event.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50 p-4"><div><h3 className="font-extrabold text-emerald-950">{event.activityName}</h3><p className="mt-1 text-xs text-slate-600">{event.date} · {event.scheduledTime}{event.place ? ` · ${event.place}` : ''} · {event.participantCount} convocados</p>{event.notes && <p className="mt-1 text-xs text-slate-600">{event.notes}</p>}</div><div className="flex items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold ${event.status === 'completed' ? 'bg-slate-200 text-slate-700' : 'bg-blue-100 text-blue-800'}`}>{event.status === 'completed' ? 'COMPLETADA' : 'PROGRAMADA'}</span>{canManage && event.status === 'scheduled' && <button type="button" disabled={!allControlled || saving} onClick={() => void completeEvent(event)} className="rounded-lg bg-[#064e3b] px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Completar jornada</button>}</div></header>
        <p className="px-4 py-2 text-sm font-semibold text-emerald-950">{event.finePolicy
          ? `Multas de esta jornada · Tardanza: ${formatCurrencyBob(fineFor(event, 'late'), true)} · Ausencia: ${formatCurrencyBob(fineFor(event, 'absent'), true)}`
          : 'Sin tarifa de multas. Registrar asistencia no genera deuda.'}</p>
        <div className="divide-y divide-slate-100">{event.participants.map((participant) => {
          const key = `${event.id}:${participant.memberId}`
          return <section key={participant.memberId} className="space-y-3 p-4">
            <div className="space-y-2">
              <div><strong className="text-sm">{participant.memberNumber} · {participant.memberName}</strong><p className={'mt-1 text-xs font-bold ' + attendanceTone[participant.attendance]}>{attendanceLabels[participant.attendance]}</p></div>
              {canManage && <div className="flex flex-wrap gap-2" aria-label="Registrar asistencia">
                {(['present', 'late', 'absent', 'pending'] as UnionSportsAttendance[]).map((attendance) => <button key={attendance} type="button"
                  aria-pressed={participant.attendance === attendance} disabled={saving || participant.attendance === 'exempt' && !canDecide}
                  onClick={() => {
                    if (participant.attendance === attendance) return
                    if (attendance === 'late' || attendance === 'absent' || participant.attendance === 'late' || participant.attendance === 'absent' || participant.sportsFine)
                      setAttendancePending({ event, memberId: participant.memberId, attendance })
                    else void setAttendance(event, participant.memberId, attendance)
                  }}
                  className={'rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-50 ' + (participant.attendance === attendance ? 'border-emerald-800 bg-emerald-800 text-white' : 'border-slate-400 bg-white text-slate-800 hover:bg-emerald-50')}>
                  {attendanceLabels[attendance]}</button>)}
                {participant.attendance === 'exempt' && <span className="rounded-lg bg-blue-100 px-3 py-2 text-xs font-bold text-blue-800">Exento autorizado</span>}
              </div>}
              {attendancePending?.event.id === event.id && attendancePending.memberId === participant.memberId && <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
                <p className="font-bold">{participant.memberNumber} · {participant.memberName} · {attendanceLabels[attendancePending.attendance]}</p>
                {['absent', 'late'].includes(attendancePending.attendance) && Date.parse(event.date + 'T' + event.scheduledTime + '-04:00') > Date.now() &&
                  <p className="font-bold text-red-800">La jornada aún no comenzó. Verifique la fecha y hora antes de confirmar.</p>}
                <p>{participant.sportsFine?.paidCents
                  ? 'Hay pagos registrados. Se conservarán para revisión financiera.'
                  : fineFor(event, attendancePending.attendance)
                    ? 'La multa quedará en ' + formatCurrencyBob(fineFor(event, attendancePending.attendance), true) + '.'
                    : participant.sportsFine && participant.sportsFine.status !== 'voided'
                      ? 'Se anulará la multa pendiente de esta jornada.'
                      : 'Solo se registrará la asistencia, sin multa.'}</p>
                <div className="mt-2 flex flex-wrap gap-2"><button type="button" disabled={saving} className={unionPrimary} onClick={() => {
                  const pending = attendancePending; setAttendancePending(null)
                  if (pending) void setAttendance(pending.event, pending.memberId, pending.attendance)
                }}>{attendancePending.attendance === 'absent' ? 'Confirmar ausencia' : attendancePending.attendance === 'late' ? 'Confirmar tardanza' : attendancePending.attendance === 'pending' ? 'Volver a pendiente' : 'Confirmar asistencia'}</button><button type="button" onClick={() => setAttendancePending(null)} className="rounded-lg border border-slate-400 px-3 py-2">Cancelar</button></div>
              </div>}
            </div>
            {participant.sportsFine && <div className={`rounded-lg border p-3 text-xs ${participant.sportsFine.financialReviewRequired ? 'border-red-300 bg-red-50' : 'border-amber-200 bg-amber-50'}`}><div className="flex flex-wrap items-center justify-between gap-2"><strong>Multa deportiva {participant.sportsFine.fineNumber}</strong><span>Importe {formatCurrencyBob(participant.sportsFine.amountCents, true)} · Pagado {formatCurrencyBob(participant.sportsFine.paidCents, true)} · Saldo {formatCurrencyBob(participant.sportsFine.balanceCents, true)}</span></div><p className="mt-1">Estado: {participant.sportsFine.status === 'voided' ? 'Anulada por corrección' : participant.sportsFine.status === 'paid' ? 'Pagada' : participant.sportsFine.status === 'partial' ? 'Parcialmente pagada' : 'Pendiente'} · Visible en Multas y en la ficha del afiliado.</p>{participant.sportsFine.financialReviewRequired && <p className="mt-1 font-bold text-red-800">Requiere una decisión financiera autorizada. No se borraron pagos ni movimientos.</p>}</div>}
            {canManage && <details className="rounded-lg border p-3"><summary className="cursor-pointer text-xs font-bold">Registrar justificación deportiva</summary><div className="mt-2 flex flex-col gap-2 sm:flex-row"><input value={justificationReasons[key] || ''} onChange={(e) => setJustificationReasons((current) => ({ ...current, [key]: e.target.value }))} maxLength={1500} placeholder="Motivo de la justificación" className="min-w-0 flex-1 rounded border p-2 text-xs" /><button type="button" disabled={saving} onClick={() => void requestJustification(event, participant.memberId)} className="rounded-lg border border-emerald-700 px-3 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50">Registrar solicitud</button></div></details>}
            {participant.justifications?.map((justification) => <div key={justification.id} className="rounded-lg border border-blue-100 bg-blue-50/50 p-3 text-xs"><div className="flex flex-wrap items-center justify-between gap-2"><strong>Justificación: {justification.reason}</strong><span className="font-bold">{justification.status === 'pending' ? 'Pendiente del Directorio' : justification.status === 'approved' ? 'Aprobada' : 'Rechazada'}</span></div><p className="mt-1 text-slate-600">Registrada {justification.requestDate} por {justification.requestedByName}{justification.decisionByName ? ` · Decidió ${justification.decisionByName} el ${justification.decisionAtIso?.slice(0, 10)}` : ''}{justification.decisionNotes ? ` · ${justification.decisionNotes}` : ''}</p>{canDecide && justification.status === 'pending' && <div className="mt-2 flex gap-2"><button type="button" disabled={saving} onClick={() => void decideJustification(event, participant.memberId, justification.id, 'approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 font-bold text-white disabled:opacity-50"><ShieldCheck className="h-3.5 w-3.5" />Aprobar exención</button><button type="button" disabled={saving} onClick={() => void decideJustification(event, participant.memberId, justification.id, 'rejected')} className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-3 py-2 font-bold text-red-800 disabled:opacity-50"><UserX className="h-3.5 w-3.5" />Rechazar</button></div>}</div>)}
            {participant.attendanceHistory?.length > 0 && <details><summary className="cursor-pointer text-xs font-bold text-slate-600">Historial de asistencia ({participant.attendanceHistory.length})</summary><ul className="mt-2 space-y-1 text-xs text-slate-600">{participant.attendanceHistory.map((entry, index) => <li key={`${entry.changedAtIso}-${index}`}>{entry.changedAtIso.slice(0, 16).replace('T', ' ')} · {attendanceLabels[entry.attendance]} · {entry.changedByName}{entry.reason ? ` · ${entry.reason}` : ''}</li>)}</ul></details>}
          </section>
        })}</div>
        {event.participants.length > 0 && <footer className="flex gap-2 border-t bg-slate-50 p-3 text-[11px] text-slate-600"><UserCheck className="h-4 w-4" />Las personas no convocadas no reciben estado ni multa por esta jornada.</footer>}
      </article>
    })}</div>}
  </div>
}
