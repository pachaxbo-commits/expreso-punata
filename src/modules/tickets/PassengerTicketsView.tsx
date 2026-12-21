import { hasOperationalRole } from '../auth/operationalRoles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  CheckCircle2,
  Minus,
  Plus,
  Printer,
  QrCode,
  Search,
  Ticket,
  TicketCheck,
  Truck,
  UserPlus,
  X,
} from 'lucide-react'
import type { Branch, DriverDirectoryEntry, PassengerTicketOperation, UserProfile, Vehicle } from '../../types/index.ts'
import { formatCurrencyBob, parseBobToCents } from '../../domain/parcelEngine.ts'
import { listActiveDriversThroughBackend, subscribeVehicles } from '../../services/dispatchService.ts'
import {
  buildTransportPairOptions,
  subscribeOperationalDrivers,
  type TransportPairOption,
} from '../../services/driverRegistryService.ts'
import {
  cancelPassengerTicketThroughBackend,
  createPassengerTicketThroughBackend,
  deliverPassengerTicketToDriverThroughBackend,
  subscribePassengerTicketOperations,
  validatePassengerTicketThroughBackend,
  verifyPassengerTicketPaymentThroughBackend,
} from '../../services/passengerTicketService.ts'
import { fetchSystemConfig } from '../../services/configService.ts'
import {
  buildPassengerTicketPairHtml,
  printPassengerTicketPair,
  type PassengerTicketPaperWidth,
  type PassengerTicketPresentation,
} from '../../services/passengerTicketPrintService.ts'
import { loadDocumentPrintTemplate } from '../../services/printing/documentTemplateService.ts'
import type { DocumentPrintTemplate } from '../../services/printing/documentTemplates.ts'
import { QuickCreateDriverModal } from '../drivers/OperationalDriversModal.tsx'

interface Props {
  currentUser: UserProfile
  currentBranch: Branch
  tutorialFormContextOpen?: boolean
}

const staffRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
const formatDate = (value: string) => {
  if (!value) return '—'
  const date = new Date(`${value}T12:00:00`)
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('es-BO', { dateStyle: 'medium' }) : value
}
const makeKey = (prefix: string) =>
  `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`

const statusCopy: Record<PassengerTicketOperation['paymentStatus'], string> = {
  pending_verification: 'Pendiente de verificación QR',
  paid_verified: 'Pagado y verificado',
  cancelled: 'Anulado',
}

type QuickTab = 'pending_qr' | 'pending_delivery' | 'all'

interface TicketDriverOption {
  key: string
  driverId: string
  driverUid: string
  driverName: string
  hasAuthAccount: boolean
  vehicleId: string | null
  mobileNumber: string
  plate: string
  branchId: string
}

function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function todayLaPaz(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/La_Paz' })
}

export const PassengerTicketsView: React.FC<Props> = ({
  currentUser,
  currentBranch,
  tutorialFormContextOpen = false,
}) => {
  const isDriver = currentUser.role === 'conductor'
  const canRegister = hasOperationalRole(currentUser, staffRoles)
  const canReadAll = hasOperationalRole(currentUser, ['directiva_admin', 'tesoreria'])

  const [operations, setOperations] = useState<PassengerTicketOperation[]>([])
  const [directoryDrivers, setDirectoryDrivers] = useState<DriverDirectoryEntry[]>([])
  const [backendDrivers, setBackendDrivers] = useState<DriverDirectoryEntry[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  // Nuevo Pasaje modal
  const [showForm, setShowForm] = useState(false)
  const tutorialOpenedFormRef = useRef(false)
  const [originBranchId, setOriginBranchId] = useState(currentBranch.id)
  const [destinationBranchId, setDestinationBranchId] = useState(currentBranch.id === 'punata' ? 'cochabamba' : 'punata')
  const [travelDate, setTravelDate] = useState(todayLaPaz)
  const [selectedDriverId, setSelectedDriverId] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [driverSearch, setDriverSearch] = useState('')
  const [showQuickCreateDriver, setShowQuickCreateDriver] = useState(false)
  const [passengerName, setPassengerName] = useState('')
  const [quantity, setQuantity] = useState('1')
  const [unitAmount, setUnitAmount] = useState('')

  // Filtros e historial
  const [quickTab, setQuickTab] = useState<QuickTab>('all')
  const [search, setSearch] = useState('')
  const [filterDate, setFilterDate] = useState('')
  const [filterDriver, setFilterDriver] = useState('all')
  const [filterPayment, setFilterPayment] = useState('all')
  const [filterUse, setFilterUse] = useState('all')
  const [filterSettlement, setFilterSettlement] = useState('all')
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false)

  // Modales operativos
  const [codeToValidate, setCodeToValidate] = useState('')
  const [verificationOperation, setVerificationOperation] = useState<PassengerTicketOperation | null>(null)
  const [confirmedAmount, setConfirmedAmount] = useState('')
  const [paymentReference, setPaymentReference] = useState('')
  const [cancelOperation, setCancelOperation] = useState<PassengerTicketOperation | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [deliveryOperation, setDeliveryOperation] = useState<PassengerTicketOperation | null>(null)
  const [authorizationCode, setAuthorizationCode] = useState('')
  const [printPreview, setPrintPreview] = useState<{
    operation: PassengerTicketOperation
    html: string
    reprint: boolean
    presentation: PassengerTicketPresentation
    template?: DocumentPrintTemplate
  } | null>(null)
  const [paperWidth, setPaperWidth] = useState<PassengerTicketPaperWidth>(80)
  const iframeRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    setOriginBranchId(currentBranch.id)
    setDestinationBranchId(currentBranch.id === 'punata' ? 'cochabamba' : 'punata')
  }, [currentBranch.id])

  useEffect(() => {
    if (tutorialFormContextOpen && canRegister) {
      if (!showForm) {
        tutorialOpenedFormRef.current = true
        setShowForm(true)
      }
      return
    }
    if (!tutorialFormContextOpen && tutorialOpenedFormRef.current) {
      tutorialOpenedFormRef.current = false
      setShowForm(false)
    }
  }, [tutorialFormContextOpen, canRegister, showForm])

  useEffect(
    () =>
      subscribePassengerTicketOperations(
        currentUser,
        currentBranch.id,
        (items) => {
          setOperations(items)
          setLoading(false)
        },
        (err) => {
          setError(err.message || 'No se pudieron consultar los pasajes.')
          setLoading(false)
        },
      ),
    [currentUser, currentBranch.id],
  )

  useEffect(() => {
    if (!canRegister) return
    const unsubDrivers = subscribeOperationalDrivers(
      (list) => setDirectoryDrivers(list),
      () => {
        // Fallback silencioso a listActiveDriversThroughBackend
      },
      { includeInactive: false },
    )
    let active = true
    listActiveDriversThroughBackend()
      .then((result) => {
        if (active) setBackendDrivers((result.drivers || []).filter((d: DriverDirectoryEntry) => d.isActive))
      })
      .catch((err) => {
        if (active) setError(err.message || 'No se pudo cargar el directorio de conductores.')
      })
    return () => {
      active = false
      unsubDrivers()
    }
  }, [canRegister])

  useEffect(() => {
    if (!canRegister) return
    return subscribeVehicles(
      (items) => setVehicles(items.filter((v) => v.status === 'active')),
      (err) => setError(err.message || 'No se pudo consultar el padrón de vehículos.'),
    )
  }, [canRegister])

  // Unificar conductores administrativos (sin Auth) + conductores históricos (con Auth)
  const mergedDrivers = useMemo<DriverDirectoryEntry[]>(() => {
    const byId = new Map<string, DriverDirectoryEntry>()
    for (const d of backendDrivers) {
      const id = d.driverId || d.uid
      if (id && d.isActive !== false) byId.set(id, { ...d, id, driverId: id, uid: d.authUid || d.uid || id })
    }
    for (const d of directoryDrivers) {
      const id = d.driverId || d.uid
      if (id && d.isActive !== false) {
        const prev = byId.get(id)
        byId.set(id, {
          ...prev,
          ...d,
          id,
          driverId: id,
          uid: d.authUid || prev?.authUid || d.uid || id,
          hasAuthAccount: d.hasAuthAccount ?? prev?.hasAuthAccount ?? Boolean(d.authUid || prev?.authUid),
          recordType: d.recordType || prev?.recordType || (d.authUid ? 'auth_user' : 'administrative'),
        })
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'))
  }, [backendDrivers, directoryDrivers])

  const transportOptions = useMemo<TicketDriverOption[]>(() => {
    const pairs: TransportPairOption[] = buildTransportPairOptions(mergedDrivers, vehicles, { onlyActive: true })
    const usedDriverIds = new Set<string>()
    const list: TicketDriverOption[] = []

    for (const pair of pairs) {
      if (pair.branchId !== 'both' && pair.branchId !== originBranchId) continue
      const driverDoc = mergedDrivers.find((d) => (d.driverId || d.uid) === pair.driverId)
      usedDriverIds.add(pair.driverId)
      list.push({
        key: pair.key,
        driverId: pair.driverId,
        driverUid: driverDoc?.authUid || pair.driverId,
        driverName: pair.driverName,
        hasAuthAccount: pair.hasAuthAccount,
        vehicleId: pair.vehicleId,
        mobileNumber: pair.mobileNumber,
        plate: pair.plate,
        branchId: pair.branchId,
      })
    }

    // Incluir conductores activos sin vehículo vinculado en catálogo (compatibilidad histórica)
    for (const d of mergedDrivers) {
      const driverId = d.driverId || d.uid
      if (usedDriverIds.has(driverId)) continue
      list.push({
        key: `${driverId}::no-vehicle`,
        driverId,
        driverUid: d.authUid || driverId,
        driverName: d.fullName,
        hasAuthAccount: Boolean(d.hasAuthAccount),
        vehicleId: d.vehicleId || null,
        mobileNumber: d.mobileNumber || d.assignedMobileNumber || '',
        plate: d.plate || d.assignedVehiclePlate || '',
        branchId: d.branchId || 'both',
      })
    }

    return list.sort((a, b) => {
      if (a.mobileNumber && b.mobileNumber && a.mobileNumber !== b.mobileNumber) {
        return a.mobileNumber.localeCompare(b.mobileNumber, 'es', { numeric: true })
      }
      if (a.mobileNumber && !b.mobileNumber) return -1
      if (!a.mobileNumber && b.mobileNumber) return 1
      return a.driverName.localeCompare(b.driverName, 'es')
    })
  }, [mergedDrivers, vehicles, originBranchId])

  const filteredTransportOptions = useMemo(() => {
    const term = normalizeSearch(driverSearch)
    if (!term) return transportOptions
    return transportOptions.filter((opt) =>
      normalizeSearch(`${opt.mobileNumber ? `movil ${opt.mobileNumber} ` : ''}${opt.mobileNumber} ${opt.plate} ${opt.driverName}`).includes(term),
    )
  }, [transportOptions, driverSearch])

  const selectedTransport = useMemo(
    () =>
      transportOptions.find(
        (opt) =>
          (opt.driverId === selectedDriverId || opt.driverUid === selectedDriverId) &&
          (!vehicleId || opt.vehicleId === vehicleId),
      ) ||
      transportOptions.find((opt) => opt.driverId === selectedDriverId || opt.driverUid === selectedDriverId) ||
      null,
    [transportOptions, selectedDriverId, vehicleId],
  )

  const amountCents = parseBobToCents(unitAmount)
  const count = Number(quantity)
  const totalCents = amountCents !== null && Number.isInteger(count) && count > 0 ? amountCents * count : 0

  const pendingQrCount = useMemo(
    () => operations.filter((op) => op.paymentStatus === 'pending_verification').length,
    [operations],
  )
  const pendingDeliveryCount = useMemo(
    () =>
      operations.filter(
        (op) => op.paymentStatus === 'paid_verified' && op.settlementStatus === 'pending_delivery' && op.pendingSettlementCents > 0,
      ).length,
    [operations],
  )

  const visibleOperations = useMemo(() => {
    const term = search.trim().toLowerCase()
    return operations.filter((operation) => {
      if (quickTab === 'pending_qr' && operation.paymentStatus !== 'pending_verification') return false
      if (
        quickTab === 'pending_delivery' &&
        !(operation.paymentStatus === 'paid_verified' && operation.settlementStatus === 'pending_delivery')
      ) {
        return false
      }
      if (filterDate && operation.travelDate !== filterDate) return false
      if (filterDriver !== 'all' && operation.driverUid !== filterDriver && operation.driverId !== filterDriver) return false
      if (filterPayment !== 'all' && operation.paymentStatus !== filterPayment) return false
      if (filterUse !== 'all' && operation.useStatus !== filterUse) return false
      if (filterSettlement !== 'all' && operation.settlementStatus !== filterSettlement) return false
      if (
        term &&
        ![
          operation.operationNumber,
          operation.ticketCode,
          operation.driverName,
          operation.vehiclePlate || '',
          operation.vehicleMobileNumber || '',
          operation.passengerName || '',
        ].some((field) => field.toLowerCase().includes(term))
      ) {
        return false
      }
      return true
    })
  }, [operations, quickTab, search, filterDate, filterDriver, filterPayment, filterUse, filterSettlement])

  const pendingByDriver = useMemo(() => {
    const totals = new Map<string, { name: string; amount: number; operations: number }>()
    operations
      .filter(
        (operation) =>
          operation.paymentStatus === 'paid_verified' &&
          operation.settlementStatus === 'pending_delivery' &&
          operation.pendingSettlementCents > 0,
      )
      .forEach((operation) => {
        const key = operation.driverId || operation.driverUid
        const current = totals.get(key) || { name: operation.driverName, amount: 0, operations: 0 }
        current.amount += operation.pendingSettlementCents
        current.operations += 1
        totals.set(key, current)
      })
    return Array.from(totals.entries())
      .map(([uid, value]) => ({ uid, ...value }))
      .sort((a, b) => b.amount - a.amount)
  }, [operations])

  const setActionError = (err: unknown) => {
    const message = err instanceof Error ? err.message : 'No se pudo completar la operación.'
    setError(message)
    setNotice('')
  }

  const resetSaleForm = () => {
    setOriginBranchId(currentBranch.id)
    setDestinationBranchId(currentBranch.id === 'punata' ? 'cochabamba' : 'punata')
    setTravelDate(todayLaPaz())
    setSelectedDriverId('')
    setVehicleId('')
    setDriverSearch('')
    setPassengerName('')
    setQuantity('1')
    setUnitAmount('')
  }

  const selectTransport = (opt: TicketDriverOption) => {
    setSelectedDriverId(opt.driverId)
    setVehicleId(opt.vehicleId || '')
  }

  const handleSelectDriverDropdown = (value: string) => {
    setSelectedDriverId(value)
    if (!value) {
      setVehicleId('')
      return
    }
    const matched = transportOptions.find((opt) => opt.driverId === value || opt.driverUid === value)
    setVehicleId(matched?.vehicleId || '')
  }

  const handleSetRoute = (origin: 'punata' | 'cochabamba') => {
    setOriginBranchId(origin)
    setDestinationBranchId(origin === 'punata' ? 'cochabamba' : 'punata')
  }

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!canRegister) return
    if (
      !selectedDriverId ||
      !travelDate ||
      originBranchId === destinationBranchId ||
      !Number.isInteger(count) ||
      count < 1 ||
      amountCents === null ||
      amountCents <= 0
    ) {
      setError('Completa ruta, fecha, móvil/conductor, cantidad e importe positivo por pasaje.')
      return
    }
    setSaving(true)
    try {
      const result = await createPassengerTicketThroughBackend({
        branchId: currentBranch.id,
        originBranchId,
        destinationBranchId,
        travelDate,
        driverUid: selectedTransport?.driverUid || selectedDriverId,
        driverId: selectedDriverId,
        vehicleId: vehicleId || null,
        passengerName,
        quantity: count,
        unitAmountCents: amountCents,
        idempotencyKey: makeKey('pasaje-create'),
      })
      setShowForm(false)
      setNotice(`Operación ${result.operation.operationNumber} registrada. Verifica el abono QR antes de imprimir el pasaje pagado.`)
      setVerificationOperation(result.operation)
      setConfirmedAmount('')
      setPaymentReference('')
      resetSaleForm()
    } catch (err) {
      setActionError(err)
    } finally {
      setSaving(false)
    }
  }

  const handleVerify = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!verificationOperation) return
    const confirmedCents = parseBobToCents(confirmedAmount)
    if (confirmedCents === null || confirmedCents <= 0) {
      setError('Ingresa el importe exacto que viste acreditado en la cuenta QR.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await verifyPassengerTicketPaymentThroughBackend({
        operationId: verificationOperation.id,
        confirmedAmountCents: confirmedCents,
        paymentReference,
        idempotencyKey: makeKey('pasaje-verify'),
      })
      setVerificationOperation(null)
      setNotice('Pago QR confirmado manualmente. Ya puedes imprimir el pasaje pagado.')
      await openTicketPreview(result.operation, false)
    } catch (err) {
      setActionError(err)
    } finally {
      setSaving(false)
    }
  }

  const openTicketPreview = async (operation: PassengerTicketOperation, reprint: boolean) => {
    setError('')
    try {
      const response = await fetchSystemConfig()
      const config = response.status === 'configured' && response.isOfficial ? response.config : null
      const presentation = {
        companyName: config?.company?.tradeName || 'EXPRESO PUNATA',
        branchName: config?.branches?.[operation.branchId]?.name,
        notice: config?.documentNotices?.passengers,
      }
      let template: DocumentPrintTemplate | undefined
      try {
        template = (await loadDocumentPrintTemplate('passenger_ticket')).template || undefined
      } catch {
        /* Conserva el comprobante predeterminado si las plantillas no responden. */
      }
      const html = await buildPassengerTicketPairHtml(operation, {
        paperWidth,
        reprint,
        ...presentation,
        documentTemplate: template,
      })
      setPrintPreview({ operation, html, reprint, presentation, template })
    } catch (err) {
      setActionError(err)
    }
  }

  const handleValidateTicket = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!codeToValidate.trim()) {
      setError('Escribe o escanea el código impreso en el comprobante.')
      return
    }
    setSaving(true)
    try {
      const result = await validatePassengerTicketThroughBackend({
        ticketCode: codeToValidate.trim(),
        idempotencyKey: makeKey('pasaje-use'),
      })
      setNotice(
        `Pasaje verificado para ${result.driverName}. Uso ${result.usedCount} de ${result.quantity}; quedan ${result.remainingCount}.`,
      )
      setCodeToValidate('')
    } catch (err) {
      setActionError(err)
    } finally {
      setSaving(false)
    }
  }

  const handleCancel = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!cancelOperation) return
    setSaving(true)
    setError('')
    try {
      await cancelPassengerTicketThroughBackend({
        operationId: cancelOperation.id,
        reason: cancelReason,
        idempotencyKey: makeKey('pasaje-cancel'),
      })
      setNotice(`Operación ${cancelOperation.operationNumber} anulada. No se emitieron comprobantes válidos.`)
      setCancelOperation(null)
      setCancelReason('')
    } catch (err) {
      setActionError(err)
    } finally {
      setSaving(false)
    }
  }

  const handleDelivery = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!deliveryOperation) return
    setSaving(true)
    setError('')
    try {
      const result = await deliverPassengerTicketToDriverThroughBackend({
        operationId: deliveryOperation.id,
        authorizationCode,
        idempotencyKey: makeKey('pasaje-delivery'),
      })
      setNotice(`Entrega registrada. Caja actualizada y operación ${result.operation.operationNumber} liquidada.`)
      setDeliveryOperation(null)
      setAuthorizationCode('')
    } catch (err) {
      setActionError(err)
    } finally {
      setSaving(false)
    }
  }

  const branchName = (id: string) => (id === 'punata' ? 'Punata' : 'Cochabamba')
  const routeName = (operation: PassengerTicketOperation) =>
    `${branchName(operation.originBranchId)} → ${branchName(operation.destinationBranchId)}`

  const formatVehicleBadge = (op: PassengerTicketOperation) => {
    if (op.vehicleMobileNumber && op.vehiclePlate) return `Móvil ${op.vehicleMobileNumber} · ${op.vehiclePlate}`
    if (op.vehicleMobileNumber) return `Móvil ${op.vehicleMobileNumber}`
    if (op.vehiclePlate) return op.vehiclePlate
    return 'Sin vehículo'
  }

  return (
    <div className="space-y-5">
      {/* Cabecera principal */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
        <div>
          <div className="flex items-center gap-2 text-[#064e3b]">
            <Ticket className="h-5 w-5" />
            <h1 className="text-lg font-extrabold">{isDriver ? 'Validar pasajes' : 'Pasajes'}</h1>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {isDriver
              ? 'Consulta el registro digital antes de permitir el abordaje.'
              : `Cobro rápido por QR en oficina · Agencia ${currentBranch.name}`}
          </p>
        </div>
        {canRegister && (
          <button
            type="button"
            data-tutorial-target="tickets-new-operation"
            onClick={() => {
              setShowForm((value) => !value)
              setError('')
              setNotice('')
            }}
            className="min-h-11 rounded-xl bg-[#064e3b] px-5 py-2.5 text-sm font-extrabold text-[#facc15] shadow-sm hover:bg-emerald-800 inline-flex items-center gap-2"
          >
            <Plus className="h-4 w-4" />
            {showForm ? 'Cerrar formulario' : 'Nuevo pasaje'}
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Formulario simplificado de Nuevo Pasaje (estilo Nueva Encomienda) */}
      {showForm && canRegister && (
        <form
          data-tutorial-target="tickets-sale-form"
          onSubmit={handleCreate}
          className="rounded-2xl border-2 border-[#064e3b]/20 bg-white shadow-md overflow-hidden"
        >
          <div className="bg-[#064e3b] px-5 py-3.5 text-white flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#facc15] text-[#064e3b] flex items-center justify-center shrink-0">
                <Ticket className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-extrabold leading-tight">Registrar pasaje</h2>
                <p className="text-[11px] text-emerald-100">
                  Paso rápido: ruta, móvil/conductor, cantidad y precio. Luego confirmas el QR.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              aria-label="Cerrar nuevo pasaje"
              className="p-1.5 rounded-lg hover:bg-emerald-800 text-emerald-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 sm:p-5 space-y-5">
            {/* 1. Ruta y Fecha */}
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-2 space-y-1.5" data-tutorial-target="tickets-route">
                <span className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-[#064e3b]">
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  1. Ruta
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(['punata', 'cochabamba'] as const).map((origin) => {
                    const active = originBranchId === origin
                    const label = origin === 'punata' ? 'Punata → Cochabamba' : 'Cochabamba → Punata'
                    return (
                      <button
                        key={origin}
                        type="button"
                        onClick={() => handleSetRoute(origin)}
                        aria-pressed={active}
                        className={`min-h-12 px-4 py-2.5 rounded-xl border-2 text-sm font-extrabold transition flex items-center justify-center gap-2 ${
                          active
                            ? 'bg-emerald-50 border-[#064e3b] text-[#064e3b] shadow-sm'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <label className="block space-y-1.5" data-tutorial-target="tickets-travel-date">
                <span className="block text-xs font-extrabold uppercase tracking-wide text-[#064e3b]">
                  2. Fecha del viaje
                </span>
                <input
                  type="date"
                  required
                  value={travelDate}
                  onChange={(e) => setTravelDate(e.target.value)}
                  className="min-h-12 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </label>
            </div>

            {/* 2. Móvil y Conductor con buscador e inline create */}
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5" data-tutorial-target="tickets-driver-select">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-[#064e3b]">
                  <Truck className="w-3.5 h-3.5" />
                  3. Móvil y conductor *
                </span>
                <button
                  type="button"
                  onClick={() => setShowQuickCreateDriver(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-white border border-emerald-300 px-2.5 py-1.5 text-xs font-bold text-[#064e3b] hover:bg-emerald-50"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Nuevo móvil / conductor
                </button>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3.5" />
                  <input
                    type="text"
                    value={driverSearch}
                    onChange={(e) => setDriverSearch(e.target.value)}
                    placeholder="Buscar por móvil, placa o conductor..."
                    className="min-h-11 w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                </div>
                <select
                  aria-label="Chofer"
                  required
                  value={selectedDriverId}
                  onChange={(e) => handleSelectDriverDropdown(e.target.value)}
                  className="min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                >
                  <option value="">Seleccionar móvil / conductor</option>
                  {transportOptions.map((opt) => (
                    <option key={opt.key} value={opt.driverId}>
                      {opt.mobileNumber ? `Móvil ${opt.mobileNumber}` : 'Sin móvil'}
                      {opt.plate ? ` · ${opt.plate}` : ''} — {opt.driverName}
                    </option>
                  ))}
                </select>
              </div>

              {filteredTransportOptions.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 max-h-44 overflow-y-auto pr-0.5">
                  {filteredTransportOptions.slice(0, 12).map((opt) => {
                    const isSelected = selectedTransport?.key === opt.key
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => selectTransport(opt)}
                        className={`text-left rounded-xl border px-3 py-2 text-xs transition ${
                          isSelected
                            ? 'border-[#064e3b] bg-emerald-50 ring-2 ring-emerald-200'
                            : 'border-slate-200 bg-white hover:border-emerald-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-[#064e3b] truncate">
                            {opt.mobileNumber ? `Móvil ${opt.mobileNumber}` : 'Sin móvil'}
                            {opt.plate ? ` · ${opt.plate}` : ''}
                          </span>
                          <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                            {opt.hasAuthAccount ? 'Con cuenta' : 'Sin cuenta'}
                          </span>
                        </div>
                        <div className="mt-0.5 text-slate-700 font-medium truncate">{opt.driverName}</div>
                      </button>
                    )
                  })}
                </div>
              )}

              {selectedTransport && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Seleccionado: <strong>{selectedTransport.driverName}</strong>
                    {selectedTransport.mobileNumber ? ` · Móvil ${selectedTransport.mobileNumber}` : ''}
                    {selectedTransport.plate ? ` · Placa ${selectedTransport.plate}` : ''}
                  </span>
                  <span className="text-[10px] font-bold uppercase text-emerald-800">
                    {selectedTransport.hasAuthAccount ? 'Conductor con cuenta' : 'Conductor sin Auth'}
                  </span>
                </div>
              )}
            </div>

            {/* 3. Cantidad, Precio Unitario y Pasajero (opcional) */}
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5" data-tutorial-target="tickets-quantity">
                <label htmlFor="ticket-qty-input" className="block text-xs font-extrabold uppercase tracking-wide text-[#064e3b]">
                  4. Cantidad de pasajes
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Restar pasaje"
                    onClick={() => setQuantity(String(Math.max(1, (parseInt(quantity, 10) || 1) - 1)))}
                    className="h-12 w-11 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 flex items-center justify-center shrink-0"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <input
                    id="ticket-qty-input"
                    aria-label="Cantidad de pasajes"
                    type="number"
                    required
                    min="1"
                    max="100"
                    step="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    className="min-h-12 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 text-center text-base font-extrabold focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                  />
                  <button
                    type="button"
                    aria-label="Sumar pasaje"
                    onClick={() => setQuantity(String(Math.min(100, (parseInt(quantity, 10) || 1) + 1)))}
                    className="h-12 w-11 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 flex items-center justify-center shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <label className="block space-y-1.5" data-tutorial-target="tickets-manual-amount">
                <span className="block text-xs font-extrabold uppercase tracking-wide text-[#064e3b]">
                  5. Precio unitario (Bs) *
                </span>
                <input
                  aria-label="Importe por pasaje (Bs)"
                  type="text"
                  inputMode="decimal"
                  required
                  value={unitAmount}
                  onChange={(e) => setUnitAmount(e.target.value)}
                  placeholder="Ej. 15,00"
                  className="min-h-12 w-full rounded-xl border border-slate-300 px-3 text-base font-extrabold font-mono focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="block text-xs font-extrabold uppercase tracking-wide text-slate-600">
                  Pasajero (opcional)
                </span>
                <input
                  aria-label="Nombre del pasajero (opcional)"
                  value={passengerName}
                  onChange={(e) => setPassengerName(e.target.value)}
                  maxLength={120}
                  placeholder="Nombre si solicita"
                  className="min-h-12 w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-[#064e3b] focus:outline-none focus:ring-2 focus:ring-emerald-200"
                />
              </label>
            </div>

            {/* 4. Resumen y aviso QR */}
            <div data-tutorial-target="tickets-qr-guidance" className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
              <QrCode className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                Pago mediante <strong>QR en oficina</strong>. Al registrar, el pasaje queda <strong>Pendiente de verificación QR</strong> hasta que confirmes manualmente el abono en la cuenta de la agencia.
              </span>
            </div>

            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-emerald-950 space-y-0.5">
                <div>
                  <strong>{branchName(originBranchId)} → {branchName(destinationBranchId)}</strong> · {formatDate(travelDate)}
                </div>
                <div className="text-emerald-800">
                  {selectedTransport
                    ? `${selectedTransport.driverName}${selectedTransport.mobileNumber ? ` · Móvil ${selectedTransport.mobileNumber}` : ''}${selectedTransport.plate ? ` (${selectedTransport.plate})` : ''}`
                    : 'Sin móvil / conductor seleccionado'}
                  {' · '}
                  {Number.isInteger(count) && count > 0 ? `${count} pasaje(s)` : '0 pasajes'}
                </div>
              </div>
              <div className="text-right">
                <span className="block text-[11px] font-bold uppercase text-emerald-800">Total a verificar QR</span>
                <strong className="font-mono text-xl font-black text-[#064e3b]">
                  {formatCurrencyBob(totalCents, true)}
                </strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-slate-500">
                Agencia recaudadora: <strong>{currentBranch.name}</strong> · Operador: {currentUser.fullName}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-11 rounded-xl bg-[#064e3b] px-6 text-sm font-extrabold text-[#facc15] shadow hover:bg-emerald-800 disabled:opacity-50"
                >
                  {saving ? 'Guardando…' : 'Registrar operación'}
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Validar comprobante */}
      {(isDriver || canRegister) && (
        <section data-tutorial-target="tickets-driver-validation" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-extrabold text-slate-800">Comprobar comprobante</h2>
          <p className="mt-1 text-xs text-slate-600">
            Escribe o escanea el código impreso. La validación se registra con tu identidad de operador o conductor autorizado.
          </p>
          <form onSubmit={handleValidateTicket} className="mt-3 flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor="passenger-ticket-code">Código de pasaje</label>
            <input
              id="passenger-ticket-code"
              value={codeToValidate}
              onChange={(event) => setCodeToValidate(event.target.value.toUpperCase())}
              placeholder="PJE-…"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-300 px-3 font-mono text-sm uppercase"
              autoComplete="off"
            />
            <button
              disabled={saving}
              className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#064e3b] px-5 text-sm font-bold text-white disabled:opacity-50"
            >
              <TicketCheck className="h-4 w-4" />
              {saving ? 'Consultando…' : 'Validar pasaje'}
            </button>
          </form>
          <p className="mt-2 rounded-lg bg-amber-50 border border-amber-200 p-2 text-xs text-amber-900">
            No permitas abordar por una captura solamente. El código debe aparecer como pagado y verificado aquí.
          </p>
        </section>
      )}

      {/* Resumen pendiente de entrega al conductor */}
      {!isDriver && (
        <section data-tutorial-target="tickets-pending-settlement" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold text-slate-800">Pendiente de entregar a conductores</h2>
              <p className="text-xs text-slate-500">
                QR acreditado en la oficina; no se genera egreso automático hasta entregar el efectivo desde Caja.
              </p>
            </div>
            <Banknote className="h-5 w-5 text-amber-700" />
          </div>
          {pendingByDriver.length === 0 ? (
            <p className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-500">
              No hay entregas pendientes en esta agencia.
            </p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {pendingByDriver.map((item) => (
                <div key={item.uid} className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <div className="font-bold text-amber-950">{item.name}</div>
                  <div className="mt-1 text-xs text-amber-900">{item.operations} operación(es) pendientes</div>
                  <div className="mt-1 font-mono text-lg font-extrabold text-amber-950">
                    {formatCurrencyBob(item.amount, true)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Historial con pestañas rápidas */}
      <section
        data-tutorial-target={isDriver ? 'tickets-driver-assignments' : 'tickets-history'}
        className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold text-slate-800">
              {isDriver ? 'Mis pasajes asignados' : 'Historial de pasajes'}
            </h2>
            <p className="text-xs text-slate-500">
              {isDriver ? 'Solo pasajes asignados a tu cuenta.' : `Agencia consultada: ${currentBranch.name}`}
            </p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">
            {visibleOperations.length} registro(s)
          </span>
        </div>

        {!isDriver && (
          <div className="flex flex-wrap gap-2">
            {[
              { id: 'all' as QuickTab, label: 'Todos', count: operations.length },
              { id: 'pending_qr' as QuickTab, label: 'Pendientes QR', count: pendingQrCount },
              { id: 'pending_delivery' as QuickTab, label: 'Por entregar al conductor', count: pendingDeliveryCount },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setQuickTab(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                  quickTab === tab.id
                    ? 'bg-[#064e3b] border-[#064e3b] text-[#facc15]'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-2 items-center">
          <label className="relative flex-1 min-w-[200px]">
            <span className="sr-only">Buscar operación</span>
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="N.º, código, móvil, placa o conductor"
              className="min-h-10 w-full rounded-xl border border-slate-300 pl-9 pr-3 text-xs"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowAdvancedFilters((v) => !v)}
            className="min-h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
          >
            {showAdvancedFilters ? 'Ocultar filtros' : 'Más filtros'}
          </button>
        </div>

        {showAdvancedFilters && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5 pt-1">
            <label className="text-xs">
              <span className="sr-only">Filtrar por fecha</span>
              <input
                type="date"
                value={filterDate}
                onChange={(e) => setFilterDate(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-slate-300 px-2 text-xs"
              />
            </label>
            {!isDriver && (
              <label className="text-xs">
                <span className="sr-only">Filtrar por chofer</span>
                <select
                  value={filterDriver}
                  onChange={(e) => setFilterDriver(e.target.value)}
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="all">Todos los conductores</option>
                  {mergedDrivers.map((d) => (
                    <option key={d.driverId || d.uid} value={d.driverId || d.uid}>
                      {d.fullName}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!isDriver && (
              <label className="text-xs">
                <span className="sr-only">Filtrar por pago</span>
                <select
                  value={filterPayment}
                  onChange={(e) => setFilterPayment(e.target.value)}
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="all">Todos los pagos</option>
                  <option value="pending_verification">Pendiente de verificación</option>
                  <option value="paid_verified">Pagado y verificado</option>
                  <option value="cancelled">Anulado</option>
                </select>
              </label>
            )}
            <label className="text-xs">
              <span className="sr-only">Filtrar por uso</span>
              <select
                value={filterUse}
                onChange={(e) => setFilterUse(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs"
              >
                <option value="all">Todos los usos</option>
                <option value="pending_boarding">Pendiente de abordar</option>
                <option value="partially_used">Uso parcial</option>
                <option value="used">Utilizado</option>
              </select>
            </label>
            {!isDriver && (
              <label className="text-xs">
                <span className="sr-only">Filtrar entrega al chofer</span>
                <select
                  value={filterSettlement}
                  onChange={(e) => setFilterSettlement(e.target.value)}
                  className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="all">Todas las entregas</option>
                  <option value="pending_delivery">Pendiente de entrega</option>
                  <option value="delivered">Entregado</option>
                </select>
              </label>
            )}
          </div>
        )}

        {loading ? (
          <p className="p-4 text-center text-sm text-slate-500">Cargando operaciones…</p>
        ) : visibleOperations.length === 0 ? (
          <p className="rounded-xl bg-slate-50 p-5 text-center text-sm text-slate-500">
            No hay operaciones que coincidan con los filtros.
          </p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {visibleOperations.map((operation) => {
              const canVerify = canRegister && operation.paymentStatus === 'pending_verification'
              const canDeliver =
                canRegister &&
                operation.paymentStatus === 'paid_verified' &&
                operation.settlementStatus === 'pending_delivery'
              const canPrint =
                operation.paymentStatus === 'paid_verified' &&
                operation.paymentVerificationStatus === 'verified'
              return (
                <article
                  key={operation.id}
                  className="rounded-xl border border-slate-200 p-3.5 sm:p-4"
                  data-ticket-operation={operation.operationNumber}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="font-mono text-sm text-slate-900">{operation.operationNumber}</strong>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            operation.paymentStatus === 'paid_verified'
                              ? 'bg-emerald-100 text-emerald-800'
                              : operation.paymentStatus === 'cancelled'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-900'
                          }`}
                        >
                          {statusCopy[operation.paymentStatus]}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {routeName(operation)} · viaje {formatDate(operation.travelDate)}
                      </p>
                    </div>
                    <span className="rounded bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600">
                      {operation.branchId === 'punata' ? 'PUNATA' : 'COCHABAMBA'}
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                    <span className="text-slate-500">Conductor</span>
                    <strong>
                      {operation.driverName}
                      {operation.driverHasAuthAccount === false ? ' (sin cuenta)' : ''}
                    </strong>
                    <span className="text-slate-500">Móvil / Placa</span>
                    <strong>{formatVehicleBadge(operation)}</strong>
                    <span className="text-slate-500">Pasajes</span>
                    <strong>
                      {operation.usedCount}/{operation.quantity} utilizados
                    </strong>
                    <span className="text-slate-500">Total QR</span>
                    <strong className="font-mono">{formatCurrencyBob(operation.totalAmountCents, true)}</strong>
                    <span className="text-slate-500">Uso</span>
                    <strong>
                      {operation.useStatus === 'used'
                        ? 'Utilizado'
                        : operation.useStatus === 'partially_used'
                          ? 'Uso parcial'
                          : 'Pendiente de abordar'}
                    </strong>
                    <span className="text-slate-500">Entrega al conductor</span>
                    <strong>
                      {operation.settlementStatus === 'delivered'
                        ? 'Entregado'
                        : operation.paymentStatus === 'paid_verified'
                          ? 'Pendiente de entrega'
                          : '—'}
                    </strong>
                  </div>

                  {canReadAll && (
                    <div className="mt-2 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500">
                      Registró: {operation.createdByName} · Verificó: {operation.paymentVerifiedByName || '—'} · Ref. QR:{' '}
                      {operation.paymentReference || 'Sin referencia'}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {canVerify && (
                      <button
                        type="button"
                        onClick={() => {
                          setVerificationOperation(operation)
                          setConfirmedAmount('')
                          setPaymentReference('')
                          setError('')
                        }}
                        className="min-h-10 rounded-xl bg-emerald-700 px-3.5 text-xs font-extrabold text-white hover:bg-emerald-800"
                      >
                        Confirmar QR recibido
                      </button>
                    )}
                    {canPrint && (
                      <button
                        type="button"
                        onClick={() => void openTicketPreview(operation, true)}
                        className="flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
                      >
                        <Printer className="h-4 w-4" />
                        Reimprimir (duplicado)
                      </button>
                    )}
                    {canDeliver && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeliveryOperation(operation)
                          setAuthorizationCode('')
                          setError('')
                        }}
                        className="flex min-h-10 items-center gap-1.5 rounded-xl bg-amber-600 px-3 text-xs font-bold text-white hover:bg-amber-700"
                      >
                        <Banknote className="h-4 w-4" />
                        Entregar efectivo
                      </button>
                    )}
                    {canRegister && operation.paymentStatus === 'pending_verification' && (
                      <button
                        type="button"
                        onClick={() => {
                          setCancelOperation(operation)
                          setCancelReason('')
                          setError('')
                        }}
                        className="min-h-10 rounded-xl border border-rose-200 px-3 text-xs font-bold text-rose-700 hover:bg-rose-50"
                      >
                        Anular operación
                      </button>
                    )}
                    {isDriver && operation.paymentStatus === 'paid_verified' && operation.useStatus !== 'used' && (
                      <button
                        type="button"
                        onClick={() => setCodeToValidate(operation.ticketCode)}
                        className="min-h-10 rounded-xl bg-[#064e3b] px-3 text-xs font-bold text-white"
                      >
                        Validar esta operación
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* Modal: Verificación manual de QR recibido */}
      {verificationOperation && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm">
          <form onSubmit={handleVerify} className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl border border-slate-200">
            <div className="bg-[#064e3b] px-5 py-3.5 text-white flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-[#facc15]">Confirmar pago QR recibido</h2>
                <p className="mt-0.5 text-xs text-emerald-100">
                  {verificationOperation.operationNumber} · {routeName(verificationOperation)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVerificationOperation(null)}
                aria-label="Cerrar"
                className="rounded p-1 text-emerald-100 hover:bg-emerald-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-3.5">
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-center">
                <span className="block text-[11px] font-bold uppercase text-emerald-800">
                  Monto exacto que debe acreditarse por QR
                </span>
                <strong className="font-mono text-2xl font-black text-[#064e3b]">
                  {formatCurrencyBob(verificationOperation.totalAmountCents, true)}
                </strong>
                <div className="mt-1 text-xs text-emerald-900">
                  {verificationOperation.driverName} · {formatVehicleBadge(verificationOperation)} · {verificationOperation.quantity} pasaje(s)
                </div>
              </div>
              <p className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                <strong>Verificación manual de oficina:</strong> el sistema no consulta el banco automáticamente. Confirma solo después de comprobar el abono en la cuenta QR autorizada.
              </p>
              <label className="block text-xs font-bold text-slate-700">
                Importe que aparece recibido (Bs)
                <input
                  required
                  inputMode="decimal"
                  value={confirmedAmount}
                  onChange={(e) => setConfirmedAmount(e.target.value)}
                  placeholder="Ingresar importe exacto recibido"
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-mono font-bold"
                />
              </label>
              <label className="block text-xs font-bold text-slate-700">
                Referencia bancaria (opcional)
                <input
                  value={paymentReference}
                  onChange={(e) => setPaymentReference(e.target.value)}
                  maxLength={120}
                  placeholder="N.º de transacción o comprobante"
                  className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-normal"
                />
              </label>
              <label className="flex items-start gap-2 text-xs text-slate-700">
                <input type="checkbox" required className="mt-0.5" />
                Ya comprobé manualmente que el dinero exacto se acreditó en la cuenta QR de la oficina.
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setVerificationOperation(null)}
                  className="min-h-10 rounded-xl border border-slate-300 px-4 text-xs font-bold text-slate-700"
                >
                  Volver
                </button>
                <button
                  disabled={saving}
                  className="min-h-10 rounded-xl bg-emerald-700 px-4 text-xs font-extrabold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {saving ? 'Verificando…' : 'Confirmar pago recibido'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Anular operación pendiente */}
      {cancelOperation && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm">
          <form onSubmit={handleCancel} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h2 className="text-sm font-extrabold text-slate-900">Anular operación pendiente</h2>
            <p className="text-xs text-slate-600">
              {cancelOperation.operationNumber}. Solo pueden anularse operaciones pendientes de verificación QR.
            </p>
            <label className="block text-xs font-bold text-slate-700">
              Motivo
              <input
                required
                minLength={3}
                maxLength={300}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 text-sm font-normal"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCancelOperation(null)}
                className="min-h-10 rounded-xl border border-slate-300 px-4 text-xs font-bold"
              >
                Volver
              </button>
              <button
                disabled={saving}
                className="min-h-10 rounded-xl bg-rose-700 px-4 text-xs font-bold text-white"
              >
                {saving ? 'Anulando…' : 'Anular operación'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Entregar efectivo al conductor */}
      {deliveryOperation && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm">
          <form onSubmit={handleDelivery} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl border border-slate-200">
            <h2 className="text-sm font-extrabold text-slate-900">Entregar efectivo al conductor</h2>
            <p className="text-xs text-slate-600">
              {deliveryOperation.operationNumber} · {deliveryOperation.driverName}
            </p>
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3">
              <div className="text-xs text-amber-900">Efectivo a entregar</div>
              <strong className="font-mono text-xl text-amber-950">
                {formatCurrencyBob(deliveryOperation.pendingSettlementCents, true)}
              </strong>
              <div className="mt-1 text-[11px] text-amber-900">
                Se descontará del efectivo físico de la caja abierta. La acción no se puede repetir.
              </div>
            </div>
            <label className="block text-xs font-bold text-slate-700">
              Código de autorización (solo si Caja lo solicita)
              <input
                value={authorizationCode}
                onChange={(e) => setAuthorizationCode(e.target.value.toUpperCase())}
                className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 px-3 font-mono text-sm font-normal"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeliveryOperation(null)}
                className="min-h-10 rounded-xl border border-slate-300 px-4 text-xs font-bold"
              >
                Volver
              </button>
              <button
                disabled={saving}
                className="min-h-10 rounded-xl bg-amber-700 px-4 text-xs font-bold text-white"
              >
                {saving ? 'Registrando…' : 'Confirmar entrega en efectivo'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Vista previa e impresión del pasaje pagado */}
      {printPreview && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-2 sm:p-5">
          <div className="flex h-[96vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3 sm:p-4">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900">
                  {printPreview.reprint ? 'Reimpresión · Pasaje pagado' : 'Pasaje pagado listo para imprimir'}
                </h2>
                <p className="text-xs text-slate-500">
                  {printPreview.operation.operationNumber} · Respaldo de oficina y comprobante para pasajero/conductor.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs font-semibold text-slate-700">
                  Papel
                  <select
                    aria-label="Ancho de papel"
                    value={paperWidth}
                    onChange={async (e) => {
                      const width = Number(e.target.value) as PassengerTicketPaperWidth
                      setPaperWidth(width)
                      const html = await buildPassengerTicketPairHtml(printPreview.operation, {
                        paperWidth: width,
                        reprint: printPreview.reprint,
                        ...printPreview.presentation,
                        documentTemplate: printPreview.template,
                      })
                      setPrintPreview({ ...printPreview, html })
                    }}
                    className="ml-1.5 rounded-lg border border-slate-300 px-2 py-1"
                  >
                    <option value={58}>58 mm</option>
                    <option value={80}>80 mm</option>
                  </select>
                </label>
                <button
                  type="button"
                  aria-label="Cerrar comprobantes"
                  onClick={() => setPrintPreview(null)}
                  className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <iframe
              ref={iframeRef}
              title="Vista previa de los dos comprobantes"
              srcDoc={printPreview.html}
              className="min-h-0 flex-1 bg-slate-100"
            />
            <div className="flex flex-wrap justify-end gap-2 border-t p-3">
              <button
                type="button"
                onClick={() => setPrintPreview(null)}
                className="min-h-10 rounded-xl border border-slate-300 px-4 text-xs font-bold text-slate-700"
              >
                Cerrar
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    printPassengerTicketPair(iframeRef.current)
                  } catch (err) {
                    setActionError(err)
                  }
                }}
                className="flex min-h-10 items-center gap-2 rounded-xl bg-[#064e3b] px-5 text-xs font-extrabold text-[#facc15] hover:bg-emerald-800"
              >
                <Printer className="h-4 w-4" />
                Imprimir pasaje pagado
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal rápido: crear móvil/conductor sin Auth sin salir de Pasajes */}
      <QuickCreateDriverModal
        isOpen={showQuickCreateDriver}
        currentUser={currentUser}
        defaultBranchId="both"
        onClose={() => setShowQuickCreateDriver(false)}
        onSaved={(saved) => {
          setShowQuickCreateDriver(false)
          setSelectedDriverId(saved.driverId)
          setVehicleId(saved.vehicleId || '')
          setDriverSearch('')
          setBackendDrivers((prev) => {
            const exists = prev.some((d) => (d.driverId || d.uid) === saved.driverId)
            if (exists) return prev
            return [
              ...prev,
              {
                id: saved.driverId,
                driverId: saved.driverId,
                uid: saved.driverId,
                authUid: null,
                hasAuthAccount: false,
                recordType: 'administrative',
                fullName: saved.fullName,
                phone: saved.phone,
                mobileNumber: saved.mobileNumber,
                assignedMobileNumber: saved.mobileNumber,
                plate: saved.plate,
                assignedVehiclePlate: saved.plate,
                vehicleId: saved.vehicleId,
                branchId: saved.branchId || 'both',
                isActive: true,
                status: 'active',
              },
            ]
          })
          setNotice(`Conductor ${saved.fullName} (Móvil ${saved.mobileNumber} · ${saved.plate}) registrado y seleccionado.`)
        }}
      />
    </div>
  )
}
