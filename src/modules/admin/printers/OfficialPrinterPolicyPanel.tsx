import React, { useEffect, useState } from 'react'
import { loadOfficialPrinterPolicy, saveOfficialPrinterPolicy, type OfficialPrinterPolicy, type OfficialPrinterSettings } from '../../../services/printing/printerPolicyService.ts'

export const OfficialPrinterPolicyPanel: React.FC<{ branchId: string }> = ({ branchId }) => {
  const [policy, setPolicy] = useState<OfficialPrinterPolicy | null>(null)
  const [settings, setSettings] = useState<OfficialPrinterSettings>({ defaultPaperFormat: '80mm', allowCut: false, defaultGuideCopies: 2 })
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = async () => {
    const result = await loadOfficialPrinterPolicy(branchId)
    setPolicy(result); setSettings(result.settings)
  }
  useEffect(() => { setPolicy(null); setMessage(''); void refresh().catch(() => setMessage('No se pudo consultar la configuración oficial compartida.')) }, [branchId])
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage('')
    try {
      if (!policy?.canEdit) throw new Error('El perfil no tiene permiso para modificar la política compartida.')
      const result = await saveOfficialPrinterPolicy({ branchId, settings, expectedVersion: policy.version, reason })
      setMessage(`Política oficial guardada · versión ${result.version}.`); setReason(''); setConfirmed(false); await refresh()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo guardar la política oficial.') }
    finally { setBusy(false) }
  }
  return <section className="rounded-xl border border-blue-200 bg-blue-50/60 p-4" aria-labelledby="printer-policy-title">
    <div><h3 id="printer-policy-title" className="font-bold">Configuración oficial compartida · {branchId === 'punata' ? 'Punata' : 'Cochabamba'}</h3><p className="mt-1 text-xs text-slate-700">Se guarda centralmente por agencia y se aplica como política predeterminada de impresión. Plantillas y copias oficiales tienen historial compartido. La impresora física, conexión USB y driver se conservan localmente en esta computadora.</p></div>
    <form onSubmit={event => void save(event)} className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
      <label>Formato predeterminado<select disabled={!policy || busy} className="mt-1 w-full rounded border p-2 disabled:bg-slate-100" value={settings.defaultPaperFormat} onChange={event => setSettings({ ...settings, defaultPaperFormat: event.target.value as OfficialPrinterSettings['defaultPaperFormat'] })}><option value="58mm">58 mm</option><option value="80mm">80 mm</option></select></label>
      <label>Copias de guía predeterminadas<select disabled={!policy || busy} className="mt-1 w-full rounded border p-2 disabled:bg-slate-100" value={settings.defaultGuideCopies} onChange={event => setSettings({ ...settings, defaultGuideCopies: Number(event.target.value) as 1 | 2 })}><option value={1}>Cliente</option><option value={2}>Cliente + agencia</option></select></label>
      <label className="flex items-center gap-2 pt-5"><input type="checkbox" disabled={!policy || busy} checked={settings.allowCut} onChange={event => setSettings({ ...settings, allowCut: event.target.checked })} />Permitir corte cuando lo admita la estación</label>
      {policy?.canEdit && <><label className="sm:col-span-2">Motivo obligatorio<input required minLength={8} maxLength={240} className="mt-1 w-full rounded border p-2" value={reason} onChange={event => setReason(event.target.value)} /></label><label className="flex items-center gap-2 self-end"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Confirmo el cambio oficial de esta agencia</label><button type="submit" disabled={busy || !confirmed || reason.trim().length < 8} className="rounded bg-blue-800 px-4 py-2 font-semibold text-white disabled:opacity-40 sm:col-span-3">Guardar política compartida</button></>}
    </form>
    {message && <p role="status" className="mt-3 text-xs font-medium">{message}</p>}
    {policy && <details className="mt-3 text-xs"><summary className="cursor-pointer font-semibold">Historial · versión {policy.version}</summary><ul className="mt-2 space-y-1">{policy.history.map(entry => <li key={entry.version}>v{entry.version} · {new Date(entry.timestampIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })} · {entry.reason}</li>)}</ul></details>}
  </section>
}
