import React, { useEffect, useMemo, useState } from 'react'
import { Search, Plus, Truck, Edit3, Power, AlertCircle, CheckCircle2 } from 'lucide-react'
import type { DriverDirectoryEntry, UserProfile } from '../../types/index.ts'
import {
  filterDriversAndVehicles,
  manageOperationalDriverThroughBackend,
  subscribeOperationalDrivers,
} from '../../services/driverRegistryService.ts'
import { QuickCreateDriverModal } from './OperationalDriversModal.tsx'
import { isOperationalAdmin } from '../auth/operationalRoles.ts'
import { readableError } from '../../utils/readableError.ts'

interface OperationalDriversManagementViewProps {
  currentUser: UserProfile
  currentBranchId: string
}

const BRANCH_LABELS: Record<string, string> = {
  punata: 'Punata',
  cochabamba: 'Cochabamba',
  both: 'Ambas agencias',
}

export const OperationalDriversManagementView: React.FC<OperationalDriversManagementViewProps> = ({
  currentUser,
  currentBranchId,
}) => {
  const [drivers, setDrivers] = useState<DriverDirectoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingDriver, setEditingDriver] = useState<DriverDirectoryEntry | null>(null)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const canToggleStatus = isOperationalAdmin(currentUser) || currentUser.role === 'encargado_agencia'

  useEffect(() => {
    setLoading(true)
    const unsubscribe = subscribeOperationalDrivers(
      (list) => {
        setDrivers(list)
        setLoading(false)
      },
      () => {
        setFeedback({ type: 'error', text: 'No se pudo cargar el registro de conductores y móviles.' })
        setLoading(false)
      },
      { includeInactive: true },
    )
    return () => unsubscribe()
  }, [])

  const filteredDrivers = useMemo(() => {
    const byStatus = showInactive ? drivers : drivers.filter((d) => d.isActive)
    return filterDriversAndVehicles(byStatus, searchTerm)
  }, [drivers, showInactive, searchTerm])

  const handleToggleStatus = async (driver: DriverDirectoryEntry) => {
    const driverId = driver.driverId || driver.uid
    const nextActive = !driver.isActive
    setBusyId(driverId)
    setFeedback(null)
    try {
      await manageOperationalDriverThroughBackend({
        action: 'set_status',
        driverId,
        isActive: nextActive,
        syncVehicleStatus: true,
      })
      setFeedback({
        type: 'success',
        text: nextActive
          ? `Conductor "${driver.fullName}" reactivado.`
          : `Conductor "${driver.fullName}" desactivado sin borrar su historial.`,
      })
    } catch (err) {
      setFeedback({ type: 'error', text: readableError(err, 'No se pudo actualizar el estado del conductor.') })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <Truck className="w-5 h-5 text-[#064e3b]" />
              Conductores y Móviles Operativos
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Registro administrativo independiente para encomiendas. Estos conductores no necesitan cuenta de acceso al sistema y son distintos al padrón de afiliados.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditingDriver(null)
              setModalOpen(true)
            }}
            className="px-4 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] rounded-xl text-xs font-extrabold shadow flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            Nuevo conductor y móvil
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            className={`mt-4 p-3 rounded-xl border flex items-center gap-2 text-xs font-semibold ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-red-700" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar por nombre, número de móvil o placa..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:ring-2 focus:ring-[#064e3b] focus:outline-none"
            />
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="rounded border-slate-300 text-[#064e3b] focus:ring-[#064e3b]"
            />
            Mostrar inactivos
          </label>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Cargando conductores y móviles...</div>
        ) : filteredDrivers.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No se encontraron conductores o móviles que coincidan con la búsqueda.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] font-bold">
                <tr>
                  <th className="py-3 px-4">Móvil</th>
                  <th className="py-3 px-4">Placa</th>
                  <th className="py-3 px-4">Conductor</th>
                  <th className="py-3 px-4">Teléfono</th>
                  <th className="py-3 px-4">Ámbito</th>
                  <th className="py-3 px-4">Tipo / Estado</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredDrivers.map((d) => {
                  const id = d.driverId || d.uid
                  const mobile = d.mobileNumber || d.assignedMobileNumber || '—'
                  const plate = d.plate || d.assignedVehiclePlate || '—'
                  const branchLabel = BRANCH_LABELS[d.branchId || 'both'] || d.branchId || 'Ambas agencias'
                  return (
                    <tr key={id} className={d.isActive ? 'hover:bg-slate-50' : 'bg-slate-50/60 opacity-75'}>
                      <td className="py-3 px-4 font-extrabold text-[#064e3b] whitespace-nowrap">
                        {mobile !== '—' ? `Móvil ${mobile}` : 'Sin móvil'}
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-slate-800 whitespace-nowrap">{plate}</td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{d.fullName}</div>
                        {d.notes && <div className="text-[11px] text-slate-500">{d.notes}</div>}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{d.phone || 'Sin teléfono'}</td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{branchLabel}</td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="flex flex-wrap gap-1">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              d.isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {d.isActive ? 'Activo' : 'Inactivo'}
                          </span>
                          {d.hasAuthAccount && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                              Con cuenta histórica
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingDriver(d)
                              setModalOpen(true)
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold inline-flex items-center gap-1"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Editar
                          </button>
                          {canToggleStatus && (
                            <button
                              type="button"
                              disabled={busyId === id}
                              onClick={() => void handleToggleStatus(d)}
                              className={`px-2.5 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 disabled:opacity-50 ${
                                d.isActive
                                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200'
                                  : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200'
                              }`}
                            >
                              <Power className="w-3.5 h-3.5" />
                              {d.isActive ? 'Desactivar' : 'Reactivar'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <QuickCreateDriverModal
        isOpen={modalOpen}
        currentUser={currentUser}
        defaultBranchId={currentBranchId}
        editingDriver={editingDriver}
        onClose={() => {
          setModalOpen(false)
          setEditingDriver(null)
        }}
        onSaved={(saved) => {
          setFeedback({
            type: 'success',
            text: `Conductor "${saved.fullName}" (Móvil ${saved.mobileNumber} · ${saved.plate}) guardado correctamente.`,
          })
        }}
      />
    </div>
  )
}
