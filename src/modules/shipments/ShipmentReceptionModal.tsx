import React, { useEffect, useState } from 'react'
import { X, CheckCircle2, AlertTriangle, PackageCheck, Truck } from 'lucide-react'
import type { Shipment } from '../../types/index.ts'
import { receiveShipmentAtDestinationThroughBackend } from '../../services/dispatchService.ts'
import { readableError } from '../../utils/readableError.ts'

interface ShipmentReceptionModalProps {
  isOpen: boolean
  shipment: Shipment | null
  onClose: () => void
  onReceived: (shipmentId: string, newStatus: string, receivedPackages: number, receivedAtIso: string) => void
}

export const ShipmentReceptionModal: React.FC<ShipmentReceptionModalProps> = ({
  isOpen,
  shipment,
  onClose,
  onReceived,
}) => {
  const expectedPackages = shipment?.packageCount || 1
  const [receivedPackages, setReceivedPackages] = useState<number>(expectedPackages)
  const [condition, setCondition] = useState<'good' | 'damaged' | 'missing'>('good')
  const [showIssueFields, setShowIssueFields] = useState(false)
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen || !shipment) return
    setReceivedPackages(shipment.packageCount || 1)
    setCondition('good')
    setShowIssueFields(false)
    setNotes('')
    setError(null)
  }, [isOpen, shipment])

  if (!isOpen || !shipment) return null

  const hasDiscrepancy = receivedPackages !== expectedPackages || condition !== 'good'

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!Number.isInteger(receivedPackages) || receivedPackages < 0) {
      setError('Ingresa una cantidad válida de bultos recibidos.')
      return
    }
    if (hasDiscrepancy && notes.trim().length < 5) {
      setError('Si hubo diferencia de bultos o daño visible, escribe una breve observación (mínimo 5 caracteres).')
      return
    }
    setSubmitting(true)
    try {
      const res = await receiveShipmentAtDestinationThroughBackend({
        shipmentId: shipment.id,
        receivedPackages,
        condition,
        notes: hasDiscrepancy || notes.trim() ? notes.trim() : '',
      })
      onReceived(res.shipmentId, res.status, res.receivedPackages, res.receivedAtIso)
      onClose()
    } catch (err) {
      setError(readableError(err, 'No se pudo confirmar la recepción de la encomienda.'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reception-modal-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
        <div className="bg-[#064e3b] text-white px-5 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#facc15] text-[#064e3b] flex items-center justify-center">
              <PackageCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 id="reception-modal-title" className="text-sm font-extrabold">
                Confirmar llegada física
              </h3>
              <p className="text-[11px] text-emerald-100 font-mono">
                Guía {shipment.trackingCode}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar confirmación de recepción"
            className="p-1 rounded-lg hover:bg-emerald-800 text-emerald-200 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4">
          {error && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-800">
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
            <div>Ruta: <strong>{shipment.originCity} → {shipment.destinationCity}</strong></div>
            <div>Destinatario: <strong>{shipment.recipient?.name}</strong></div>
            <div>Remitente: <strong>{shipment.sender?.name}</strong></div>
            {shipment.assignedVehicle && (
              <div className="flex items-center gap-1.5 text-emerald-900 font-semibold pt-1">
                <Truck className="w-3.5 h-3.5" />
                <span>
                  Móvil {shipment.assignedVehicle.mobileNumber} ({shipment.assignedVehicle.vehiclePlate}) · {shipment.assignedVehicle.driverName}
                </span>
              </div>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase text-emerald-900">Bultos esperados</div>
              <div className="text-2xl font-black font-mono text-[#064e3b]">{expectedPackages}</div>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-emerald-900 mb-1">Bultos recibidos</label>
              <input
                type="number"
                min="0"
                step="1"
                value={receivedPackages}
                onChange={(e) => {
                  const val = Math.max(0, parseInt(e.target.value, 10) || 0)
                  setReceivedPackages(val)
                  if (val !== expectedPackages) setShowIssueFields(true)
                }}
                className="w-24 px-3 py-1.5 text-lg font-black font-mono text-center border border-emerald-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
              />
            </div>
          </div>

          {!showIssueFields && !hasDiscrepancy ? (
            <button
              type="button"
              onClick={() => setShowIssueFields(true)}
              className="text-xs font-bold text-amber-800 hover:underline"
            >
              ¿Hubo diferencia de bultos, faltante o daño? Registrar observación
            </button>
          ) : (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
              <div>
                <label className="block text-[11px] font-bold text-amber-950 mb-1">Estado físico recibido</label>
                <select
                  value={condition}
                  onChange={(e) => setCondition(e.target.value as 'good' | 'damaged' | 'missing')}
                  className="w-full px-3 py-2 text-xs font-semibold border border-amber-300 rounded-xl bg-white"
                >
                  <option value="good">Conforme (sin daños)</option>
                  <option value="damaged">Con daños visibles</option>
                  <option value="missing">Faltante / no llegó</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-amber-950 mb-1">
                  Observación {hasDiscrepancy ? '(obligatoria)' : '(opcional)'}
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={500}
                  placeholder="Describe brevemente la diferencia de bultos o el estado encontrado..."
                  className="w-full px-3 py-2 text-xs border border-amber-300 rounded-xl bg-white"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold rounded-xl shadow flex items-center gap-1.5 disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4 text-[#facc15]" />
              {submitting ? 'Confirmando...' : 'Confirmar RECIBIDO'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
