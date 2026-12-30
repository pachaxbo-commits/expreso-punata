import { subscribeVehicles } from '../../services/dispatchService'
import type { Vehicle } from '../../types'
import React, { useState, useEffect } from 'react'
import { X, Truck, UserCheck, AlertCircle, Save } from 'lucide-react'
import type { DriverDirectoryEntry, UserProfile } from '../../types/index.ts'
import {
  manageOperationalDriverThroughBackend,
  type OperationalDriverBranchScope,
} from '../../services/driverRegistryService.ts'
import { validateOptionalPhone } from '../../domain/shipmentValidation.ts'
import { isOperationalAdmin } from '../auth/operationalRoles.ts'
import { readableError } from '../../utils/readableError.ts'

interface QuickCreateDriverModalProps {
  isOpen: boolean
  currentUser: UserProfile
  defaultBranchId?: string
  editingDriver?: DriverDirectoryEntry | null
  onClose: () => void
  onSaved: (result: {
    driverId: string
    vehicleId: string | null
    fullName: string
    mobileNumber: string
    plate: string
    phone: string
    branchId: string
  }) => void
}

export const QuickCreateDriverModal: React.FC<QuickCreateDriverModalProps> = ({
  isOpen,
  currentUser,
  defaultBranchId = 'both',
  editingDriver = null,
  onClose,
  onSaved,
}) => {
  const isEditing = Boolean(editingDriver)
  const canEditIdentity = !isEditing || isOperationalAdmin(currentUser) || currentUser.role === 'encargado_agencia'

  const [fullName, setFullName] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const selectedVehicle = vehicles.find(v => v.id === vehicleId)
  const vehicleScope = selectedVehicle?.operatingScope || selectedVehicle?.branchId
  useEffect(() => {
    if (isOpen && !editingDriver) return subscribeVehicles(setVehicles)
  }, [isOpen, editingDriver])
  const [mobileNumber, setMobileNumber] = useState('')
  const [plate, setPlate] = useState('')
  const [phone, setPhone] = useState('')
  const [branchId, setBranchId] = useState<OperationalDriverBranchScope>('both')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    if (editingDriver) {
      setFullName(editingDriver.fullName || '')
      setMobileNumber(editingDriver.mobileNumber || editingDriver.assignedMobileNumber || '')
      setPlate(editingDriver.plate || editingDriver.assignedVehiclePlate || '')
      setPhone(editingDriver.phone || '')
      const scope = editingDriver.branchId
      setBranchId(scope === 'punata' || scope === 'cochabamba' || scope === 'both' ? scope : 'both')
      setNotes(editingDriver.notes || '')
    } else {
      setFullName('')
      setMobileNumber('')
      setPlate('')
      setVehicleId('')
      setPhone('')
      setBranchId(
        defaultBranchId === 'punata' || defaultBranchId === 'cochabamba'
          ? defaultBranchId
          : 'both',
      )
      setNotes('')
    }
  }, [isOpen, editingDriver, defaultBranchId])

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (canEditIdentity) {
      if (fullName.trim().length < 3) {
        setError('Ingresa el nombre completo del conductor (mínimo 3 caracteres).')
        return
      }
      if (!mobileNumber.trim()) {
        setError('Ingresa el número de móvil.')
        return
      }
      if (plate.trim().length < 4) {
        setError('Ingresa la placa del vehículo (mínimo 4 caracteres).')
        return
      }
    }

    const phoneValidation = validateOptionalPhone(phone)
    if (!phoneValidation.valid) {
      setError(phoneValidation.error || 'Teléfono inválido.')
      return
    }

    setSaving(true)
    try {
      const driverData = canEditIdentity
        ? {
            fullName: fullName.trim(),
            existingVehicleId: !editingDriver && vehicleId ? vehicleId : null,
            mobileNumber: mobileNumber.trim(),
            plate: plate.trim().toUpperCase(),
            phone: phoneValidation.normalized,
            branchId,
            notes: notes.trim(),
          }
        : {
            phone: phoneValidation.normalized,
            notes: notes.trim(),
          }

      const result = await manageOperationalDriverThroughBackend({
        action: isEditing ? 'update' : 'create',
        driverId: editingDriver?.driverId || editingDriver?.uid,
        driverData,
      })

      onSaved({
        driverId: result.driverId,
        vehicleId: result.vehicleId ?? editingDriver?.vehicleId ?? null,
        fullName: result.driver?.fullName || fullName.trim(),
        mobileNumber: result.driver?.mobileNumber || mobileNumber.trim(),
        plate: result.driver?.plate || plate.trim().toUpperCase(),
        phone: result.driver?.phone ?? phoneValidation.normalized,
        branchId: result.driver?.branchId || branchId,
      })
      onClose()
    } catch (err) {
      setError(readableError(err, 'No se pudo guardar el conductor y móvil.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-driver-modal-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
        <div className="bg-[#064e3b] text-white px-5 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#facc15] text-[#064e3b] flex items-center justify-center">
              <Truck className="w-4 h-4" />
            </div>
            <div>
              <h3 id="quick-driver-modal-title" className="text-sm font-extrabold">
                {isEditing ? 'Editar conductor y móvil' : 'Nuevo conductor y móvil'}
              </h3>
              <p className="text-[11px] text-emerald-100">
                Registro operativo sin cuenta de acceso al sistema
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar formulario de conductor"
            className="p-1 rounded-lg hover:bg-emerald-800 text-emerald-200 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-3.5">
          {error && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!canEditIdentity && (
            <p className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
              Solo Encargado de Agencia o Administración puede cambiar nombre, móvil o placa. Puedes actualizar teléfono y observaciones.
            </p>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Nombre completo del conductor *
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              disabled={!canEditIdentity}
              placeholder="Ej. Juan Carlos Mamani"
              required
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b] focus:outline-none disabled:bg-slate-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            {!editingDriver && <label className="col-span-full block text-xs font-bold">Móvil del conductor
              <select className="mt-1 block w-full rounded-xl border p-2" value={vehicleId} onChange={e => {
                const chosen = vehicles.find(v => v.id === e.target.value)
                setVehicleId(chosen?.id || '')
                const scope = chosen?.operatingScope || chosen?.branchId
                if (scope === 'punata' || scope === 'cochabamba') setBranchId(scope)
                setMobileNumber(chosen?.mobileNumber || '')
                setPlate(chosen?.plate || '')
              }}>
                <option value="">Registrar un móvil nuevo</option>
                {vehicles.filter(v => v.status === 'active').map(v => <option key={v.id} value={v.id}>Usar móvil {v.mobileNumber} · {v.plate} {v.assignedDriverName ? '(compartido)' : ''}</option>)}
              </select>
              <span className="block mt-1 font-normal">Si otro conductor usa el mismo auto, elija su móvil. Se conserva el titular.</span>
            </label>}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Nº de móvil *
              </label>
              <input
                type="text"
                value={mobileNumber} readOnly={!!vehicleId && !editingDriver}
                onChange={(e) => setMobileNumber(e.target.value)}
                disabled={!canEditIdentity}
                placeholder="Ej. 14"
                required
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b] focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Placa del vehículo *
              </label>
              <input
                type="text"
                value={plate} readOnly={!!vehicleId && !editingDriver}
                onChange={(e) => setPlate(e.target.value.toUpperCase())}
                disabled={!canEditIdentity}
                placeholder="Ej. 4055-XYZ"
                required
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl uppercase focus:ring-2 focus:ring-[#064e3b] focus:outline-none disabled:bg-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Teléfono (opcional)
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Ej. 71712345"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Agencia / ámbito
              </label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value as OperationalDriverBranchScope)}
                disabled={!canEditIdentity || vehicleScope === 'punata' || vehicleScope === 'cochabamba'}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b] focus:outline-none disabled:bg-slate-100"
              >
                <option value="both">Ambas agencias</option>
                <option value="punata">Punata</option>
                <option value="cochabamba">Cochabamba</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Observaciones (opcional)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. Turno mañana, detalles del vehículo..."
              maxLength={300}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] text-xs font-extrabold rounded-xl shadow flex items-center gap-1.5 disabled:opacity-50"
            >
              {isEditing ? <Save className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
              <span>{saving ? 'Guardando...' : isEditing ? 'Guardar cambios' : 'Registrar y usar'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
