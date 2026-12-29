import { useEffect, useState } from 'react'
import { observedHttpsCallable } from '../../firebase/observedCallable.ts'
import { functions } from '../../firebase/config'

type Schedule = { day: number; following: boolean; version: number }
const calendar = observedHttpsCallable<Partial<Schedule> & { reason?: string }, Schedule>(functions, 'monthlyDuesCalendar')

export function DuesCalendar({ admin, select }: { admin: boolean; select: (period: string) => void }) {
  const [config, setConfig] = useState<Schedule>()
  const [draft, setDraft] = useState<Schedule>()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let active = true
    calendar({}).then(({ data }) => { if (active) setConfig(data) })
      .catch(() => { if (active) setMessage('No se pudo consultar el calendario. Recargue para volver a intentar.') })
    return () => { active = false }
  }, [])
  if (!config) return <p className="text-sm">{message || 'Consultando calendario…'}</p>
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/La_Paz' }).format(new Date())
  const [year,month] = today.split('-').map(Number)
  const period = new Date(Date.UTC(year, month - 1 - Number(config.following), 1)).toISOString().slice(0,7)
  async function save() {
    if (!draft) return
    setBusy(true)
    try {
      const result = await calendar({ ...draft, reason: reason.trim() })
      setConfig(result.data)
      setMessage('Calendario guardado. Las cuotas ya emitidas conservan sus fechas.')
      setDraft(undefined)
      setReason('')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo guardar el calendario.')
    } finally { setBusy(false) }
  }
  return <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><strong>Calendario de cuotas</strong><p>Vencimiento el día {config.day} del {config.following ? 'mes siguiente' : 'mismo mes'}.</p></div>
      <button type="button" className="rounded-lg bg-emerald-800 px-3 py-2 font-bold text-white" onClick={() => select(period)}>Cobro de este mes · Ver período {period}</button>
      {admin && !draft && <button type="button" className="rounded-lg border border-emerald-800 bg-white px-3 py-2 font-bold" onClick={() => {setDraft(config); setMessage('')}}>Configurar calendario</button>}
    </div>
    {admin && draft && <form className="mt-3 space-y-3 border-t border-emerald-200 pt-3" onSubmit={e => { e.preventDefault(); void save() }}>
      <div className="flex flex-wrap gap-3">
        <label>Día de pago<input className="mt-1 block w-24 rounded border p-2" type="number" min="1" max="31" required value={draft.day || ''} onChange={e => setDraft({...draft, day: Number(e.target.value)})}/></label>
        <label>Vencimiento<select className="mt-1 block rounded border p-2" value={String(draft.following)} onChange={e => setDraft({...draft, following: e.target.value === 'true'})}><option value="true">Mes siguiente</option><option value="false">Mismo mes</option></select></label>
        <label className="min-w-0 flex-1 basis-52">Motivo<input required minLength={5} maxLength={250} className="mt-1 block w-full rounded border p-2" placeholder="Ej. Acuerdo de directiva" value={reason} onChange={e => setReason(e.target.value)}/></label>
      </div>
      <p>Aplica a ambas agencias y solo a cuotas nuevas. Si el día no existe, vence el último día del mes.</p>
      <button disabled={busy} className="rounded-lg bg-emerald-800 px-3 py-2 font-bold text-white">Guardar calendario</button>
      <button type="button" disabled={busy} className="ml-3" onClick={() => {setDraft(undefined); setReason(''); setMessage('')}}>Cancelar</button>
    </form>}
    {message && <p role="status" className="mt-2">{message}</p>}
  </section>
}
