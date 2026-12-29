import { hasOperationalRole, isOperationalAdmin } from '../auth/operationalRoles'
import { ShipmentTransfer } from './ShipmentTransfer'
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import type { QueryDocumentSnapshot } from 'firebase/firestore'
import {
  Package,
  Plus,
  ShieldCheck,
  Search,
  Truck,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Download,
  PackageCheck,
} from 'lucide-react'
import type { Shipment, UserProfile, Branch } from '../../types'
import { formatCurrencyBob } from '../../domain/parcelEngine'
import {
  getFriendlyShipmentStatusLabel,
  isShipmentPendingDestinationReception,
  isShipmentReadyForCounterDelivery,
} from '../../domain/shipmentValidation'
import { ShipmentDetailModal } from './ShipmentDetailModal'
import { ShipmentReceptionModal } from './ShipmentReceptionModal'
import { searchShipmentsServer, fetchShipmentsPage, fetchShipmentByTrackingCode } from '../../services/shipmentService'
import { fetchShipmentContacts } from '../../services/incidentService'
import { elapsedFullDays, receptionDate } from '../../utils/shipmentTiming'
import { fetchShipmentNotifications, markShipmentNotificationRead } from '../../services/shipmentNotificationService'
import { getB4Setting } from '../../services/b4SettingsService'

interface ShipmentsManagementViewProps {
  shipments: Shipment[]
  currentUser: UserProfile
  currentBranch: Branch
  onOpenNewWizard: () => void
  onOpenDeliveryModal: (targetShipment?: Shipment) => void
  onOpenDrivers?: () => void
  simpleTransferEnabled?: boolean
  onShipmentUpdated?: (updated: Shipment) => void
  backendConnected: boolean
  isCloudEnvironment: boolean
  renderLocalTransfer?: (shipment: Shipment) => React.ReactNode
}

const ShipmentNotifications: React.FC<{ branchId: string }> = ({ branchId }) => {
  const [notifications, setNotifications] = useState<import('../../types').ShipmentNotification[]>([])
  const [preferences, setPreferences] = useState({ shipmentRegisteredVisible: true, unreadShipmentAlertsVisible: true })
  const [message, setMessage] = useState('')
  const refresh = useCallback(async () => {
    const [entries, setting] = await Promise.all([fetchShipmentNotifications(branchId), getB4Setting('notifications')])
    setNotifications(entries)
    setPreferences({
      shipmentRegisteredVisible: setting?.value?.shipmentRegisteredVisible !== false,
      unreadShipmentAlertsVisible: setting?.value?.unreadShipmentAlertsVisible !== false,
    })
  }, [branchId])
  useEffect(() => { void refresh().catch(() => setMessage('No se pudieron consultar los avisos de encomiendas.')) }, [refresh])
  const visible = notifications.filter(entry => preferences.shipmentRegisteredVisible && (!preferences.unreadShipmentAlertsVisible || !entry.isReadByCurrentUser))
  if (!preferences.shipmentRegisteredVisible || !visible.length) return message ? <p role="status" className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{message}</p> : null
  return <section className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4" aria-label="Avisos de encomiendas">
    <div className="flex items-center justify-between gap-3"><h2 className="font-bold text-amber-950">Avisos de encomiendas · {visible.length}</h2><button type="button" className="text-xs underline" onClick={() => void refresh().catch(() => setMessage('No se pudieron actualizar los avisos.'))}>Actualizar</button></div>
    {message && <p role="status" className="mt-2 text-xs">{message}</p>}
    <ul className="mt-2 divide-y divide-amber-200">{visible.slice(0, 8).map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><strong>{entry.trackingCode}</strong> · {entry.status} · {new Date(entry.createdAtIso).toLocaleString('es-BO', { timeZone: 'America/La_Paz' })}</span>{!entry.isReadByCurrentUser && <button type="button" className="rounded border border-amber-700 px-2 py-1 text-xs" onClick={() => void markShipmentNotificationRead({ notificationId: entry.id, branchId }).then(refresh).catch(() => setMessage('No se pudo marcar como leído.'))}>Marcar leído</button>}</li>)}</ul>
  </section>
}

export const ShipmentsManagementView: React.FC<ShipmentsManagementViewProps> = ({
  shipments,
  currentUser,
  currentBranch,
  onOpenNewWizard,
  onOpenDeliveryModal,
  onOpenDrivers,
  onShipmentUpdated,
  backendConnected,
  isCloudEnvironment,
  renderLocalTransfer,
  simpleTransferEnabled,
}) => {
  const [searchTerm, setSearchTerm] = useState('')
  const [listTab, setListTab] = useState<'to_receive' | 'to_deliver' | 'delivered' | 'history'>('history')
  const [directionFilter, setDirectionFilter] = useState<'all' | 'origin' | 'destination'>('all')
  const [receptionTarget, setReceptionTarget] = useState<Shipment | null>(null)
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const rangeActive = !searchTerm.trim() && Boolean(fromDate || toDate)
  const invalidRange = rangeActive && Boolean(fromDate && toDate && fromDate > toDate)
  const createdFrom = rangeActive && fromDate ? new Date(fromDate + 'T00:00:00-04:00').toISOString() : undefined
  const createdUntil = rangeActive && toDate
    ? new Date(Date.parse(toDate + 'T00:00:00-04:00') + 86_400_000).toISOString()
    : undefined
  const [statusFilter, setStatusFilter] = useState('all')
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [showFollowUp, setShowFollowUp] = useState(false)
  const [contactSummary, setContactSummary] = useState<Record<string, import('../../types').ShipmentContact[]>>({})
  const [currentPage, setCurrentPage] = useState(1)
  const pageSize = 10

  // Estado para la ficha de detalle de encomienda
  const [selectedShipment, setSelectedShipment] = useState<Shipment | null>(null)
  const [isDetailOpen, setIsDetailOpen] = useState(false)

  // Búsqueda del lado del servidor para registros fuera de ventana
  const [serverResults, setServerResults] = useState<Shipment[]>([])
  const [isSearchingServer, setIsSearchingServer] = useState(false)

  // Paginación continua del servidor para registros históricos antiguos
  const [historicalShipments, setHistoricalShipments] = useState<Shipment[]>([])
  const [lastVisibleDoc, setLastVisibleDoc] = useState<QueryDocumentSnapshot | null>(null)
  const [hasMoreHistory, setHasMoreHistory] = useState(true)
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)

  const historyRevision = useRef(0)
  const handleLoadMoreHistory = async () => {
    if (isLoadingHistory || !hasMoreHistory || invalidRange) return
    const revision = historyRevision.current
    setIsLoadingHistory(true)
    try {
      const res = await fetchShipmentsPage({
        branchId: currentBranch.id,
        pageSize: 30,
        lastVisibleDoc: lastVisibleDoc ?? undefined,
        createdFrom,
        createdUntil,
      })
      if (revision !== historyRevision.current) return
      if (res.shipments.length > 0) {
        setHistoricalShipments(prev => [...prev, ...res.shipments])
        setLastVisibleDoc(res.lastDoc)
      }
      setHasMoreHistory(res.hasMore)
    } catch (err) {
      console.warn('Error al cargar historial del servidor:', err)
    } finally {
      if (revision === historyRevision.current) setIsLoadingHistory(false)
    }
  }

  useEffect(() => {
    const term = searchTerm.trim()
    if (renderLocalTransfer || term.length < 4) {
      setServerResults([])
      return
    }

    const timer = setTimeout(async () => {
      setIsSearchingServer(true)
      try {
        const results = await searchShipmentsServer(term, currentBranch.id)
        setServerResults(results)
      } catch (err) {
        console.warn('Error en búsqueda de servidor:', err)
      } finally {
        setIsSearchingServer(false)
      }
    }, 350)

    return () => clearTimeout(timer)
  }, [searchTerm, currentBranch.id, renderLocalTransfer])

  useEffect(() => {
    historyRevision.current++
    setIsLoadingHistory(false)
    setHistoricalShipments([])
    setLastVisibleDoc(null)
    setHasMoreHistory(true)
    setCurrentPage(1)
    if (!rangeActive || invalidRange || renderLocalTransfer) return
    let active = true
    setIsLoadingHistory(true)
    fetchShipmentsPage({ branchId: currentBranch.id, pageSize: 30, createdFrom, createdUntil })
      .then(result => {
        if (!active) return
        setHistoricalShipments(result.shipments)
        setLastVisibleDoc(result.lastDoc)
        setHasMoreHistory(result.hasMore)
      })
      .catch(error => { if (active) console.warn('Error al cargar el rango histórico:', error) })
      .finally(() => { if (active) setIsLoadingHistory(false) })
    return () => { active = false }
  }, [rangeActive, invalidRange, createdFrom, createdUntil, currentBranch.id, renderLocalTransfer])

  const combinedShipments = useMemo(() => {
    const map = new Map<string, Shipment>()
    for (const s of shipments) {
      map.set(s.id, s)
    }
    for (const s of historicalShipments) {
      if (!map.has(s.id)) {
        map.set(s.id, s)
      }
    }
    for (const s of serverResults) {
      if (!map.has(s.id)) {
        map.set(s.id, s)
      }
    }
    const list = Array.from(map.values())
    list.sort((a, b) => {
      const timeA = a.createdAtIso ? new Date(a.createdAtIso).getTime() : 0
      const timeB = b.createdAtIso ? new Date(b.createdAtIso).getTime() : 0
      return timeB - timeA
    })
    return list
  }, [shipments, historicalShipments, serverResults])

  const uncollectedShipments = useMemo(() => combinedShipments.filter((shipment) => shipment.status === 'uncollected'), [combinedShipments])

  useEffect(() => {
    let cancelled = false
    if (renderLocalTransfer || uncollectedShipments.length === 0) {
      setContactSummary({})
      return
    }
    Promise.all(uncollectedShipments.map(async (shipment) => [shipment.id, await fetchShipmentContacts(shipment.id, currentBranch.id)] as const))
      .then((entries) => { if (!cancelled) setContactSummary(Object.fromEntries(entries)) })
      .catch(() => { if (!cancelled) setContactSummary({}) })
    return () => { cancelled = true }
  }, [uncollectedShipments, currentBranch.id, renderLocalTransfer])

  const followUpRows = useMemo(() => uncollectedShipments.map((shipment) => {
    const contacts = contactSummary[shipment.id] || []
    const received = receptionDate(shipment)
    return { shipment, days: elapsedFullDays(received), lastContact: contacts[0] || null, contactCount: contacts.length }
  }).sort((a, b) => (b.days ?? -1) - (a.days ?? -1)), [uncollectedShipments, contactSummary])



  // 1. Cálculos de pestañas operativas (Por recibir, Recibidas / Por entregar, Entregadas, Historial)
  const dailySummary = useMemo(() => {
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())
    let registeredToday = 0
    let toReceive = 0
    let toDeliver = 0
    let deliveredCount = 0

    for (const s of combinedShipments) {
      const sDate = s.createdAtIso ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date(s.createdAtIso)) : ''
      if (sDate === todayStr && s.originBranchId === currentBranch.id) {
        registeredToday++
      }
      if (s.destinationBranchId === currentBranch.id && isShipmentPendingDestinationReception(s.status)) {
        toReceive++
      } else if (
        s.destinationBranchId === currentBranch.id &&
        (isShipmentReadyForCounterDelivery(s.status) || s.status === 'partially_received')
      ) {
        toDeliver++
      } else if (s.status === 'delivered') {
        deliveredCount++
      }
    }

    return { registeredToday, toReceive, toDeliver, deliveredCount }
  }, [combinedShipments, currentBranch.id])

  const canReceiveShipment = useCallback(
    (s: Shipment) => {
      if (!hasOperationalRole(currentUser, ['secretaria', 'encargado_agencia', 'directiva_admin'])) return false
      if (!isShipmentPendingDestinationReception(s.status)) return false
      const isAdmin = isOperationalAdmin(currentUser)
      const allowed = new Set([currentUser.primaryBranchId, ...(currentUser.allowedBranchIds || [])])
      if (!isAdmin && !allowed.has(s.destinationBranchId)) return false
      return s.destinationBranchId === currentBranch.id || isAdmin
    },
    [currentUser, currentBranch.id],
  )

  const canDeliverShipment = useCallback(
    (s: Shipment) => {
      if (!hasOperationalRole(currentUser, ['secretaria', 'encargado_agencia', 'directiva_admin'])) return false
      if (!isShipmentReadyForCounterDelivery(s.status)) return false
      const isAdmin = isOperationalAdmin(currentUser)
      const allowed = new Set([currentUser.primaryBranchId, ...(currentUser.allowedBranchIds || [])])
      if (!isAdmin && !allowed.has(s.destinationBranchId)) return false
      return s.destinationBranchId === currentBranch.id || isAdmin
    },
    [currentUser, currentBranch.id],
  )

  // 2. Filtrado reactivo de encomiendas (pestaña operativa + búsqueda + filtros)
  const filteredShipments = useMemo(() => {
    return combinedShipments.filter(s => {
      if (invalidRange) return false
      if (createdFrom && (!s.createdAtIso || s.createdAtIso < createdFrom)) return false
      if (createdUntil && (!s.createdAtIso || s.createdAtIso >= createdUntil)) return false
      if (statusFilter !== 'all' && s.status !== statusFilter) return false
      if (paymentFilter !== 'all' && s.paymentStatus !== paymentFilter) return false

      // Si hay búsqueda activa por texto, buscar sobre todo el conjunto visible de la sucursal
      if (!searchTerm.trim()) {
        if (listTab === 'to_receive') {
          if (s.destinationBranchId !== currentBranch.id || !isShipmentPendingDestinationReception(s.status)) return false
        } else if (listTab === 'to_deliver') {
          if (
            s.destinationBranchId !== currentBranch.id ||
            (!isShipmentReadyForCounterDelivery(s.status) && s.status !== 'partially_received')
          ) return false
        } else if (listTab === 'delivered') {
          if (s.status !== 'delivered') return false
        } else if (listTab === 'history') {
          if (directionFilter === 'origin' && s.originBranchId !== currentBranch.id) return false
          if (directionFilter === 'destination' && s.destinationBranchId !== currentBranch.id) return false
        }
      } else {
        const term = searchTerm.toLowerCase().trim()
        const cleanTerm = term.replace(/-/g, '')
        const cleanTracking = (s.trackingCode || '').toLowerCase().replace(/-/g, '')

        const matchCode = cleanTracking.includes(cleanTerm) || s.trackingCode?.toLowerCase().includes(term)
        const matchSender =
          s.sender?.name?.toLowerCase().includes(term) ||
          s.sender?.phone?.includes(term) ||
          s.sender?.docNumber?.toLowerCase().includes(term)
        const matchRecipient =
          s.recipient?.name?.toLowerCase().includes(term) ||
          s.recipient?.phone?.includes(term) ||
          s.recipient?.docNumber?.toLowerCase().includes(term)
        const matchVehicle =
          s.assignedVehicle?.mobileNumber?.toLowerCase().includes(term) ||
          s.assignedVehicle?.vehiclePlate?.toLowerCase().includes(term) ||
          s.assignedVehicle?.driverName?.toLowerCase().includes(term)

        if (!matchCode && !matchSender && !matchRecipient && !matchVehicle) return false
      }

      return true
    })
  }, [combinedShipments, statusFilter, paymentFilter, searchTerm, invalidRange, createdFrom, createdUntil, listTab, directionFilter, currentBranch.id])

  // 3. Paginación
  const totalPages = Math.max(1, Math.ceil(filteredShipments.length / pageSize))
  const paginatedShipments = useMemo(() => {
    const start = (currentPage - 1) * pageSize
    return filteredShipments.slice(start, start + pageSize)
  }, [filteredShipments, currentPage, pageSize])

  const liveSelectedShipment = combinedShipments.find(shipment => shipment.id === selectedShipment?.id) ?? selectedShipment
  const transferAction = liveSelectedShipment && simpleTransferEnabled && !renderLocalTransfer &&
    hasOperationalRole(currentUser, ['secretaria', 'directiva_admin', 'encargado_agencia'])
    ? (liveSelectedShipment.originBranchId === currentBranch.id &&
       ['received', 'pending_dispatch'].includes(liveSelectedShipment.status) && !liveSelectedShipment.manifestId
      ? 'depart'
      : liveSelectedShipment.destinationBranchId === currentBranch.id && liveSelectedShipment.status === 'in_transit' &&
          liveSelectedShipment.singleTransfer && liveSelectedShipment.manifestId
        ? 'receive' : null)
    : null

  const handleRowClick = (shipment: Shipment) => {
    setSelectedShipment(shipment)
    setIsDetailOpen(true)
  }

  return (
    <div className="space-y-5">
      <ShipmentNotifications branchId={currentBranch.id} />

      {/* Aviso destacado cuando hay guías por recibir en esta agencia */}
      {dailySummary.toReceive > 0 && listTab !== 'to_receive' && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border-2 border-emerald-500 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2.5 text-sm font-bold text-emerald-950">
            <PackageCheck className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>
              Tienes <strong>{dailySummary.toReceive}</strong> encomienda(s) pendiente(s) de recibir en {currentBranch.name}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => { setListTab('to_receive'); setStatusFilter('all'); setCurrentPage(1) }}
            className="px-4 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold"
          >
            Ver por recibir
          </button>
        </div>
      )}

      {/* Encabezado y Acciones Principales de Ventanilla */}
      <div className="bg-white p-5 rounded-2xl shadow-sm border border-slate-200 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
              Encomiendas · {currentBranch.name}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Registra envíos en 2 pasos, marca <strong>RECIBIDO</strong> al llegar y pulsa <strong>ENTREGAR</strong> al entregar al cliente.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenDrivers && (
              <button
                type="button"
                onClick={onOpenDrivers}
                className="px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Truck className="w-3.5 h-3.5 text-[#064e3b]" />
                Conductores y Móviles
              </button>
            )}
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold ${
              backendConnected ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
            }`}>
              <span className={`w-2 h-2 rounded-full ${backendConnected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              {isCloudEnvironment ? 'Cloud Conectado' : 'Modo Operativo'}
            </span>
          </div>
        </div>

        {/* Botones principales + KPIs compactos */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
          <div className="lg:col-span-5 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={onOpenNewWizard}
              data-tutorial-target="btn-new-shipment"
              className="flex-1 py-3.5 px-5 bg-[#064e3b] hover:bg-[#065f46] text-[#facc15] font-black text-sm rounded-2xl shadow-md border-2 border-emerald-950 flex items-center justify-center gap-2 transition active:scale-[0.99]"
            >
              <Plus className="w-5 h-5 stroke-[3]" />
              <span>NUEVA ENCOMIENDA</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenDeliveryModal()}
              data-tutorial-target="btn-deliver-shipment"
              className="py-3.5 px-4 bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs rounded-2xl shadow flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4 text-[#facc15]" />
              <span>ENTREGAR</span>
            </button>
          </div>

          <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => { setListTab('to_receive'); setStatusFilter('all'); setCurrentPage(1) }}
              className={`p-2.5 rounded-xl border text-left transition ${listTab === 'to_receive' ? 'bg-amber-50 border-amber-400 ring-1 ring-amber-400' : 'bg-slate-50 border-slate-200 hover:bg-amber-50/50'}`}
            >
              <div className="text-[10px] font-bold uppercase text-amber-800 flex items-center gap-1"><PackageCheck className="w-3.5 h-3.5" />Por recibir</div>
              <div className="text-xl font-black font-mono text-amber-950">{dailySummary.toReceive}</div>
            </button>
            <button
              type="button"
              onClick={() => { setListTab('to_deliver'); setStatusFilter('all'); setCurrentPage(1) }}
              className={`p-2.5 rounded-xl border text-left transition ${listTab === 'to_deliver' ? 'bg-purple-50 border-purple-400 ring-1 ring-purple-400' : 'bg-slate-50 border-slate-200 hover:bg-purple-50/50'}`}
            >
              <div className="text-[10px] font-bold uppercase text-purple-800 flex items-center gap-1"><Boxes className="w-3.5 h-3.5" />Por entregar</div>
              <div className="text-xl font-black font-mono text-purple-950">{dailySummary.toDeliver}</div>
            </button>
            <button
              type="button"
              onClick={() => { setListTab('delivered'); setStatusFilter('all'); setCurrentPage(1) }}
              className={`p-2.5 rounded-xl border text-left transition ${listTab === 'delivered' ? 'bg-emerald-50 border-emerald-400 ring-1 ring-emerald-400' : 'bg-slate-50 border-slate-200 hover:bg-emerald-50/50'}`}
            >
              <div className="text-[10px] font-bold uppercase text-emerald-800 flex items-center gap-1"><ShieldCheck className="w-3.5 h-3.5" />Entregadas</div>
              <div className="text-xl font-black font-mono text-emerald-950">{dailySummary.deliveredCount}</div>
            </button>
            <button
              type="button"
              onClick={() => { setListTab('history'); setDirectionFilter('origin'); setCurrentPage(1) }}
              className={`p-2.5 rounded-xl border text-left transition ${listTab === 'history' ? 'bg-blue-50 border-blue-400 ring-1 ring-blue-400' : 'bg-slate-50 border-slate-200 hover:bg-blue-50/50'}`}
            >
              <div className="text-[10px] font-bold uppercase text-blue-800 flex items-center gap-1"><Package className="w-3.5 h-3.5" />Hoy origen</div>
              <div className="text-xl font-black font-mono text-blue-950">{dailySummary.registeredToday}</div>
            </button>
          </div>
        </div>
      </div>

      {/* Pestañas claras y barra de búsqueda */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="p-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filtros operativos de encomiendas">
            {([
              { id: 'to_receive', label: 'Por recibir', count: dailySummary.toReceive },
              { id: 'to_deliver', label: 'Recibidas / Por entregar', count: dailySummary.toDeliver },
              { id: 'delivered', label: 'Entregadas', count: dailySummary.deliveredCount },
              { id: 'history', label: 'Historial', count: combinedShipments.length },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={listTab === tab.id}
                onClick={() => { setListTab(tab.id); setCurrentPage(1) }}
                className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition flex items-center gap-1.5 ${
                  listTab === tab.id
                    ? 'bg-[#064e3b] text-[#facc15] shadow-sm'
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-emerald-50'
                }`}
              >
                <span>{tab.label}</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                  listTab === tab.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                }`}>
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px] justify-end">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                data-tutorial-target="shipment-search-input"
                value={searchTerm}
                onChange={e => {
                  setSearchTerm(e.target.value)
                  setCurrentPage(1)
                }}
                placeholder="Buscar guía, cliente, CI, móvil o placa..."
                className="w-full pl-9 pr-14 py-2 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#064e3b] bg-white"
              />
              <div className="absolute right-2.5 top-2 flex items-center gap-1">
                {isSearchingServer && <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />}
                {searchTerm && !isSearchingServer && (
                  <button type="button" onClick={() => setSearchTerm('')} className="text-[11px] text-slate-500 hover:text-slate-800 font-bold">
                    Limpiar
                  </button>
                )}
              </div>
            </div>

            {listTab === 'history' && !searchTerm.trim() && (
              <select
                aria-label="Dirección de encomienda"
                value={directionFilter}
                onChange={e => { setDirectionFilter(e.target.value as 'all' | 'origin' | 'destination'); setCurrentPage(1) }}
                className="bg-white border border-slate-300 text-slate-700 py-2 px-2.5 rounded-xl font-semibold text-xs"
              >
                <option value="all">Todas ({currentBranch.code})</option>
                <option value="origin">Emitidas aquí</option>
                <option value="destination">Destinadas aquí</option>
              </select>
            )}

            <select
              value={paymentFilter}
              onChange={e => { setPaymentFilter(e.target.value); setCurrentPage(1) }}
              className="bg-white border border-slate-300 text-slate-700 py-2 px-2.5 rounded-xl font-semibold text-xs"
            >
              <option value="all">Todo pago</option>
              <option value="paid">Pagado</option>
              <option value="pending">Por pagar</option>
            </select>

            <button
              type="button"
              onClick={() => setShowFollowUp((value) => !value)}
              className="px-2.5 py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 font-bold text-xs"
            >
              {showFollowUp ? 'Ocultar rezagos' : 'Rezagos'}
            </button>
          </div>
        </div>

        {!renderLocalTransfer && listTab === 'history' && (
          <div className="px-3 py-2 border-b border-slate-100 bg-white flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 font-semibold text-slate-600">Desde <input type="date" className="rounded-lg border border-slate-300 px-2 py-1" value={fromDate} onChange={event => setFromDate(event.target.value)} /></label>
            <label className="flex items-center gap-1.5 font-semibold text-slate-600">Hasta <input type="date" className="rounded-lg border border-slate-300 px-2 py-1" value={toDate} onChange={event => setToDate(event.target.value)} /></label>
            {(fromDate || toDate) && <button type="button" className="text-xs font-bold text-[#064e3b] underline" onClick={() => { setFromDate(''); setToDate('') }}>Quitar fechas</button>}
            <select
              value={statusFilter}
              onChange={e => { setStatusFilter(e.target.value); if (e.target.value === 'cancelled') { setListTab('history'); setDirectionFilter('all'); setPaymentFilter('all') } setCurrentPage(1) }}
              className="bg-slate-50 border border-slate-300 text-slate-700 py-1 px-2 rounded-lg font-semibold text-xs"
            >
              <option value="all">Todos los estados</option>
              <option value="received">Registrada (por recibir)</option>
              <option value="in_transit">En camino</option>
              <option value="received_at_dest">Recibida en destino</option>
              <option value="partially_received">Recibida con faltante</option>
              <option value="incident_investigation">En revisión</option>
              <option value="stored">En almacén</option>
              <option value="delivered">Entregada</option>
              <option value="uncollected">No recogida</option>
              <option value="cancelled">Anulada</option>
            </select>
            {!renderLocalTransfer && <p className="text-xs text-slate-600">Para corregir o anular, abra la guía. Este filtro solo busca por estado.</p>}
            {invalidRange && <span role="alert" className="text-red-700 font-semibold">La fecha inicial debe ser anterior a la final.</span>}
          </div>
        )}

        {showFollowUp && (
          <div className="bg-amber-50 border-b border-amber-200 p-4 space-y-3">
            <div>
              <h2 className="text-sm font-black text-amber-950">Seguimiento de rezagos</h2>
              <p className="text-[11px] text-amber-900/80">Ordenado por días desde recepción. No cambia estados ni genera acciones automáticas.</p>
            </div>
            {followUpRows.length === 0 ? <p className="text-xs text-amber-900">No hay encomiendas no recogidas en esta sucursal.</p> : (
              <div className="space-y-2">
                {followUpRows.map(({ shipment, days, lastContact, contactCount }) => (
                  <button key={shipment.id} type="button" onClick={() => handleRowClick(shipment)} className="w-full text-left bg-white border border-amber-200 rounded-xl p-3 hover:border-amber-400">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-black text-slate-900">{shipment.trackingCode}</span>
                      <span className="text-xs font-bold text-amber-800">{days === null ? 'Recepción sin fecha' : `${days} días desde recepción`}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-600">{lastContact ? `Último contacto: ${lastContact.result} · ${new Date(lastContact.contactedAtIso).toLocaleString('es-BO')}` : 'Sin contactos registrados'} · {contactCount} gestión(es)</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div data-tutorial-target="shipments-table-row">
          {paginatedShipments.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Package className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-700">
                {listTab === 'to_receive' && !searchTerm.trim()
                  ? 'No hay encomiendas pendientes de recibir en esta agencia.'
                  : listTab === 'to_deliver' && !searchTerm.trim()
                    ? 'No hay encomiendas listas para entregar en esta agencia.'
                    : 'No se encontraron encomiendas con los filtros activos.'}
              </p>
              {combinedShipments.length === 0 && (
                <button
                  type="button"
                  onClick={onOpenNewWizard}
                  className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] rounded-xl text-xs font-bold shadow-sm"
                >
                  <Plus className="w-4 h-4" />
                  Registrar primera encomienda
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase font-bold tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3">Código</th>
                    <th className="py-2.5 px-2.5">Remitente / Destinatario</th>
                    <th className="py-2.5 px-2.5">Ruta</th>
                    <th className="py-2.5 px-2 text-center">Bultos</th>
                    <th className="py-2.5 px-2.5">Móvil / Conductor</th>
                    <th className="py-2.5 px-2.5">Pago</th>
                    <th className="py-2.5 px-2.5">Estado</th>
                    <th className="py-2.5 px-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedShipments.map(s => {
                    const isPaid = s.paymentStatus === 'paid'
                    const showReceiveBtn = canReceiveShipment(s)
                    const showDeliverBtn = canDeliverShipment(s)
                    const friendlyStatus = getFriendlyShipmentStatusLabel(s.status, {
                      isOrigin: s.originBranchId === currentBranch.id,
                      isDestination: s.destinationBranchId === currentBranch.id,
                    })
                    const dateShort = s.createdAtIso
                      ? new Date(s.createdAtIso).toLocaleDateString('es-BO', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '-'

                    return (
                      <tr
                        key={s.id}
                        onClick={() => handleRowClick(s)}
                        className="hover:bg-emerald-50/50 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-mono font-black text-slate-900">{s.trackingCode}</div>
                          <div className="text-[10px] text-slate-500 font-mono">{dateShort}</div>
                        </td>
                        <td className="py-3 px-2.5 max-w-[190px]">
                          <div className="font-bold text-slate-900 truncate" title={s.recipient?.name}>
                            Para: {s.recipient?.name}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate" title={s.sender?.name}>
                            De: {s.sender?.name}
                          </div>
                        </td>
                        <td className="py-3 px-2.5 whitespace-nowrap font-semibold text-slate-700">
                          {s.originBranchId === 'punata' ? 'Punata' : 'Cbb'} → {s.destinationBranchId === 'punata' ? 'Punata' : 'Cbb'}
                        </td>
                        <td className="py-3 px-2 text-center font-mono font-bold text-slate-800 whitespace-nowrap">
                          {s.packageCount || 1}
                        </td>
                        <td className="py-3 px-2.5 max-w-[170px]">
                          {s.assignedVehicle ? (
                            <>
                              <div className="font-bold text-[#064e3b] whitespace-nowrap">
                                Móvil {s.assignedVehicle.mobileNumber} · <span className="font-mono">{s.assignedVehicle.vehiclePlate}</span>
                              </div>
                              <div className="text-[11px] text-slate-600 truncate">{s.assignedVehicle.driverName}</div>
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400 italic">Histórica sin asignar</span>
                          )}
                        </td>
                        <td className="py-3 px-2.5 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{formatCurrencyBob(s.finalAmountCents, true)}</div>
                          <span className={`inline-block mt-0.5 text-[9px] font-extrabold uppercase px-1.5 py-0.5 rounded ${
                            isPaid ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}>
                            {isPaid ? 'PAGADO' : 'POR PAGAR'}
                          </span>
                        </td>
                        <td className="py-3 px-2.5 whitespace-nowrap">
                          <span className={`inline-block text-[10px] font-bold px-2 py-1 rounded-full ${
                            s.status === 'delivered' ? 'bg-emerald-100 text-emerald-900' :
                            isShipmentPendingDestinationReception(s.status) ? 'bg-amber-100 text-amber-900' :
                            s.status === 'partially_received' || s.status === 'incident_investigation' ? 'bg-rose-100 text-rose-900' :
                            'bg-purple-100 text-purple-900'
                          }`}>
                            {friendlyStatus}
                          </span>
                          {(() => {
                            const days = elapsedFullDays(receptionDate(s))
                            return days === null || s.status === 'delivered' ? null : (
                              <div className="text-[10px] text-amber-700 mt-0.5">{days} d en agencia</div>
                            )
                          })()}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            {showReceiveBtn && s.deliveryType === 'home' && s.destinationBranchId === currentBranch.id && (
                              <button type="button" onClick={() => onOpenDeliveryModal(s)} className="rounded-xl bg-emerald-900 p-2 text-xs font-bold text-white">
                                Confirmar domicilio
                              </button>
                            )}
                            {showReceiveBtn && (
                              <button
                                type="button"
                                onClick={() => setReceptionTarget(s)}
                                className="px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1"
                              >
                                <PackageCheck className="w-3.5 h-3.5 text-[#facc15]" />
                                {s.deliveryType === 'home' ? 'Recibido en agencia' : 'RECIBIDO'}
                              </button>
                            )}
                            {showDeliverBtn && (
                              <button
                                type="button"
                                onClick={() => onOpenDeliveryModal(s)}
                                className="px-3 py-2 rounded-xl bg-[#064e3b] hover:bg-emerald-900 text-[#facc15] text-xs font-extrabold shadow-sm inline-flex items-center gap-1"
                              >
                                <ShieldCheck className="w-3.5 h-3.5" />
                                ENTREGAR
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRowClick(s)}
                              className="px-2.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold"
                            >
                              {!renderLocalTransfer && s.status !== 'cancelled' && hasOperationalRole(currentUser, ['secretaria','encargado_agencia','directiva_admin']) ? 'Ver / Corregir' : 'Ver'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Paginación */}
          <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <span>
                Página <strong>{currentPage}</strong> de <strong>{totalPages}</strong> ({filteredShipments.length} en vista)
              </span>
              {hasMoreHistory && (
                <button
                  type="button"
                  onClick={handleLoadMoreHistory}
                  disabled={isLoadingHistory}
                  className="ml-2 inline-flex items-center gap-1.5 px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-[11px] font-bold text-[#064e3b] transition"
                >
                  {isLoadingHistory ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>{isLoadingHistory ? 'Cargando...' : 'Cargar más antiguas'}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-40 transition"
                title="Página anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-40 transition"
                title="Página siguiente"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Modal de confirmación RECIBIDO */}
      <ShipmentReceptionModal
        isOpen={Boolean(receptionTarget)}
        shipment={receptionTarget}
        onClose={() => setReceptionTarget(null)}
        onReceived={async (shipmentId, newStatus, receivedPackages, receivedAtIso) => {
          const target = combinedShipments.find(item => item.id === shipmentId)
          if (target) {
            const optimistic: Shipment = {
              ...target,
              status: newStatus as Shipment['status'],
              arrivedPackages: receivedPackages,
              arrivedAtIso: receivedAtIso,
            }
            onShipmentUpdated?.(optimistic)
            if (selectedShipment?.id === shipmentId) setSelectedShipment(optimistic)
            const fresh = await fetchShipmentByTrackingCode(target.trackingCode).catch(() => null)
            if (fresh) {
              setServerResults(prev => prev.map(item => item.id === fresh.id ? fresh : item))
              setHistoricalShipments(prev => prev.map(item => item.id === fresh.id ? fresh : item))
              onShipmentUpdated?.(fresh)
              if (selectedShipment?.id === shipmentId) setSelectedShipment(fresh)
            }
          }
        }}
      />

      {/* Modal Ficha Completa de Encomienda */}
      <ShipmentDetailModal key={isDetailOpen ? selectedShipment?.id : "closed"}
        shipment={liveSelectedShipment}
        transfer={liveSelectedShipment && transferAction && (
          <ShipmentTransfer key={liveSelectedShipment.id + ':' + transferAction} shipment={liveSelectedShipment} action={transferAction}
            onDone={async () => {
              const updated = await fetchShipmentByTrackingCode(liveSelectedShipment.trackingCode)
              if (updated) {
                setSelectedShipment(updated)
                setServerResults(previous => previous.map(item => item.id === updated.id ? updated : item))
                setHistoricalShipments(previous => previous.map(item => item.id === updated.id ? updated : item))
                onShipmentUpdated?.(updated)
              }
            }}
          />
        )}
        localTransfer={selectedShipment && renderLocalTransfer?.(selectedShipment)}
        isOpen={isDetailOpen}
        onClose={() => {
          setIsDetailOpen(false)
          setSelectedShipment(null)
        }}
        currentUser={currentUser}
        currentBranchId={currentBranch.id}
        onShipmentUpdated={(updated) => {
          setSelectedShipment(updated)
          setServerResults(previous => previous.map(item => item.id === updated.id ? updated : item))
          setHistoricalShipments(previous => previous.map(item => item.id === updated.id ? updated : item))
          if (onShipmentUpdated) onShipmentUpdated(updated)
        }}
        onReceiveShipment={(target) => {
          setIsDetailOpen(false)
          setReceptionTarget(target)
        }}
        onDeliverShipment={(target) => {
          setIsDetailOpen(false)
          onOpenDeliveryModal(target)
        }}
      />
    </div>
  )
}
