import React, { useEffect, useMemo, useState } from 'react'
import { observedHttpsCallable as httpsCallable } from '../../firebase/observedCallable.ts'
import { functions } from '../../firebase/config'

type InventoryItem = { collection: string; category: string; label: string; deletable: boolean; selectable: boolean; protectedReason: string | null; documentCount?: number }
type CleanupRecord = { path: string; collection: string; category: string; label: string; id: string; recognizedId: string; origin: string; branchId: string | null; date: string | null; status: string | null; amountCents: number; protected: boolean; reason: string | null; autoIncluded: boolean; inclusionReason: string }
type Plan = {
  planId: string; mode: 'selective' | 'full_reset'; modeBlockers: string[]; unknownCollections: { collection: string; documentCount: number; protectedReason: string }[]; operatorUid: string; createdAtIso: string; expiresAtIso: string; categories: string[]; filters: Record<string, unknown>;
  digest: string; state: string; ready: boolean; records: CleanupRecord[]; totalRecords: number; recordsTruncated: boolean;
  exclusions: CleanupRecord[]; exclusionsCount: number; conflictsCount: number;
  conflicts: { path: string | null; id: string | null; reason: string }[]; summaries: Record<string, number>;
  selectedSummaries: Record<string, number>; protectedSummaries: Record<string, number>; financialRelatedCount: number;
  selectedCount: number; autoIncludedCount: number; branchIds: string[]; from: string | null; to: string | null;
  amountCents: number; consequences: string[]; environment: string
}
type Operation = { operationId: string; planId: string; state: string; processed: number; total: number; error: string | null; createdAtIso: string; updatedAtIso: string; leaseUntilMs?: number }
type Inventory = { environment: string; categories: InventoryItem[] }

const inventoryCall = httpsCallable<void, Inventory>(functions, 'getSupportCleanupInventory')
const simulateCall = httpsCallable<Record<string, unknown>, Plan>(functions, 'simulateSupportCleanup')
const getPlanCall = httpsCallable<{ planId: string }, Plan>(functions, 'getSupportCleanupPlan')
const operationsCall = httpsCallable<void, { operations: Operation[] }>(functions, 'listSupportCleanupOperations')
const executeCall = httpsCallable<{ planId: string; digest: string; operationId: string; confirmation: string }, { operationId: string; planId: string; state: string; count: number; digest: string }>(functions, 'executeSupportCleanup')
const restoreCall = httpsCallable<{ operationId: string; confirmation: string }, { operationId: string; state: string; count: number }>(functions, 'restoreSupportCleanup')
const money = (cents: number) => `Bs ${(cents / 100).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const CleanupCenter: React.FC<{ environment?: string; historyOnly?: boolean }> = ({ environment, historyOnly = false }) => {
  const [inventory, setInventory] = useState<Inventory | null>(null)
  const [selectedCategories, setSelectedCategories] = useState<string[]>(['encomiendas'])
  const [cleanupMode, setCleanupMode] = useState<'selective' | 'full_reset'>('selective')
  const [branchId, setBranchId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [status, setStatus] = useState('')
  const [idsText, setIdsText] = useState('')
  const [origin, setOrigin] = useState('all')
  const [dependencyType, setDependencyType] = useState('all')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [lookupId, setLookupId] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [restoreConfirmation, setRestoreConfirmation] = useState('')
  const [operations, setOperations] = useState<Operation[]>([])
  const [restoreId, setRestoreId] = useState('')
  const [retryOperationId, setRetryOperationId] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  const categories = useMemo(() => [...new Map((inventory?.categories || []).map(item => [item.category, item])).values()], [inventory])
  const safelySelectableCategories = [...new Set((inventory?.categories || []).filter(item => item.selectable && item.deletable).map(item => item.category))]
  const allSafeSelected = safelySelectableCategories.length > 0 && safelySelectableCategories.every(category => selectedCategories.includes(category))
  const groups = useMemo(() => {
    const map = new Map<string, InventoryItem[]>()
    for (const item of inventory?.categories || []) map.set(item.category, [...(map.get(item.category) || []), item])
    return map
  }, [inventory])
  const refreshOperations = async () => setOperations((await operationsCall()).data.operations)

  useEffect(() => {
    void inventoryCall().then(result => setInventory(result.data)).catch(error => setMessage(error instanceof Error ? error.message : 'No se pudo cargar el inventario.'))
    void refreshOperations().catch(() => {})
  }, [])

  const simulate = async (mode = cleanupMode, selected = selectedCategories) => {
    setBusy(true); setMessage(''); setPlan(null); setConfirmation('')
    try {
      const ids = idsText.split(/[,\n\r\t ]+/).map(value => value.trim()).filter(Boolean)
      const result = await simulateCall({ mode, categories: selected, branchId: mode === 'full_reset' ? '' : branchId,
        from: mode === 'full_reset' ? '' : from, to: mode === 'full_reset' ? '' : to, status: mode === 'full_reset' ? '' : status,
        ids: mode === 'full_reset' ? [] : ids, origin: mode === 'full_reset' ? 'all' : origin, dependencyType: mode === 'full_reset' ? 'all' : dependencyType })
      setPlan(result.data); setLookupId(result.data.planId)
      setMessage(result.data.state === 'simulado' ? 'Simulación guardada. Revise el conjunto completo antes de ejecutar.' : 'Simulación guardada como bloqueada. Ningún documento se puede eliminar mientras existan conflictos.')
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo simular la limpieza.') }
    finally { setBusy(false) }
  }
  const loadPlan = async () => {
    setBusy(true); setMessage('')
    try { const result = await getPlanCall({ planId: lookupId.trim() }); setPlan(result.data); setConfirmation(''); setMessage('Plan persistente cargado desde el backend.') }
    catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo recuperar el plan.') }
    finally { setBusy(false) }
  }
  const execute = async () => {
    if (!plan) return
    setBusy(true); setMessage('')
    try {
      const operationId = retryOperationId || `clean-${crypto.randomUUID()}`
      const result = await executeCall({ planId: plan.planId, digest: plan.digest, operationId, confirmation })
      setRestoreId(result.data.operationId); setRestoreConfirmation('')
      setRetryOperationId('')
      setMessage(`Operación ${result.data.state}: ${result.data.count} documentos. Respaldo verificado. ID ${result.data.operationId}.`)
      await refreshOperations()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo ejecutar el plan.') }
    finally { setBusy(false) }
  }
  const restore = async () => {
    setBusy(true); setMessage('')
    try {
      const result = await restoreCall({ operationId: restoreId.trim(), confirmation: restoreConfirmation })
      setMessage(`Recuperación ${result.data.state}: ${result.data.count} documentos. Operación ${result.data.operationId}.`)
      await refreshOperations()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo restaurar el respaldo.') }
    finally { setBusy(false) }
  }
  const prepareRetry = async (item: Operation) => {
    setBusy(true); setMessage('')
    try {
      const result = await getPlanCall({ planId: item.planId })
      setPlan(result.data); setLookupId(item.planId); setConfirmation(''); setRetryOperationId(item.operationId)
      setMessage(`Plan cargado para reanudar la operación ${item.operationId}. Confirme nuevamente el mismo conjunto.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : 'No se pudo cargar el plan para reanudar.') }
    finally { setBusy(false) }
  }

  if (historyOnly) return <section className="space-y-4 rounded-xl bg-white p-5 shadow-sm" aria-labelledby="cleanup-history-heading">
    <div className="flex items-center justify-between gap-3"><div><h2 id="cleanup-history-heading" className="text-xl font-bold">Historial de operaciones de limpieza</h2><p className="mt-1 text-sm text-slate-600">Planes y resultados persistentes de esta sesión técnica. Los respaldos recuperables se pueden verificar desde aquí.</p></div><button type="button" disabled={busy} onClick={() => void refreshOperations()} className="rounded border px-3 py-2 text-sm font-semibold">Actualizar</button></div>
    {message && <p role="status" className="rounded bg-amber-50 p-3 text-sm">{message}</p>}
    <ul className="space-y-3">{operations.length ? operations.map(item => <li key={item.operationId} className="rounded-lg border p-4 text-sm"><div className="flex flex-wrap justify-between gap-2"><strong>{item.state}</strong><span>{item.processed}/{item.total} documentos</span></div><p className="mt-1 break-all font-mono text-xs">Operación: {item.operationId}<br />Plan: {item.planId}</p><p className="mt-1 text-xs text-slate-500">Actualizada: {new Date(item.updatedAtIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</p>{item.error && <p className="mt-2 text-rose-800">{item.error}</p>}{item.state === 'fallida_recuperable' && <button type="button" disabled={busy} onClick={() => void prepareRetry(item)} className="mt-2 rounded border px-3 py-1.5 text-xs font-semibold">Reanudar con el mismo ID</button>}</li>) : <li className="rounded border border-dashed p-6 text-center text-sm text-slate-500">No hay operaciones registradas para esta sesión.</li>}</ul>
    <div className="rounded-lg border border-blue-200 bg-blue-50 p-4"><h3 className="font-semibold">Recuperar respaldo</h3><p className="mt-1 text-xs text-slate-700">Restaura únicamente documentos ausentes tras verificar el respaldo. Si encuentra documentos nuevos o modificados, la recuperación se detiene sin sobrescribirlos.</p><label className="mt-3 block text-sm">ID de operación<input className="mt-1 w-full rounded border p-2 font-mono text-xs" value={restoreId} onChange={event => setRestoreId(event.target.value)} /></label><label className="mt-3 block text-sm">Escriba <code>RESTAURAR {restoreId || 'ID'}</code><input className="mt-1 w-full rounded border p-2 font-mono text-xs" value={restoreConfirmation} onChange={event => setRestoreConfirmation(event.target.value)} /></label><button type="button" disabled={busy || !restoreId || restoreConfirmation !== `RESTAURAR ${restoreId}`} onClick={() => void restore()} className="mt-3 rounded border border-blue-700 px-4 py-2 text-sm font-semibold disabled:opacity-40">Verificar y restaurar respaldo</button></div>
  </section>

  return <section className="rounded-xl bg-white p-5 shadow-sm sm:p-6" aria-labelledby="cleanup-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-wider text-emerald-800">Mantenimiento seguro</p><h2 id="cleanup-heading" className="mt-1 text-xl font-bold">Limpieza y restablecimiento de datos</h2><p className="mt-2 max-w-3xl text-sm text-slate-600">La vista previa consulta datos reales del backend en cualquier entorno. Solo se consideran borrables los registros sintéticos con procedencia verificable; los datos reales, desconocidos y financieros se retienen o bloquean. Los usuarios, perfiles, roles, auditoría, respaldos y configuración técnica se excluyen siempre.</p></div>
      <span className={`rounded-full px-3 py-1 text-xs font-bold ${environment === 'emulador' ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-100 text-slate-700'}`}>Entorno: {environment || inventory?.environment || 'comprobando'}</span>
    </div>
    {message && <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{message}</p>}

    <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
      <div className="space-y-4">
        <fieldset disabled={busy} className="rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">A · Seleccionar categorías</legend>
          <div className="mb-3 flex flex-wrap gap-2"><button type="button" disabled={busy || !safelySelectableCategories.length} onClick={() => { setCleanupMode('selective'); setSelectedCategories(safelySelectableCategories); setPlan(null) }} className="rounded border border-emerald-700 px-3 py-1.5 text-xs font-bold text-emerald-900 disabled:opacity-40">Seleccionar todo</button><button type="button" disabled={busy || !selectedCategories.length} onClick={() => { setSelectedCategories([]); setPlan(null) }} className="rounded border px-3 py-1.5 text-xs font-bold disabled:opacity-40">Desmarcar todo</button><span className="self-center text-xs text-slate-600">{allSafeSelected ? 'Todas las categorías habilitadas para limpieza selectiva están marcadas.' : '“Seleccionar todo” marca solo categorías declaradas como candidatas de limpieza selectiva; procedencia desconocida y dependencias no conciliadas siguen bloqueando la ejecución.'}</span></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="text-sm"><span className="font-medium">Categorías</span>
              <div className="mt-2 grid max-h-44 gap-2 overflow-auto rounded border p-2 sm:grid-cols-2">
                {categories.map(category => { const selectable = groups.get(category.category)?.some(item => item.selectable) ?? false; return <label key={category.category} className={`flex items-start gap-2 text-xs ${selectable ? '' : 'text-slate-400'}`}><input type="checkbox" disabled={!selectable} checked={selectedCategories.includes(category.category)} onChange={event => { setSelectedCategories(event.target.checked ? [...selectedCategories, category.category] : selectedCategories.filter(value => value !== category.category)); setPlan(null) }} /><span><strong>{category.category}</strong>{!selectable && <span className="ml-1">· excluida permanentemente</span>}<br />{groups.get(category.category)?.map(item => item.collection).join(', ')}</span></label>})}
              </div>
            </div>
            <label className="text-sm">Agencia<select className="mt-1 w-full rounded border p-2" value={branchId} onChange={event => setBranchId(event.target.value)}><option value="">Todas</option><option value="punata">Punata</option><option value="cochabamba">Cochabamba</option></select></label>
            <label className="text-sm">Desde<input type="date" className="mt-1 w-full rounded border p-2" value={from} onChange={event => setFrom(event.target.value)} /></label>
            <label className="text-sm">Hasta<input type="date" className="mt-1 w-full rounded border p-2" value={to} onChange={event => setTo(event.target.value)} /></label>
            <label className="text-sm">Estado<input maxLength={60} className="mt-1 w-full rounded border p-2" placeholder="Cualquier estado" value={status} onChange={event => setStatus(event.target.value)} /></label>
            <label className="text-sm">Tipo de dependencia<select className="mt-1 w-full rounded border p-2" value={dependencyType} onChange={event => setDependencyType(event.target.value)}><option value="all">Todas</option><option value="manifiesto">Manifiesto</option><option value="sin_dependencias">Sin dependencias</option><option value="financiera">Financiera (solo revisión)</option><option value="operativa">Operativa</option></select></label>
            <label className="text-sm">Procedencia<select className="mt-1 w-full rounded border p-2" value={origin} onChange={event => setOrigin(event.target.value)}><option value="all">Verificados y desconocidos</option><option value="verified">Solo verificados</option><option value="unknown">Origen no verificado</option></select></label>
            <label className="text-sm sm:col-span-2">IDs concretos <span className="font-normal text-slate-500">(separados por coma o espacio)</span><textarea className="mt-1 w-full rounded border p-2 font-mono text-xs" rows={2} placeholder="Código de guía, ID de manifiesto…" value={idsText} onChange={event => setIdsText(event.target.value)} /></label>
          </div>
          <button type="button" disabled={busy || !selectedCategories.length} onClick={() => void simulate()} className="mt-4 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">CALCULAR VISTA PREVIA</button>
          <button type="button" disabled={busy || !safelySelectableCategories.length} onClick={() => { setCleanupMode('full_reset'); setSelectedCategories(safelySelectableCategories); setBranchId(''); setFrom(''); setTo(''); setStatus(''); setIdsText(''); setOrigin('all'); setDependencyType('all'); void simulate('full_reset', safelySelectableCategories) }} className="ml-2 mt-4 rounded-lg border-2 border-amber-700 px-4 py-2.5 text-sm font-bold text-amber-950 disabled:opacity-40">PREPARAR SISTEMA PARA INICIO DE OPERACIONES</button>
          <p className="mt-2 text-xs text-slate-600">“Seleccionar todo” abarca únicamente las categorías candidatas para limpieza selectiva; no fuerza el borrado de datos protegidos ni de origen desconocido. El modo general se prepara por separado en “Preparar sistema para inicio de operaciones” y requiere conciliación integral. Nunca se incluyen usuarios, perfiles o roles, administradores, auditoría, respaldos, recuperación, plantillas oficiales, impresoras ni configuración institucional.</p>
          {(environment || inventory?.environment) !== 'emulador' && <p className="mt-2 text-xs font-semibold text-amber-900">Production: la vista previa está habilitada; la ejecución destructiva permanece bloqueada hasta completar la verificación y autorización de producción.</p>}
        </fieldset>

        <fieldset className="rounded-lg border p-4">
          <legend className="px-1 text-sm font-semibold">Consultar un plan de esta sesión</legend>
          <div className="flex flex-col gap-2 sm:flex-row"><input className="min-w-0 flex-1 rounded border p-2 font-mono text-xs" aria-label="ID de plan guardado" placeholder="ID del plan" value={lookupId} onChange={event => setLookupId(event.target.value)} /><button type="button" disabled={busy || !lookupId.trim()} onClick={() => void loadPlan()} className="rounded border px-3 py-2 text-sm font-semibold disabled:opacity-40">Cargar plan</button></div>
        </fieldset>
      </div>

      <aside className="space-y-4">
        <section className="rounded-lg border bg-slate-50 p-4" aria-label="Colecciones en inventario"><h3 className="font-semibold">Inventario identificado</h3><p className="mt-1 text-xs text-slate-600">Solo guías y manifiestos sintéticos pueden ser candidatos. Las demás entidades se muestran como protegidas. Las colecciones sin clasificar aparecen con conteo real y bloquean el restablecimiento general.</p><ul className="mt-3 max-h-52 space-y-2 overflow-auto text-xs">{(inventory?.categories || []).map(item => <li key={item.collection} className="flex items-start justify-between gap-3 border-t pt-2"><span><strong>{item.collection}</strong>{item.documentCount !== undefined && <> · {item.documentCount} docs</>}<br />{item.label}{item.protectedReason && <span className="block text-slate-500">{item.protectedReason}</span>}</span><span className={item.deletable ? 'text-emerald-800' : 'text-slate-500'}>{item.deletable ? 'candidato' : 'protegida'}</span></li>)}</ul></section>
        <section className="rounded-lg border p-4" aria-label="Operaciones recientes"><div className="flex items-center justify-between"><h3 className="font-semibold">Operaciones recientes</h3><button type="button" disabled={busy} onClick={() => void refreshOperations().catch(() => setMessage('No se pudieron actualizar las operaciones.'))} className="text-xs underline">Actualizar</button></div><ul className="mt-2 space-y-2 text-xs">{operations.length ? operations.map(item => <li key={item.operationId} className="break-all border-t pt-2"><strong>{item.state}</strong> · {item.processed}/{item.total}<br />Operación: {item.operationId}<br />Plan: {item.planId}{item.error && <span className="block text-rose-800">{item.error}</span>}{item.state === 'fallida_recuperable' && <button type="button" disabled={busy} onClick={() => void prepareRetry(item)} className="mt-1 rounded border px-2 py-1 font-semibold">Reanudar con el mismo ID</button>}</li>) : <li className="text-slate-500">No hay operaciones en esta sesión.</li>}</ul></section>
      </aside>
    </div>

    {plan && <div className="mt-5 rounded-xl border-2 border-slate-200 p-4 sm:p-5" aria-label="Vista previa completa del plan">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-lg font-bold">2 · Vista previa del {plan.mode === 'full_reset' ? 'restablecimiento general' : 'conjunto'}</h3><p className="mt-1 break-all font-mono text-xs">Plan {plan.planId} · SHA-256 {plan.digest}</p></div><span className={`rounded-full px-3 py-1 text-xs font-bold ${plan.ready ? 'bg-emerald-100 text-emerald-900' : 'bg-rose-100 text-rose-900'}`}>{plan.state}</span></div>
      {plan.mode === 'full_reset' && <section className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm"><h4 className="font-bold">Preparación para inicio de operaciones</h4><p className="mt-1">El inventario revisa datos operativos, pero preserva cuentas, perfiles, roles, permisos, configuración institucional, agencias, impresoras, plantillas, auditoría, respaldos y recuperación. La ejecución queda bloqueada hasta que las relaciones, los libros financieros y los saldos derivados superen conciliación integral.</p>{plan.modeBlockers.map(item => <p key={item} className="mt-2 font-semibold text-amber-950">{item}</p>)}</section>}
      {plan.unknownCollections.length > 0 && <section className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm"><h4 className="font-bold">Colecciones sin clasificar · bloquean el restablecimiento</h4><ul className="mt-2 space-y-1">{plan.unknownCollections.map(item => <li key={item.collection}><code>{item.collection}</code>: {item.documentCount} documentos · {item.protectedReason}</li>)}</ul></section>}
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4"><div><dt className="text-xs text-slate-500">Categorías</dt><dd className="font-semibold">{plan.categories.join(', ')}</dd></div><div><dt className="text-xs text-slate-500">Registros seleccionados</dt><dd className="font-semibold">{plan.selectedCount}</dd></div><div><dt className="text-xs text-slate-500">Total que se eliminaría</dt><dd className="font-semibold">{plan.totalRecords}</dd></div><div><dt className="text-xs text-slate-500">Dependencias agregadas</dt><dd className="font-semibold">{plan.autoIncludedCount}</dd></div><div><dt className="text-xs text-slate-500">Registros protegidos</dt><dd className="font-semibold">{Object.values(plan.protectedSummaries).reduce((sum, count) => sum + count, 0)}</dd></div><div><dt className="text-xs text-slate-500">Registros financieros relacionados</dt><dd className="font-semibold">{plan.financialRelatedCount}</dd></div><div><dt className="text-xs text-slate-500">Suma bruta de importes (no conciliada)</dt><dd className="font-semibold">{money(plan.amountCents)}</dd></div><div><dt className="text-xs text-slate-500">Agencias afectadas</dt><dd className="font-semibold">{plan.branchIds.join(', ') || 'sin dato'}</dd></div><div><dt className="text-xs text-slate-500">Fechas afectadas</dt><dd className="font-semibold">{plan.from || '—'} → {plan.to || '—'}</dd></div><div><dt className="text-xs text-slate-500">Exclusiones / conflictos</dt><dd className="font-semibold">{plan.exclusionsCount} / {plan.conflictsCount}</dd></div><div className="col-span-2"><dt className="text-xs text-slate-500">Vigencia</dt><dd className="font-semibold">Hasta {new Date(plan.expiresAtIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</dd></div></dl>
      <div className="mt-3 grid gap-3 md:grid-cols-3"><section className="rounded border p-3"><h4 className="text-xs font-bold">Conteo seleccionado</h4><ul className="mt-2 space-y-1 text-xs">{Object.entries(plan.selectedSummaries).map(([collection, count]) => <li key={collection}>{collection}: {count}</li>)}</ul></section><section className="rounded border p-3"><h4 className="text-xs font-bold">Conjunto que se eliminaría</h4><ul className="mt-2 space-y-1 text-xs">{Object.entries(plan.summaries).map(([collection, count]) => <li key={collection}>{collection}: {count}</li>)}</ul></section><section className="rounded border border-amber-200 bg-amber-50 p-3"><h4 className="text-xs font-bold">Protegidos y dependencias retenidas</h4><ul className="mt-2 space-y-1 text-xs">{Object.entries(plan.protectedSummaries).map(([collection, count]) => <li key={collection}>{collection}: {count}</li>)}</ul></section></div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <section><h4 className="font-semibold">Conjunto candidato {plan.ready ? '· listo para validar' : '· retenido por conflictos'}</h4>{plan.recordsTruncated && <p className="mt-1 text-xs text-amber-800">La lista detalla hasta 450 registros; el conteo total del backend sigue siendo {plan.totalRecords}. El plan queda bloqueado si excede el lote permitido.</p>}<ul className="mt-2 max-h-72 space-y-2 overflow-auto">{plan.records.map(record => <li key={record.path} className="break-words rounded border p-3 text-xs"><div className="flex flex-wrap justify-between gap-1"><strong>{record.label} · {record.recognizedId}</strong><span>{record.origin}</span></div><code>{record.path}</code><p className="mt-1">Agencia: {record.branchId || 'sin dato'} · Fecha: {record.date || 'sin dato'} · Estado: {record.status || 'sin estado'} · Importe: {money(record.amountCents)}</p><p className="mt-1 text-slate-600">{record.autoIncluded ? 'Incluido automáticamente' : 'Seleccionado'} · {record.inclusionReason}</p>{record.reason && <p className="mt-1 text-amber-800">{record.reason}</p>}</li>)}{!plan.records.length && <li className="rounded bg-slate-50 p-3 text-sm text-slate-500">No hay registros sintéticos autorizados en el filtro.</li>}</ul></section>
        <section><h4 className="font-semibold">Excluidos, protegidos y conflictos</h4><ul className="mt-2 max-h-72 space-y-2 overflow-auto">{plan.exclusions.map(record => <li key={record.path} className="break-words rounded border border-amber-200 bg-amber-50 p-3 text-xs"><strong>{record.label} · {record.recognizedId}</strong><br /><code>{record.path}</code><p className="mt-1">{record.origin} · {record.branchId || 'sin agencia'} · {money(record.amountCents)}</p><p className="mt-1">{record.reason || record.label}</p></li>)}{plan.conflicts.map((conflict, index) => <li key={`${conflict.path}-${index}`} className="break-words rounded border border-rose-200 bg-rose-50 p-3 text-xs"><strong>Bloqueo: {conflict.id || 'conjunto'}</strong>{conflict.path && <><br /><code>{conflict.path}</code></>}<p className="mt-1">{conflict.reason}</p></li>)}{!plan.exclusions.length && !plan.conflicts.length && <li className="rounded bg-emerald-50 p-3 text-sm text-emerald-900">Sin dependencias incompatibles detectadas.</li>}</ul></section>
      </div>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-slate-700">{plan.consequences.map(item => <li key={item}>{item}</li>)}</ul>
      <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4"><p className="text-sm font-semibold text-rose-950">3 · Respaldo verificado y ejecución por lotes</p><p className="mt-1 text-xs text-rose-900">El servidor volverá a comprobar versión, contenido, procedencia y relaciones; guardará y verificará el respaldo antes de borrar. Solo se usa este plan y el lote se limita a 450 documentos.</p>{retryOperationId && <p className="mt-2 text-xs font-semibold">Reanudación idempotente: se reutilizará {retryOperationId}.</p>}<label className="mt-3 block text-sm">Escriba <code>LIMPIAR {plan.planId}</code> para confirmar<input aria-label="Confirmación exacta del plan" className="mt-1 w-full rounded border p-2 font-mono text-xs" value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label><button type="button" disabled={busy || !plan.ready || (plan.state !== 'simulado' && !retryOperationId) || confirmation !== `LIMPIAR ${plan.planId}` || (environment || inventory?.environment) !== 'emulador'} onClick={() => void execute()} className="mt-3 rounded bg-rose-800 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-40">{retryOperationId ? 'Reanudar operación con respaldo existente' : 'Respaldar y ejecutar limpieza sintética'}</button></div>
    </div>}

    <div className="mt-5 rounded-lg border border-blue-200 bg-blue-50 p-4"><h3 className="font-semibold">4 · Recuperación técnica del respaldo</h3><p className="mt-1 text-xs text-slate-700">La recuperación se limita a documentos respaldados que sigan ausentes. Si encuentra documentos nuevos, se detiene sin sobrescribirlos. No constituye una reversión financiera.</p><label className="mt-3 block text-sm">ID de operación del respaldo<input className="mt-1 w-full rounded border p-2 font-mono text-xs" value={restoreId} onChange={event => setRestoreId(event.target.value)} /></label><label className="mt-3 block text-sm">Escriba <code>RESTAURAR {restoreId || 'ID'}</code><input aria-label="Confirmación exacta de recuperación" className="mt-1 w-full rounded border p-2 font-mono text-xs" value={restoreConfirmation} onChange={event => setRestoreConfirmation(event.target.value)} /></label><button type="button" disabled={busy || !restoreId || restoreConfirmation !== `RESTAURAR ${restoreId}`} onClick={() => void restore()} className="mt-3 rounded border border-blue-700 px-4 py-2 text-sm font-semibold disabled:opacity-40">Verificar y restaurar respaldo</button></div>
  </section>
}
