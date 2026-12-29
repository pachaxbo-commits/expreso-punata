import { getDefaultPrinter } from '../../services/printing/printerProfiles'
import { readableError } from '../../utils/readableError.ts'
import { isOperationalAdmin } from '../auth/operationalRoles'
import React, { useEffect, useState } from 'react'
import {
  X,
  Package,
  MapPin,
  User,
  Phone,
  FileText,
  Truck,
  Boxes,
  Printer,
  ShieldCheck,
  Edit3,
  History,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Save,
  PackageCheck,
  Settings,
} from 'lucide-react'
import { parcelLabels } from './parcelLabels'
import { subscribeVehicles } from '../../services/dispatchService'
import { buildTransportPairOptions, subscribeOperationalDrivers } from '../../services/driverRegistryService'
import type { DriverDirectoryEntry, Vehicle, ParcelItem, Shipment, UserProfile } from '../../types'
import { formatStorageLocation } from '../../utils/storageLocation.ts'
import { formatCurrencyBob } from '../../domain/parcelEngine'
import {
  getFriendlyShipmentStatusLabel,
  isShipmentPendingDestinationReception,
  isShipmentReadyForCounterDelivery,
} from '../../domain/shipmentValidation.ts'
import { printShipmentGuidePdf, printDeliveryProofPdf } from '../../services/pdfService'
import { printEngine } from '../../services/printing/printEngineService'
import { cancelShipmentThroughBackend, updateShipmentThroughBackend } from '../../services/shipmentService'
import { shipmentStatusAfterIncident, type ReportedIncidentType } from '../../domain/shipmentIncidentStatus.ts'
import { fetchShipmentContacts, registerShipmentContact, reportShipmentIncident } from '../../services/incidentService'
import type { ShipmentContact, ShipmentContactMethod, ShipmentContactResult } from '../../types'

interface ShipmentDetailModalProps {
  shipment: Shipment | null
  localTransfer?: React.ReactNode
  transfer?: React.ReactNode
  isOpen: boolean
  onClose: () => void
  currentUser: UserProfile
  currentBranchId: string
  onShipmentUpdated?: (updated: Shipment) => void
  onReceiveShipment?: (shipment: Shipment) => void
  onDeliverShipment?: (shipment: Shipment) => void
}

const REPORTABLE_INCIDENTS = ['uncollected', 'returned', 'lost', 'damaged', 'exceptional_delivery'] as const satisfies readonly ReportedIncidentType[]
const isReportedIncidentType = (value: string): value is ReportedIncidentType => REPORTABLE_INCIDENTS.some(option => option === value)
const CONTACT_METHOD_LABELS: Record<ShipmentContactMethod, string> = { phone: 'Llamada', whatsapp: 'WhatsApp', sms: 'SMS', other: 'Otro' }
const CONTACT_RESULT_LABELS: Record<ShipmentContactResult, string> = { answered: 'Respondió', no_answer: 'No respondió', wrong_number: 'Número incorrecto', pickup_commitment: 'Compromiso de retiro' }

export const ShipmentDetailModal: React.FC<ShipmentDetailModalProps> = ({
  shipment,
  localTransfer,
  transfer,
  isOpen,
  onClose,
  currentUser,
  currentBranchId,
  onShipmentUpdated,
  onReceiveShipment,
  onDeliverShipment,
}) => {
  const [activeTab, setActiveTab] = useState<'info' | 'history' | 'edit' | 'incidents' | 'contacts'>('info')
  const [showTechnicalPanel, setShowTechnicalPanel] = useState(false)
  const [incidentType, setIncidentType] = useState<ReportedIncidentType>('damaged')
  const [incidentDesc, setIncidentDesc] = useState('')
  const [incidentResponsible, setIncidentResponsible] = useState('')
  const [incidentEvidenceUrl, setIncidentEvidenceUrl] = useState('')
  const [isSubmittingIncident, setIsSubmittingIncident] = useState(false)
  const [incidentSuccess, setIncidentSuccess] = useState<string | null>(null)
  const [showCancelDialog, setShowCancelDialog] = useState(false)
  const [cancellationReason, setCancellationReason] = useState('')
  const [cancellationError, setCancellationError] = useState<string | null>(null)
  const [isCancelling, setIsCancelling] = useState(false)
  const [contacts, setContacts] = useState<ShipmentContact[]>([])
  const [contactMethod, setContactMethod] = useState<ShipmentContactMethod>('phone')
  const [contactResult, setContactResult] = useState<ShipmentContactResult>('no_answer')
  const [contactNotes, setContactNotes] = useState('')
  const [contactLoading, setContactLoading] = useState(false)
  const [contactMessage, setContactMessage] = useState<string | null>(null)


  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [editSuccess, setEditSuccess] = useState<string | null>(null)

  // Estados del formulario de edición
  const [editSenderName, setEditSenderName] = useState('')
  const [editSenderPhone, setEditSenderPhone] = useState('')
  const [editSenderDoc, setEditSenderDoc] = useState('')
  const [editRecipientName, setEditRecipientName] = useState('')
  const [editRecipientPhone, setEditRecipientPhone] = useState('')
  const [editRecipientDoc, setEditRecipientDoc] = useState('')
  const [editDeliveryAddress, setEditDeliveryAddress] = useState('')
  const [editHandlingNotes, setEditHandlingNotes] = useState('')
  const [editPriceBob, setEditPriceBob] = useState('')
  const [editItems, setEditItems] = useState<ParcelItem[]>([])
  const [baseline, setBaseline] = useState<Shipment | null>(null)
  const [mode, setMode] = useState<Shipment['deliveryType']>('agency')
  const [pair, setPair] = useState('')
  const [drivers, setDrivers] = useState<DriverDirectoryEntry[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  useEffect(() => {
    if (!isOpen || activeTab !== 'edit' || currentBranchId !== shipment?.originBranchId) return
    const stopDrivers = subscribeOperationalDrivers(setDrivers)
    const stopVehicles = subscribeVehicles(setVehicles)
    return () => { stopDrivers(); stopVehicles() }
  }, [isOpen, activeTab, currentBranchId, shipment?.originBranchId])
  const patchItem = (index: number, patch: Partial<ParcelItem>) =>
    setEditItems(list => list.map((item, i) => i === index ? { ...item, ...patch } : item))
  const [rectificationReason, setRectificationReason] = useState('')

  useEffect(() => {
    if (!shipment?.id || localTransfer) return
    fetchShipmentContacts(shipment.id, currentBranchId).then(setContacts).catch(() => setContacts([]))
  }, [shipment?.id, currentBranchId, localTransfer])

  const handleRegisterContact = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!shipment) return
    if (contactNotes.trim().length > 500) { setContactMessage('Las observaciones no pueden superar 500 caracteres.'); return }
    try {
      setContactLoading(true)
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
      const response = await registerShipmentContact({ shipmentId: shipment.id, method: contactMethod, result: contactResult, notes: contactNotes, idempotencyKey: key })
      setContacts((current) => [response.contact, ...current])
      setContactNotes('')
      setContactMessage('Gestión de contacto registrada correctamente.')
    } catch (err: unknown) {
      setContactMessage(readableError(err, 'No se pudo registrar la gestión de contacto.'))
    } finally { setContactLoading(false) }
  }


  const handleReportIncident = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!shipment) return
    if (!incidentDesc.trim() || incidentDesc.trim().length < 10) {
      alert('La descripción debe tener al menos 10 caracteres.')
      return
    }

    try {
      setIsSubmittingIncident(true)
      const res = await reportShipmentIncident({
        shipmentId: shipment.id,
        incidentType,
        description: incidentDesc.trim(),
        responsiblePerson: incidentResponsible.trim(),
        evidenceUrl: incidentEvidenceUrl.trim(),
        branchId: currentBranchId,
      })
      setIncidentSuccess(`Incidencia ${res.incident.incidentNumber} registrada exitosamente.`)
      setIncidentDesc('')
      setIncidentResponsible('')
      setIncidentEvidenceUrl('')
      if (onShipmentUpdated) {
        onShipmentUpdated({
          ...shipment,
          status: shipmentStatusAfterIncident(shipment.status, incidentType),
          hasIncident: true,
          currentIncidentNumber: res.incident.incidentNumber,
        })
      }
    } catch (err: unknown) {
      alert(readableError(err, 'Error registrando incidencia.'))
    } finally {
      setIsSubmittingIncident(false)
    }
  }

  if (!isOpen || !shipment) return null

  const isOriginBranch = currentUser.allowedBranchIds?.includes(shipment.originBranchId) ||
    currentUser.primaryBranchId === shipment.originBranchId ||
    isOperationalAdmin(currentUser)

  const isDestBranch = currentUser.allowedBranchIds?.includes(shipment.destinationBranchId) ||
    currentUser.primaryBranchId === shipment.destinationBranchId ||
    isOperationalAdmin(currentUser)

  const isPaid = shipment.paymentStatus === 'paid'
  // Las guías antiguas guardaban la nota en el primer bulto. Un null explícito indica que se borró.
  const handlingNotes = shipment.handlingNotes === undefined
    ? shipment.items?.[0]?.handlingNotes || ''
    : shipment.handlingNotes || ''
  const isPostDispatch = ['dispatched', 'in_transit', 'received_at_dest', 'stored', 'ready_for_pickup', 'in_delivery', 'delivered'].includes(shipment.status)
  const isDelivered = shipment.status === 'delivered'
  const canEdit = shipment.status !== 'cancelled' && (isOperationalAdmin(currentUser) ||
    ((isOriginBranch || isDestBranch) && (currentUser.role === 'encargado_agencia' || (!isDelivered && currentUser.role === 'secretaria'))))
  const atOrigin = isOriginBranch && currentBranchId === shipment.originBranchId
  const editableCargo = atOrigin && ['received','pending_dispatch'].includes(shipment.status) && !shipment.manifestId &&
    !shipment.assignedVehicle?.manifestId && !shipment.driverCustody && !shipment.receptionRecord && !shipment.deliveryRecord
  const locked = shipment.paymentStatus !== 'pending' || shipment.cashShiftId || shipment.financialMovementId || shipment.paidAt || shipment.paidShiftId
  const canPrice = editableCargo && !locked
  const canMode = canPrice && !shipment.tariffCommercialVersion && !shipment.homeDeliveryFeeCents && shipment.deliveryType !== 'direct_driver'
  const pairs = activeTab === 'edit' ? buildTransportPairOptions(drivers.filter(d => d.branchId === 'both' || d.branchId === shipment.originBranchId), vehicles) : []
  const directHome = shipment.deliveryType === 'home' && currentBranchId === shipment.destinationBranchId &&
    ['received', 'pending_dispatch', 'dispatched', 'in_transit'].includes(shipment.status) &&
    (isOperationalAdmin(currentUser) || ['secretaria', 'encargado_agencia'].includes(currentUser.role))
  const canReceive = isShipmentPendingDestinationReception(shipment.status) && (currentBranchId === shipment.destinationBranchId || isOperationalAdmin(currentUser)) && isDestBranch
  const canDeliver = !isDelivered && isShipmentReadyForCounterDelivery(shipment.status) && (currentBranchId === shipment.destinationBranchId || isOperationalAdmin(currentUser))
  const canCancel = canEdit && canPrice
  const cancelBlock = !atOrigin ? 'Solo puede anular en la agencia de origen.' : locked
    ? 'Hay un cobro o movimiento de caja. Solicite revisión en Caja antes de anular.'
    : 'La guía ya tiene despacho, custodia o recepción. Solicite revisión a administración.'
  const friendlyStatus = getFriendlyShipmentStatusLabel(shipment.status, {
    isOrigin: currentBranchId === shipment.originBranchId,
    isDestination: currentBranchId === shipment.destinationBranchId,
  })

  const dateFormatted = shipment.createdAtIso
    ? new Date(shipment.createdAtIso).toLocaleString('es-BO', {
        timeZone: 'America/La_Paz',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'Fecha reciente'

  const handleStartEdit = () => {
    setEditSenderName(shipment.sender.name || '')
    setEditSenderPhone(shipment.sender.phone || '')
    setEditSenderDoc(shipment.sender.docNumber || '')
    setEditRecipientName(shipment.recipient.name || '')
    setEditRecipientPhone(shipment.recipient.phone || '')
    setEditRecipientDoc(shipment.recipient.docNumber || '')
    setEditDeliveryAddress(shipment.deliveryAddress || '')
    setEditHandlingNotes(handlingNotes)
    setEditPriceBob((shipment.finalAmountCents / 100).toFixed(2))
    setBaseline(shipment)
    setPair('')
    setMode(shipment.deliveryType)
    setEditItems(shipment.items || [])
    setRectificationReason('')
    setEditError(null)
    setEditSuccess(null)
    setActiveTab('edit')
  }

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSubmittingEdit(true)
    setEditError(null)
    setEditSuccess(null)

    try {
      if (editSenderName.trim().length < 2 || editRecipientName.trim().length < 2) {
        throw new Error('El nombre de remitente y destinatario debe tener al menos dos caracteres.')
      }
      if (!editSenderPhone.trim() && !editRecipientPhone.trim() &&
          (shipment.sender.phone?.trim() || shipment.recipient.phone?.trim())) {
        throw new Error('Conserve al menos un teléfono de contacto del remitente o destinatario.')
      }
      if (mode === 'home' && editDeliveryAddress.trim().length < 4) {
        throw new Error('Ingrese la dirección de entrega a domicilio.')
      }
      if ((shipment.sender.docNumber && !editSenderDoc.trim()) ||
          (shipment.recipient.docNumber && !editRecipientDoc.trim())) {
        throw new Error('Para corregir un documento de identidad, ingrese el número correcto.')
      }
      const payload: Parameters<typeof updateShipmentThroughBackend>[0] = {
        trackingCode: shipment.trackingCode,
        sender: {
          name: editSenderName.trim(),
          phone: editSenderPhone.trim(),
          docNumber: editSenderDoc.trim() || undefined,
        },
        recipient: {
          name: editRecipientName.trim(),
          phone: editRecipientPhone.trim(),
          docNumber: editRecipientDoc.trim() || undefined,
        },
      }
      if (editDeliveryAddress.trim() !== (shipment.deliveryAddress || '')) {
        payload.deliveryAddress = editDeliveryAddress.trim()
      }
      if (editHandlingNotes.trim() !== handlingNotes) payload.handlingNotes = editHandlingNotes.trim()

      if (!baseline || baseline.id !== shipment.id) throw new Error('Vuelva a abrir la guía.')
      payload.expectedRevision = baseline.auditHistory?.length || 0
      payload.expectedStatus = baseline.status
      if (rectificationReason.trim().length < 5) throw new Error('Indique el motivo de la corrección (mínimo 5 caracteres).')
      payload.rectificationReason = rectificationReason.trim()
      if (mode !== baseline.deliveryType && mode !== 'direct_driver') {
        payload.deliveryType = mode
        payload.deliveryAddress = mode === 'home' ? editDeliveryAddress.trim() : ''
      }
      if (JSON.stringify(editItems) !== JSON.stringify(baseline.items || [])) {
        payload.items = editItems.map(it => ({ ...it, weightKg: it.weightKg ?? 0, description: it.description.trim() || parcelLabels[it.category] }))
      }
      if (pair) {
        const selected = pairs.find(option => option.key === pair)
        if (!selected) throw new Error('Vuelva a elegir el móvil y conductor.')
        payload.transport = { vehicleId: selected.vehicleId, driverId: selected.driverId }
      }
      const cents = Math.round(Number(editPriceBob) * 100)
      if (canPrice && cents !== baseline.finalAmountCents) {
        if (!editPriceBob || !Number.isSafeInteger(cents) || cents < 0) throw new Error('Revise el importe.')
        payload.agreedAmountCents = cents
        payload.priceAdjustmentReason = payload.rectificationReason
      }

      const res = await updateShipmentThroughBackend(payload)
      if (res.message) {
        setEditSuccess(res.message)
        return
      }
      setEditSuccess('Corrección guardada en el historial.')
      if (onShipmentUpdated) {
        onShipmentUpdated({ ...shipment, ...res.shipment, id: shipment.id })
      }
      setTimeout(() => {
        setActiveTab('info')
      }, 1200)
    } catch (err: unknown) {
      console.error('Error al guardar edición de encomienda:', err)
      setEditError(err instanceof Error ? err.message : 'Error al actualizar encomienda.')
    } finally {
      setIsSubmittingEdit(false)
    }
  }

  const handlePrintThermal = async () => {
    try {
      const docPayload = printEngine.buildFromShipment(shipment, currentUser.fullName)
      const result = await printEngine.printDocument(docPayload, getDefaultPrinter(currentBranchId))
      if (!result.success) alert(result.message)
    } catch (err) {
      console.error('Error al imprimir guía térmica:', err)
      alert('Error al enviar a impresora térmica: ' + (err instanceof Error ? err.message : 'Desconocido'))
    }
  }

  const handlePrintPdf = () => {
    printShipmentGuidePdf(shipment)
  }

  const handlePrintDeliveryProof = () => {
    if (shipment.deliveryRecord) {
      printDeliveryProofPdf(shipment)
    } else {
      alert('Esta encomienda aún no cuenta con comprobante de entrega firmado.')
    }
  }

  const handleCancelShipment = async () => {
    if (!shipment) return
    if (cancellationReason.trim().length < 5) {
      setCancellationError('Ingresa un motivo de al menos 5 caracteres.')
      return
    }
    setIsCancelling(true)
    setCancellationError(null)
    try {
      const result = await cancelShipmentThroughBackend({ trackingCode: shipment.trackingCode, reason: cancellationReason.trim() })
      onShipmentUpdated?.({ ...shipment, status: 'cancelled', auditHistory: [...(shipment.auditHistory || []),
        { ...result.auditEntry, previousValues: {}, newValues: {} } as NonNullable<Shipment['auditHistory']>[number]] })
      setShowCancelDialog(false)
      setCancellationReason('')
    } catch (err) {
      setCancellationError(err instanceof Error ? err.message : 'No se pudo anular la encomienda.')
    } finally {
      setIsCancelling(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150">
      {showCancelDialog && (
        <div className="fixed inset-0 z-[60] bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90dvh] overflow-y-auto p-5 space-y-4">
            <h3 className="font-black text-slate-900">Anular encomienda {shipment.trackingCode}</h3>
            <p className="text-xs text-slate-600">La guía pasará a Anulada. El historial y el motivo se conservarán.</p>
            <textarea autoFocus value={cancellationReason} onChange={e => { setCancellationReason(e.target.value); setCancellationError(null) }} placeholder="Motivo obligatorio de la anulación" className={`w-full min-h-24 p-3 text-sm rounded-lg border ${cancellationError ? 'border-rose-500' : 'border-slate-300'}`} />
            {cancellationError && <p className="text-xs text-rose-700 font-semibold">{cancellationError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCancelDialog(false)} className="px-3 py-2 border rounded-lg text-xs font-bold">Cancelar</button>
              <button type="button" disabled={isCancelling} onClick={handleCancelShipment} className="px-3 py-2 bg-rose-700 text-white rounded-lg text-xs font-bold">{isCancelling ? 'Anulando...' : 'Confirmar anulación'}</button>
            </div>
          </div>
        </div>
      )}
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Encabezado Institucional */}
        <div className="bg-[#064e3b] text-white px-5 py-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#facc15] text-[#064e3b] font-black flex items-center justify-center shadow">
              <Package className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-lg font-black tracking-wider text-[#facc15]">
                  {shipment.trackingCode}
                </span>
                <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                  shipment.status === 'delivered' ? 'bg-emerald-100 text-emerald-900' :
                  isShipmentPendingDestinationReception(shipment.status) ? 'bg-amber-100 text-amber-900' :
                  shipment.status === 'stored' ? 'bg-purple-100 text-purple-900' :
                  'bg-blue-100 text-blue-900'
                }`}>
                  {friendlyStatus}
                </span>
              </div>
              <p className="text-xs text-emerald-200">
                Ficha Oficial de Encomienda • Expreso Punata
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-emerald-200 hover:text-white hover:bg-emerald-800 rounded-lg transition"
            title="Cerrar Ficha"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barra de pestañas: principal limpia + controles técnicos secundarios */}
        <div className="bg-slate-100 px-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('info')}
              className={`px-3.5 py-2.5 text-xs font-bold border-b-2 transition flex items-center gap-1.5 ${
                activeTab === 'info'
                  ? 'border-[#064e3b] text-[#064e3b] bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Resumen de la encomienda</span>
            </button>
            <button
              type="button"
              onClick={() => setShowTechnicalPanel(v => !v)}
              className={`px-3 py-2 text-[11px] font-bold rounded-lg transition flex items-center gap-1 ${
                showTechnicalPanel || activeTab !== 'info'
                  ? 'bg-slate-200 text-slate-900'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70'
              }`}
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Opciones administrativas y técnicas</span>
            </button>
          </div>

          <span className="text-[11px] text-slate-500 font-mono hidden sm:inline">
            Reg: {dateFormatted}
          </span>
        </div>

        {(showTechnicalPanel || activeTab !== 'info') && (
          <div className="bg-slate-50 px-5 py-1.5 border-b border-slate-200 flex flex-wrap items-center gap-1.5 shrink-0">
            {!localTransfer && <button
              type="button"
              onClick={() => setActiveTab('contacts')}
              className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition flex items-center gap-1 ${activeTab === 'contacts' ? 'bg-[#064e3b] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'}`}
            >
              <Phone className="w-3 h-3" />
              <span>Seguimiento ({contacts.length})</span>
            </button>}
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition flex items-center gap-1 ${
                activeTab === 'history'
                  ? 'bg-[#064e3b] text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <History className="w-3 h-3" />
              <span>Auditoría ({shipment.auditHistory?.length || 0})</span>
            </button>
            {!localTransfer && <button
              type="button"
              onClick={() => setActiveTab('incidents')}
              className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition flex items-center gap-1 ${
                activeTab === 'incidents'
                  ? 'bg-[#064e3b] text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              <AlertTriangle className="w-3 h-3 text-amber-600" />
              <span>Incidencias</span>
            </button>}
          </div>
        )}

        {/* Contenido scrolleable */}
        <div key={activeTab} className="p-4 overflow-y-auto space-y-4 text-xs flex-1">
          {activeTab === 'info' && shipment.status === 'cancelled' && <p className="rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-900">Guía anulada · {shipment.auditHistory?.find(entry => entry.newStatus === 'cancelled')?.reason || 'Consulte el historial'}</p>}
          {activeTab === 'info' && !localTransfer && canEdit && <div className="rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleStartEdit} className="flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-bold text-white"><Edit3 className="h-4 w-4" />Editar / Corregir guía</button>
              <button type="button" disabled={!canCancel} onClick={() => { setCancellationError(null); setCancellationReason(''); setShowCancelDialog(true) }}
                className="rounded-lg border border-rose-300 px-4 py-2 text-sm font-bold text-rose-800 disabled:bg-slate-100 disabled:text-slate-500">Anular guía</button>
            </div>
            <p className="mt-2">{canCancel ? 'Corrija datos sin perder el número. Anule solo si la guía completa fue registrada por error.' : cancelBlock}</p>
          </div>}
          {/* TAB 1: RESUMEN PRIORITARIO (1–8) */}
          {activeTab === 'info' && directHome && !localTransfer && onDeliverShipment && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm">
              <p>Si el chofer entregó directamente al cliente, verifique la tercera copia firmada. Use la recepción en agencia solo si llegó el paquete.</p>
              <button type="button" className="mt-2 rounded-lg bg-emerald-800 px-3 py-2 font-bold text-white" onClick={() => onDeliverShipment(shipment)}>Confirmar entrega a domicilio</button>
            </div>
          )}
          {activeTab === 'info' && (localTransfer || transfer)}
          {activeTab === 'info' && (
            <div className="space-y-3.5">
              {/* 1. Estado actual y acción contextual principal */}
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 block">1. Estado actual</span>
                  <div className="text-sm font-black text-[#064e3b]">{friendlyStatus}</div>
                  {shipment.deliveryRecord?.paperReceiptConfirmed && <p className="text-xs">Domicilio · copia firmada en papel · recibió {shipment.deliveryRecord.receivedByName}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {!localTransfer && canReceive && onReceiveShipment && (
                    <button
                      type="button"
                      onClick={() => onReceiveShipment(shipment)}
                      className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow flex items-center gap-1.5"
                    >
                      <PackageCheck className="w-4 h-4 text-[#facc15]" />
                      RECIBIDO
                    </button>
                  )}
                  {!localTransfer && canDeliver && onDeliverShipment && (
                    <button
                      type="button"
                      onClick={() => onDeliverShipment(shipment)}
                      className="px-4 py-2 rounded-xl bg-[#064e3b] hover:bg-emerald-900 text-[#facc15] text-xs font-extrabold shadow flex items-center gap-1.5"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      ENTREGAR
                    </button>
                  )}
                </div>
              </div>

              {/* 2. Origen y destino */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-1">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  2. Origen y destino
                </span>
                <div className="flex items-center gap-2 text-sm font-black text-slate-800">
                  <MapPin className="w-4 h-4 text-[#064e3b]" />
                  <span>{shipment.originCity}</span>
                  <span className="text-slate-400 font-normal">→</span>
                  <span>{shipment.destinationCity}</span>
                </div>
                <p className="text-[11px] text-slate-600">
                  Modalidad: <strong className="text-slate-800">{shipment.deliveryType === 'home' ? 'Entrega a domicilio' : shipment.deliveryType === 'direct_driver' ? 'Entrega por conductor (histórica)' : 'Retiro en agencia'}</strong>
                </p>
                {shipment.deliveryAddress && (
                  <p className="text-[11px] text-amber-900 bg-amber-50 p-1.5 rounded border border-amber-200 font-medium">
                    Dirección: {shipment.deliveryAddress}
                  </p>
                )}
              </div>

              {/* 3. Remitente y destinatario */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm space-y-1">
                  <div className="flex items-center gap-1.5 text-[#064e3b] font-bold text-[10px] uppercase tracking-wider">
                    <User className="w-3.5 h-3.5" />
                    <span>3. Remitente</span>
                  </div>
                  <p className="text-sm font-bold text-slate-800">{shipment.sender.name}</p>
                  {shipment.sender.docNumber && (
                    <p className="text-[11px] text-slate-600 font-mono">
                      {shipment.sender.docType || 'CI'}: {shipment.sender.docNumber}
                    </p>
                  )}
                  <p className="text-slate-600 flex items-center gap-1 text-[11px]">
                    <Phone className="w-3 h-3 text-slate-400" />
                    <span>{shipment.sender.phone || 'Sin teléfono registrado'}</span>
                  </p>
                </div>

                <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm space-y-1">
                  <div className="flex items-center gap-1.5 text-[#064e3b] font-bold text-[10px] uppercase tracking-wider">
                    <User className="w-3.5 h-3.5" />
                    <span>3. Destinatario</span>
                  </div>
                  <p className="text-sm font-bold text-slate-800">{shipment.recipient.name}</p>
                  {shipment.recipient.docNumber && (
                    <p className="text-[11px] text-slate-600 font-mono">
                      {shipment.recipient.docType || 'CI'}: {shipment.recipient.docNumber}
                    </p>
                  )}
                  <p className="text-slate-600 flex items-center gap-1 text-[11px]">
                    <Phone className="w-3 h-3 text-slate-400" />
                    <span>{shipment.recipient.phone || 'Sin teléfono registrado'}</span>
                  </p>
                </div>
              </div>

              {/* 4. Móvil, placa y conductor */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-1">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  4. Móvil, placa y conductor
                </span>
                {shipment.assignedVehicle ? (
                  <div className="space-y-0.5">
                    <p className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                      <Truck className="w-4 h-4 text-[#064e3b]" />
                      <span>Móvil {shipment.assignedVehicle.mobileNumber} · Placa <span className="font-mono">{shipment.assignedVehicle.vehiclePlate}</span></span>
                    </p>
                    <p className="text-slate-700 font-semibold">Conductor: {shipment.assignedVehicle.driverName}</p>
                    {shipment.assignedVehicle.driverPhone && (
                      <p className="text-[11px] text-slate-600">Tel. conductor: {shipment.assignedVehicle.driverPhone}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-slate-500 italic">Sin móvil ni conductor registrado (guía histórica).</p>
                )}
              </div>

              {/* 5. Contenido y bultos */}
              <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-sm space-y-2">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  5. Contenido y bultos ({shipment.packageCount} bulto(s) • {shipment.totalWeightKg} kg total)
                </span>
                <div className="divide-y divide-slate-100">
                  {shipment.items?.map((it, idx) => (
                    <div key={idx} className="py-1.5 flex items-center justify-between text-slate-700">
                      <div>
                        <span className="font-bold text-slate-800">{it.quantity}× {it.description}</span>
                        <span className="text-slate-400 text-[11px] ml-2 font-mono">({it.packaging})</span>
                        {(idx === 0 ? handlingNotes : it.handlingNotes) && (
                          <p className="text-[11px] text-amber-800 mt-0.5">Nota: {idx === 0 ? handlingNotes : it.handlingNotes}</p>
                        )}
                      </div>
                      <span className="font-mono text-slate-600">{it.weightKg ? `${it.weightKg} kg` : '-'}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* 6. Pago, deuda o saldo */}
              <div className="bg-emerald-50 p-3.5 rounded-xl border border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">
                    6. Pago, deuda o saldo
                  </span>
                  <span className={`inline-block mt-1 text-[10px] font-extrabold uppercase px-2 py-0.5 rounded ${
                    isPaid ? 'bg-emerald-100 text-emerald-900 border border-emerald-300' : 'bg-amber-100 text-amber-900 border border-amber-300'
                  }`}>
                    {isPaid ? `PAGADO (${shipment.paymentMethod || 'Efectivo'})` : 'POR PAGAR EN DESTINO (SALDO PENDIENTE)'}
                  </span>
                </div>
                <div className="text-right">
                  <div className="text-2xl font-black text-[#064e3b] font-mono">
                    {formatCurrencyBob(shipment.finalAmountCents, true)}
                  </div>
                  {!isPaid && (
                    <div className="text-[10px] font-bold text-amber-900">
                      Saldo por cobrar: {formatCurrencyBob(shipment.finalAmountCents, true)}
                    </div>
                  )}
                </div>
              </div>

              {/* 7. Ubicación en almacén (solo si existe) */}
              {shipment.storageLocation && (
                <div className="bg-purple-50 p-3.5 rounded-xl border border-purple-200 space-y-0.5">
                  <span className="text-[10px] font-bold text-purple-800 uppercase tracking-wider block">
                    7. Ubicación en almacén
                  </span>
                  <p className="font-bold text-purple-950 flex items-center gap-1.5">
                    <Boxes className="w-3.5 h-3.5" />
                    <span>{formatStorageLocation(shipment.storageLocation)}</span>
                  </p>
                  <p className="text-purple-800/80 text-[10px]">Asignado por: {shipment.storageLocation.storedByName}</p>
                </div>
              )}

              {/* 8. Historial de recepción y entrega */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                  8. Historial de recepción y entrega
                </span>
                <div className="space-y-1.5 text-[11px] text-slate-700">
                  <div>
                    <strong>Registro en origen ({shipment.originCity}):</strong> {shipment.registeredByName || 'Operador'} · {dateFormatted}
                  </div>
                  {(shipment.receptionRecord || shipment.arrivedAtIso) ? (
                    <div className="text-emerald-900">
                      <strong>Recibido en destino ({shipment.destinationCity}):</strong>{' '}
                      {shipment.receptionRecord?.receivedByName || 'Personal destino'} ·{' '}
                      {shipment.receptionRecord?.receivedAtIso || shipment.arrivedAtIso
                        ? new Date(shipment.receptionRecord?.receivedAtIso || String(shipment.arrivedAtIso)).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })
                        : 'Confirmado'}
                      {shipment.receptionRecord ? ` · ${shipment.receptionRecord.receivedPackages}/${shipment.receptionRecord.expectedPackages} bultos` : ''}
                      {shipment.receptionRecord?.notes ? ` · "${shipment.receptionRecord.notes}"` : ''}
                    </div>
                  ) : (
                    <div className="text-amber-800">
                      <strong>Recepción en destino:</strong> Pendiente de confirmación física.
                    </div>
                  )}
                  {shipment.deliveryRecord ? (
                    <div className="pt-1 border-t border-slate-200 space-y-1 text-emerald-900">
                      <div>
                        <strong>Entregado a:</strong> {shipment.deliveryRecord.receivedByName} (CI: {shipment.deliveryRecord.receivedByDoc || shipment.deliveryRecord.receivedByDocNumber || 'N/A'}) · {shipment.deliveryRecord.recipientRelationship}
                      </div>
                      <div>
                        <strong>Operador y fecha:</strong> {shipment.deliveryRecord.deliveredByName} · {new Date(shipment.deliveryRecord.deliveredAt).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}
                      </div>
                      {shipment.deliveryRecord.signatureUrl && (
                        <img
                          src={shipment.deliveryRecord.signatureUrl}
                          alt="Firma del receptor"
                          className="h-14 bg-white p-1 rounded border border-emerald-300 object-contain mt-1"
                        />
                      )}
                    </div>
                  ) : (
                    <div className="text-slate-500">
                      <strong>Entrega final:</strong> Pendiente.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: AUDITORÍA & TRAZABILIDAD */}
          {activeTab === 'history' && (
            <div className="space-y-3">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <span className="font-bold text-slate-700 block mb-1">Registro Original del Sistema:</span>
                <p className="text-slate-600">
                  Emitida por: <strong className="text-slate-800">{shipment.registeredByName}</strong> el {dateFormatted}.
                </p>
                <p className="text-slate-500 text-[11px] font-mono mt-0.5">
                  UID Operador: {shipment.registeredByUid} • Agencia Origen: {shipment.originBranchId.toUpperCase()}
                </p>
              </div>

              <span className="font-bold text-slate-700 block pt-1">
                Historial de Rectificaciones y Ajustes Auditados:
              </span>

              {(!shipment.auditHistory || shipment.auditHistory.length === 0) ? (
                <div className="p-6 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                  <CheckCircle2 className="w-8 h-8 mx-auto mb-1 text-slate-300" />
                  <p>No se han registrado modificaciones o rectificaciones para esta guía.</p>
                  <p className="text-[11px]">Conserva sus datos originales de ventanilla.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {shipment.auditHistory.map((item, idx) => (
                    <div key={idx} className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800 flex items-center gap-1.5">
                          <Edit3 className="w-3.5 h-3.5 text-blue-600" />
                          <span>{item.operatorName} ({item.operatorRole})</span>
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {new Date(item.changedAt).toLocaleString('es-BO')}
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-900 bg-amber-50 px-2 py-0.5 rounded font-medium">
                        Motivo: {item.reason}
                      </p>
                      {(item.branchId || item.previousStatus || item.newStatus) && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 text-[11px] text-slate-600 bg-slate-50 p-2 rounded">
                          <span>Sucursal: <strong>{(item.branchId || shipment.originBranchId || '').toUpperCase()}</strong></span>
                          {item.previousStatus && (
                            <span>Estado anterior: <strong>{item.previousStatus}</strong></span>
                          )}
                          {item.newStatus && (
                            <span>Estado nuevo: <strong>{item.newStatus}</strong></span>
                          )}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-500 font-mono bg-slate-50 p-2 rounded overflow-x-auto">
                        <span className="font-bold text-slate-600">Cambios:</span> {JSON.stringify(item.newValues)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: FORMULARIO DE EDICIÓN Y RECTIFICACIÓN */}
          {activeTab === 'edit' && (
            <form onSubmit={handleSaveEdit} className="space-y-4">
              {editError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                  <span>{editError}</span>
                </div>
              )}
              {editSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  <span>{editSuccess}</span>
                </div>
              )}

              {isPostDispatch && (
                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl">
                  <span className="font-bold block mb-0.5">⚠️ Encomienda en Curso Operativo ({shipment.status.toUpperCase()}):</span>
                  <p className="text-[11px]">
                    Cualquier corrección posterior a despacho o recepción exige un motivo formal estricto y queda auditada bajo su nombre y fecha.
                  </p>
                </div>
              )}

              {/* Remitente */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
                <span className="font-bold text-slate-800 block">Datos del Remitente:</span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={editSenderName}
                    onChange={e => setEditSenderName(e.target.value)}
                    placeholder="Nombre completo"
                    className="p-2 border rounded-lg bg-white"
                    required
                  />
                  <input
                    type="tel"
                    value={editSenderPhone}
                    onChange={e => setEditSenderPhone(e.target.value)}
                    placeholder="Teléfono del remitente"
                    className="p-2 border rounded-lg bg-white"
                  />
                  <input
                    type="text"
                    value={editSenderDoc}
                    onChange={e => setEditSenderDoc(e.target.value)}
                    placeholder="CI / Documento"
                    className="p-2 border rounded-lg bg-white"
                  />
                </div>
              </div>

              {/* Destinatario */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
                <span className="font-bold text-slate-800 block">Datos del Destinatario:</span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={editRecipientName}
                    onChange={e => setEditRecipientName(e.target.value)}
                    placeholder="Nombre completo"
                    className="p-2 border rounded-lg bg-white"
                    required
                  />
                  <input
                    type="tel"
                    value={editRecipientPhone}
                    onChange={e => setEditRecipientPhone(e.target.value)}
                    placeholder="Teléfono del destinatario"
                    className="p-2 border rounded-lg bg-white"
                  />
                  <input
                    type="text"
                    value={editRecipientDoc}
                    onChange={e => setEditRecipientDoc(e.target.value)}
                    placeholder="CI / Documento"
                    className="p-2 border rounded-lg bg-white"
                  />
                </div>
              </div>

              {editableCargo ? <fieldset className="space-y-3 rounded-xl border p-3">
                <legend className="font-bold">Bultos y transporte</legend>
                {editItems.map((item, i) => {
                  const label = parcelLabels[item.category]
                  const detail = item.description === label ? '' : item.description.startsWith(label + ' · ') ? item.description.slice(label.length + 3) : item.description
                  return <div key={i} className="grid gap-2 rounded-lg bg-slate-50 p-2 sm:grid-cols-2">
                    <label>Categoría {i+1}<select className="block w-full rounded border p-2" value={item.category} onChange={e => {
                      const category = e.target.value as ParcelItem['category']
                      patchItem(i, { category, description: [parcelLabels[category],detail].filter(Boolean).join(' · '),
                        packaging: category === 'box' ? 'caja' : category === 'envelope' ? 'sobre' : 'paquete',
                        isFragile: category === 'fragile', isPerishable: category === 'food' || category === 'perishable' })
                    }}>{Object.entries(parcelLabels).map(([id,title]) => <option key={id} value={id}>{title}</option>)}</select></label>
                    <label>Descripción opcional<input className="block w-full rounded border p-2" maxLength={260} value={detail} onChange={e => patchItem(i,{ description: [label,e.target.value].filter(Boolean).join(' · ') })}/></label>
                    <label>Cantidad<input required type="number" min="1" max="999" className="block w-full rounded border p-2" value={item.quantity || ''} onChange={e => patchItem(i,{quantity:Number(e.target.value)})}/></label>
                    <label>Peso por unidad (kg)<input type="number" min="0" step="any" className="block w-full rounded border p-2" value={item.weightKg || ''} onChange={e => patchItem(i,{weightKg:Number(e.target.value)})}/></label>
                    <label>Embalaje<select className="block w-full rounded border p-2" value={item.packaging} onChange={e => patchItem(i,{packaging:e.target.value as ParcelItem['packaging']})}>{['caja','sobre','bolsa','paquete','fardo','bidon','otro'].map(v => <option key={v}>{v}</option>)}</select></label>
                    <div className="flex flex-wrap gap-2 items-center">
                      <label><input type="checkbox" checked={item.isFragile} onChange={e => patchItem(i,{isFragile:e.target.checked})}/> Frágil</label>
                      <label><input type="checkbox" checked={!!item.isPerishable} onChange={e => patchItem(i,{isPerishable:e.target.checked})}/> Perecedero</label>
                      {editItems.length > 1 && <button type="button" className="text-rose-800" onClick={() => setEditItems(editItems.filter((_,j)=>i!==j))}>Quitar bulto</button>}
                    </div>
                  </div>
                })}
                <button type="button" className="font-bold text-emerald-800" onClick={() => setEditItems([...editItems,{ category:'bundle',description:'Bulto',quantity:1,packaging:'paquete',isFragile:false }])}>+ Agregar bulto</button>
                <label className="block">Móvil y conductor<select value={pair} onChange={e => setPair(e.target.value)} className="block w-full rounded border p-2">
                  <option value="">Mantener · {shipment.assignedVehicle?.mobileNumber} {shipment.assignedVehicle?.driverName}</option>
                  {pairs.map(o => <option key={o.key} value={o.key}>{o.mobileNumber} · {o.plate} · {o.driverName}</option>)}
                </select></label>
                {canMode && <label className="block">Entrega<select className="block w-full rounded border p-2" value={mode} onChange={e => setMode(e.target.value as Shipment['deliveryType'])}><option value="agency">En agencia</option><option value="home">A domicilio</option></select></label>}
                <p>{canPrice ? 'Revise el importe acordado. Cambiar bultos o modalidad no recalcula el precio.' : 'El importe y la modalidad están protegidos por caja.'}</p>
              </fieldset> : <p>Para cambiar bultos, conductor o precio, abra la guía en origen antes del despacho.</p>}

              {/* Dirección y notas */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Dirección Entrega a Domicilio:
                  </label>
                  <input
                    type="text"
                    disabled={mode !== 'home' && !shipment.deliveryAddress}
                    value={editDeliveryAddress}
                    onChange={e => setEditDeliveryAddress(e.target.value)}
                    placeholder="Opcional si es en agencia"
                    className="w-full p-2 border rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Instrucciones / Notas de Manejo:
                  </label>
                  <input
                    type="text"
                    value={editHandlingNotes}
                    onChange={e => setEditHandlingNotes(e.target.value)}
                    placeholder="Ej. Frágil, entregar por la mañana..."
                    className="w-full p-2 border rounded-lg bg-white"
                  />
                </div>
              </div>

              {/* Edición de Precio (si no ha sido cobrado y está en origen) */}
              {canPrice && (
                <div className="bg-emerald-50 p-3.5 rounded-xl border border-emerald-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-[#064e3b] uppercase">
                      Precio Acordado del Envío (Bs):
                    </label>
                    <span className="text-[10px] text-slate-500">
                      Actual: {formatCurrencyBob(shipment.finalAmountCents, true)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editPriceBob}
                      onChange={e => setEditPriceBob(e.target.value)}
                      className="p-2 border-2 border-[#064e3b] rounded-lg font-mono font-bold text-base bg-white"
                    />
                  </div>
                </div>
              )}
              <label className="block text-sm font-bold">Motivo de la corrección *
                <textarea required minLength={5} maxLength={500} value={rectificationReason} onChange={e => setRectificationReason(e.target.value)}
                  rows={2} placeholder="Ej. Se anotó mal el teléfono" className="block w-full rounded-lg border p-2 font-normal" />
              </label>
              {editError && <p role="alert" className="text-red-800">{editError}</p>}
              {editSuccess && <p role="status" className="text-emerald-800">{editSuccess}</p>}
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('info')}
                  className="px-4 py-2 border border-slate-300 text-slate-700 rounded-lg font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingEdit}
                  className="px-5 py-2 bg-[#064e3b] hover:bg-[#065f46] text-[#facc15] font-extrabold rounded-lg shadow flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSubmittingEdit ? 'Guardando...' : 'Guardar cambios'}</span>
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: INCIDENCIAS, DEVOLUCIONES Y REZAGOS */}
          {activeTab === 'incidents' && (
            <div className="space-y-4">
              {incidentSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl font-bold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>{incidentSuccess}</span>
                </div>
              )}

              {/* Historial de incidencias registradas */}
              {Array.isArray(shipment.incidentHistory) && shipment.incidentHistory.length > 0 && (
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                  <h4 className="text-xs font-black uppercase text-slate-700 tracking-wider">
                    Historial de Incidencias Operativas
                  </h4>
                  <div className="space-y-2">
                    {shipment.incidentHistory.map((inc, i: number) => (
                      <div key={i} className="p-3 bg-white border border-slate-200 rounded-lg text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-rose-800">[{inc.incidentNumber}]</span>
                          <span className="text-[10px] uppercase font-black px-2 py-0.5 rounded bg-rose-100 text-rose-800">
                            {inc.incidentType}
                          </span>
                        </div>
                        <p className="text-slate-700 font-medium">{inc.description}</p>
                        <p className="text-[10px] text-slate-400">
                          Reportado por {inc.reportedBy} el {new Date(inc.dateIso).toLocaleString()}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Formulario de Registro de Incidencia */}
              <form onSubmit={handleReportIncident} className="p-4 bg-amber-50/50 border border-amber-200 rounded-xl space-y-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  <h4 className="text-xs font-black uppercase text-amber-900 tracking-wider">
                    Registrar Novedad / Incidencia / Rezago
                  </h4>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Tipo de Incidencia *</label>
                    <select
                      value={incidentType}
                      onChange={e => { if (isReportedIncidentType(e.target.value)) setIncidentType(e.target.value) }}
                      className="w-full p-2 border border-slate-300 rounded-lg bg-white font-bold"
                    >
                      <option value="damaged">Dañada / Averiada (rotura o deterioro)</option>
                      <option value="lost">Extraviada / Pérdida en ruta o almacén</option>
                      <option value="uncollected">Rezagada / No recogida tras plazo legal</option>
                      <option value="returned">Devuelta a origen</option>
                      <option value="exceptional_delivery">Entrega Excepcional (autorizada sin cobro COD o especial)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Responsable Identificado</label>
                    <input
                      type="text"
                      placeholder="Ej. Chofer móvil 12, estibador..."
                      value={incidentResponsible}
                      onChange={e => setIncidentResponsible(e.target.value)}
                      className="w-full p-2 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Descripción Detallada del Motivo y Circunstancias * (Mínimo 10 caracteres)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="Describa el estado de la encomienda, roturas visibles o motivo por el que se rezaga..."
                    value={incidentDesc}
                    onChange={e => setIncidentDesc(e.target.value)}
                    required
                    className="w-full p-2 border border-slate-300 rounded-lg bg-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Enlace de Evidencia / Acta / Foto (opcional)
                  </label>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={incidentEvidenceUrl}
                    onChange={e => setIncidentEvidenceUrl(e.target.value)}
                    className="w-full p-2 border border-slate-300 rounded-lg bg-white font-mono"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={isSubmittingIncident}
                    className="px-4 py-2 bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-bold text-xs shadow flex items-center gap-1.5"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>{isSubmittingIncident ? 'Registrando...' : 'Confirmar y Actualizar Estado'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {activeTab === 'contacts' && (
            <div className="space-y-4">
              {contactMessage && <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold">{contactMessage}</div>}
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
                <h4 className="text-xs font-black uppercase text-slate-700 tracking-wider">Historial de contactos</h4>
                {contacts.length === 0 ? <p className="text-xs text-slate-500">Todavía no hay gestiones registradas.</p> : contacts.map((contact) => (
                  <div key={contact.id} className="p-3 bg-white border border-slate-200 rounded-lg text-xs space-y-1">
                    <div className="flex justify-between font-bold"><span>{CONTACT_METHOD_LABELS[contact.method]}</span><span>{new Date(contact.contactedAtIso).toLocaleString('es-BO')}</span></div>
                    <p>Resultado: <strong>{CONTACT_RESULT_LABELS[contact.result]}</strong></p>
                    {contact.notes && <p className="text-slate-600">{contact.notes}</p>}
                    <p className="text-[10px] text-slate-400">Realizado por {contact.performedByName} · Sucursal {contact.branchId}</p>
                  </div>
                ))}
              </div>
              <form onSubmit={handleRegisterContact} className="p-4 bg-blue-50/50 border border-blue-200 rounded-xl space-y-3">
                <h4 className="text-xs font-black uppercase text-blue-900 tracking-wider">Registrar intento de contacto</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-xs font-bold">Medio
                    <select value={contactMethod} onChange={(e) => setContactMethod(e.target.value as ShipmentContactMethod)} className="w-full mt-1 p-2 border rounded-lg bg-white">
                      <option value="phone">Llamada telefónica</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option><option value="other">Otro</option>
                    </select>
                  </label>
                  <label className="text-xs font-bold">Resultado
                    <select value={contactResult} onChange={(e) => setContactResult(e.target.value as ShipmentContactResult)} className="w-full mt-1 p-2 border rounded-lg bg-white">
                      <option value="answered">Respondió</option><option value="no_answer">No respondió</option><option value="wrong_number">Número incorrecto</option><option value="pickup_commitment">Compromiso de retiro</option>
                    </select>
                  </label>
                </div>
                <label className="text-xs font-bold">Observaciones
                  <textarea value={contactNotes} onChange={(e) => setContactNotes(e.target.value)} maxLength={500} rows={2} className="w-full mt-1 p-2 border rounded-lg bg-white" placeholder="Detalle breve de la gestión (opcional)" />
                </label>
                <button type="submit" disabled={contactLoading} className="px-4 py-2 bg-[#064e3b] text-[#facc15] rounded-lg text-xs font-bold disabled:opacity-50">{contactLoading ? 'Guardando...' : 'Registrar gestión'}</button>
              </form>
            </div>
          )}
        </div>

        {/* Barra de Acciones del Pie */}
        <div className="bg-slate-100 p-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrintThermal}
              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold flex items-center gap-1.5 shadow-sm text-xs transition"
              title="Imprimir ticket térmico en impresora de ventanilla"
            >
              <Printer className="w-3.5 h-3.5 text-[#facc15]" />
              <span>Ticket Térmico</span>
            </button>
            <button
              type="button"
              onClick={handlePrintPdf}
              className="px-3.5 py-2 bg-emerald-800 hover:bg-emerald-900 text-white rounded-xl font-bold flex items-center gap-1.5 shadow-sm text-xs transition"
              title="Descargar Guía Oficial en PDF"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Guía PDF</span>
            </button>
            {isDelivered && (
              <button
                type="button"
                onClick={handlePrintDeliveryProof}
                className="px-3 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-xl font-bold flex items-center gap-1.5 text-xs transition shadow-sm"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-blue-200" />
                <span>Recibo Entrega</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!localTransfer && canReceive && onReceiveShipment && (
              <button
                type="button"
                onClick={() => onReceiveShipment(shipment)}
                className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-black flex items-center gap-1.5 shadow text-xs transition"
              >
                <PackageCheck className="w-4 h-4 text-[#facc15]" />
                <span>RECIBIDO</span>
              </button>
            )}
            {!localTransfer && canDeliver && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  if (onDeliverShipment) onDeliverShipment(shipment)
                }}
                className="px-4 py-2 bg-[#064e3b] hover:bg-[#065f46] text-[#facc15] rounded-xl font-black flex items-center gap-1.5 shadow text-xs transition"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>ENTREGAR</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl font-bold text-xs transition"
            >
              Volver
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
