import React, { useState, useEffect, useMemo } from 'react'
import {
  X,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Package,
  MapPin,
  Users,
  Plus,
  Trash2,
  Printer,
  AlertCircle,
  Copy,
  Check,
  Truck,
  Search,
  FileText,
  UserPlus,
} from 'lucide-react'
import type {
  Shipment,
  ParcelCustomer,
  ParcelItem,
  PaymentTiming,
  PaymentMethod,
  DriverDirectoryEntry,
  Vehicle,
} from '../../types/index.ts'
import { INITIAL_BRANCHES } from '../../domain/expresoPunataConfig.ts'
import { calculateParcelPricing, formatCurrencyBob, type ParcelTariffConfig } from '../../domain/parcelEngine.ts'
import { getDeliveryTypeLabel } from '../../domain/deliveryType.ts'
import {
  validateContactPhones,
  validatePersonIdentity,
} from '../../domain/shipmentValidation.ts'
import { fetchSystemConfig } from '../../services/configService.ts'
import { automaticParcelPricingEnabled } from '../../config/features.ts'
import { createShipmentThroughBackend, extractCustomerSuggestions } from '../../services/shipmentService.ts'
import { subscribeVehicles } from '../../services/dispatchService.ts'
import {
  buildTransportPairOptions,
  filterDriversAndVehicles,
  subscribeOperationalDrivers,
  type TransportPairOption,
} from '../../services/driverRegistryService.ts'
import { QuickCreateDriverModal } from '../drivers/OperationalDriversModal.tsx'
import { printShipmentGuidePdf } from '../../services/pdfService.ts'
import { printEngine } from '../../services/printing/printEngineService.ts'
import { DEFAULT_SWORN_DECLARATION_TEXT } from '../../services/printing/documentTemplates.ts'
import { useAuth } from '../auth/authContextValue.ts'
import { subscribeActiveCashShift } from '../../services/cashService.ts'

interface WizardProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: (shipment: Shipment) => void
  existingShipments: Shipment[]
  tutorialStep?: number | null
  demo?: { branchId: string; operator: string; register: (shipment: Partial<Shipment>) => Shipment }
}

const DEMO_TRANSPORT_OPTIONS: TransportPairOption[] = [
  {
    key: 'demo-drv-1::demo-veh-1',
    driverId: 'demo-drv-1',
    driverName: 'Juan Mamani (Demo)',
    driverPhone: '71700001',
    hasAuthAccount: false,
    vehicleId: 'demo-veh-1',
    mobileNumber: '12',
    plate: '4055-EPN',
    branchId: 'both',
    isActive: true,
  },
  {
    key: 'demo-drv-2::demo-veh-2',
    driverId: 'demo-drv-2',
    driverName: 'Carlos Quispe (Demo)',
    driverPhone: '71700002',
    hasAuthAccount: false,
    vehicleId: 'demo-veh-2',
    mobileNumber: '18',
    plate: '5120-EPN',
    branchId: 'both',
    isActive: true,
  },
]

const parcelLabels: Record<ParcelItem['category'], string> = {
  bundle: 'Bulto', jewelry: 'Bisutería', envelope: 'Sobre', box: 'Caja', food: 'Alimentos',
  documents: 'Documentos', clothing: 'Ropa', electronics: 'Electrónica', parts: 'Repuestos',
  fragile: 'Frágil', perishable: 'Perecedero', general: 'Encomienda general', other: 'Otro',
}

export const NewShipmentWizardModal: React.FC<WizardProps> = ({
  isOpen,
  onClose,
  onSuccess,
  existingShipments,
  tutorialStep,
  demo,
}) => {
  const { currentBranchId: authBranchId, userProfile, hasRole } = useAuth()
  const currentBranchId = demo?.branchId || authBranchId
  const isDirectiva = hasRole(['directiva_admin'])

  const customerSuggestions = useMemo(
    () => extractCustomerSuggestions(existingShipments),
    [existingShipments],
  )

  // 1: Trayecto y Clientes | 2: Carga, Móvil y Pago | 3: Éxito
  const [step, setStep] = useState<number>(1)
  const wasOpenRef = React.useRef(false)
  useEffect(() => {
    if (isOpen && tutorialStep && tutorialStep >= 1 && tutorialStep <= 2) setStep(tutorialStep)
  }, [isOpen, tutorialStep])
  useEffect(() => {
    if (isOpen && !wasOpenRef.current && step === 3) {
      setStep(1)
      setCreatedShipment(null)
      setErrorMessage(null)
      setValidationErrors({})
      setPrintFeedback('')
      setIdempotencyKey(`idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`)
      setSender({ name: '', phone: '', docType: 'CI', docNumber: '' })
      setRecipient({ name: '', phone: '', docType: 'CI', docNumber: '' })
      setNoPhoneConfirmed(false)
      setDeliveryType('agency')
      setDeliveryAddress('')
      setItems([
        {
          description: '',
          category: 'bundle',
          quantity: 1,
          packaging: 'paquete',
          weightKg: 2,
          isFragile: false,
          isPerishable: false,
        },
      ])
      setPaymentTiming('origin_paid')
      setPaymentMethod('cash')
      setDiscountBob(0)
      setCustomPriceBob('')
      setIsPriceCustomized(false)
      setPriceAdjustmentReason('')
      setTransportQuery('')
      setSelectedTransport(null)
    }
    wasOpenRef.current = isOpen
  }, [isOpen, step])

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isPrintingGuide, setIsPrintingGuide] = useState(false)
  const [printFeedback, setPrintFeedback] = useState('')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({})
  const [createdShipment, setCreatedShipment] = useState<Shipment | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)

  const [idempotencyKey, setIdempotencyKey] = useState<string>(
    () => `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
  )

  // Paso 1: Trayecto y Clientes
  const defaultDest = currentBranchId === 'punata' ? 'cochabamba' : 'punata'
  const [originBranchId, setOriginBranchId] = useState(currentBranchId || 'punata')
  const [destinationBranchId, setDestinationBranchId] = useState(defaultDest)
  const [deliveryType, setDeliveryType] = useState<'agency' | 'home'>('agency')
  const [deliveryAddress, setDeliveryAddress] = useState('')

  const [sender, setSender] = useState<ParcelCustomer>({
    name: '',
    phone: '',
    docType: 'CI',
    docNumber: '',
  })
  const [recipient, setRecipient] = useState<ParcelCustomer>({
    name: '',
    phone: '',
    docType: 'CI',
    docNumber: '',
  })
  const [noPhoneConfirmed, setNoPhoneConfirmed] = useState(false)
  const [senderSearchQuery, setSenderSearchQuery] = useState('')
  const [recipientSearchQuery, setRecipientSearchQuery] = useState('')

  // Paso 2: Carga, Móvil y Pago
  const [items, setItems] = useState<ParcelItem[]>([
    {
      description: '',
      category: 'bundle',
      quantity: 1,
      packaging: 'paquete',
      weightKg: 2,
      isFragile: false,
      isPerishable: false,
      handlingNotes: '',
    },
  ])
  const [prohibitedNoticeAccepted, setProhibitedNoticeAccepted] = useState(true)

  const [paymentTiming, setPaymentTiming] = useState<Exclude<PaymentTiming, 'origin_paid' | 'origin_pending'> | 'origin_paid'>('origin_paid')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash')
  const [discountBob, setDiscountBob] = useState<number>(0)
  const [customPriceBob, setCustomPriceBob] = useState<string>('')
  const [isPriceCustomized, setIsPriceCustomized] = useState(false)
  const [priceAdjustmentReason, setPriceAdjustmentReason] = useState('')
  const [systemTariffs, setSystemTariffs] = useState<Partial<ParcelTariffConfig> | null>(null)
  const [cashShiftState, setCashShiftState] = useState<'checking' | 'open' | 'closed' | 'unavailable'>('checking')

  // Móvil y Conductor
  const [drivers, setDrivers] = useState<DriverDirectoryEntry[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [transportQuery, setTransportQuery] = useState('')
  const [selectedTransport, setSelectedTransport] = useState<TransportPairOption | null>(null)
  const [isQuickDriverModalOpen, setIsQuickDriverModalOpen] = useState(false)

  useEffect(() => {
    if (!isOpen || demo) return
    const stopDrivers = subscribeOperationalDrivers(setDrivers)
    const stopVehicles = subscribeVehicles(setVehicles)
    return () => {
      stopDrivers()
      stopVehicles()
    }
  }, [isOpen, demo])

  useEffect(() => {
    if (!isOpen || demo || !userProfile?.uid || !originBranchId) return
    setCashShiftState('checking')
    return subscribeActiveCashShift(
      userProfile.uid,
      originBranchId,
      (shift) => setCashShiftState(shift ? 'open' : 'closed'),
      () => setCashShiftState('unavailable'),
    )
  }, [isOpen, demo, originBranchId, userProfile?.uid])

  useEffect(() => {
    let isMounted = true
    if (automaticParcelPricingEnabled && isOpen && !demo) {
      fetchSystemConfig()
        .then((res) => {
          if (isMounted && res.config?.tariffs) {
            setSystemTariffs({
              baseFeeCents: res.config.tariffs.baseFeeCents,
              freeWeightKg: res.config.tariffs.freeWeightKg,
              extraKgRateCents: res.config.tariffs.extraKgRateCents,
              homeDeliveryFeeCents: res.config.tariffs.homeDeliveryFeeCents,
            })
          }
        })
        .catch((err) => {
          console.warn('[NewShipmentWizardModal] No se pudo cargar tarifas del sistema:', err)
        })
    }
    return () => {
      isMounted = false
    }
  }, [isOpen, demo])

  const transportOptions = useMemo(() => {
    if (demo) return DEMO_TRANSPORT_OPTIONS
    const eligible = drivers.filter(d => !d.branchId || d.branchId === 'both' || d.branchId === originBranchId)
    return buildTransportPairOptions(eligible, vehicles, { onlyActive: true })
  }, [demo, drivers, vehicles, originBranchId])

  const filteredTransportOptions = useMemo(
    () => filterDriversAndVehicles(transportOptions, transportQuery).slice(0, 8),
    [transportOptions, transportQuery],
  )

  if (!isOpen) return null

  const originBranch = INITIAL_BRANCHES.find((b) => b.id === originBranchId)
  const destBranch = INITIAL_BRANCHES.find((b) => b.id === destinationBranchId)

  // Pricing calculation
  const totalWeight = items.reduce((sum, it) => sum + (Number(it.weightKg) || 0) * (Number(it.quantity) || 1), 0)
  const totalPackages = items.reduce((sum, it) => sum + (Number(it.quantity) || 1), 0)
  const pricing = automaticParcelPricingEnabled
    ? calculateParcelPricing(totalWeight, deliveryType, discountBob, systemTariffs || undefined)
    : null
  const suggestedAmountCents = pricing?.finalAmountCents ?? null
  const customPriceTrimmed = customPriceBob.trim()
  const isValidNumberFormat = /^\d+(\.\d{1,2})?$/.test(customPriceTrimmed)
  const numericCustomBob = isValidNumberFormat ? parseFloat(customPriceTrimmed) : NaN
  const isCustomNumberValid = isPriceCustomized && !isNaN(numericCustomBob) && numericCustomBob >= 0

  let customPriceError: string | null = null
  if (isPriceCustomized) {
    if (!isValidNumberFormat || isNaN(numericCustomBob) || numericCustomBob < 0) {
      customPriceError = 'Ingrese un monto válido en Bs (máximo 2 decimales).'
    } else if (numericCustomBob === 0 && priceAdjustmentReason.trim().length < 3) {
      customPriceError = 'Para un precio de Bs 0.00 es obligatorio especificar el motivo.'
    }
  }

  const manualPriceIsValid = isCustomNumberValid && isValidNumberFormat && customPriceError === null
  const effectiveFinalAmountCents = manualPriceIsValid
    ? Math.round(numericCustomBob * 100)
    : automaticParcelPricingEnabled && !isPriceCustomized
      ? suggestedAmountCents ?? -1
      : -1

  const isZeroPrice = effectiveFinalAmountCents === 0

  const senderPhoneCheck = validateContactPhones(sender.phone, recipient.phone, noPhoneConfirmed)
  const bothPhonesEmpty = !sender.phone.trim() && !recipient.phone.trim()

  // Validaciones por paso
  const validateStep = (targetStep: number): boolean => {
    const errors: Record<string, string> = {}

    if (targetStep === 1) {
      if (originBranchId === destinationBranchId) {
        errors.route = 'La agencia de origen y destino deben ser distintas.'
      }
      if (deliveryType === 'home' && deliveryAddress.trim().length < 4) {
        errors.deliveryAddress = 'Ingresa la dirección exacta de entrega a domicilio.'
      }
      const senderCheck = validatePersonIdentity(sender, 'remitente')
      if (senderCheck.errors.name) errors.senderName = senderCheck.errors.name
      if (senderCheck.errors.docNumber) errors.senderDoc = senderCheck.errors.docNumber
      if (senderCheck.errors.phone) errors.senderPhone = senderCheck.errors.phone

      const recipientCheck = validatePersonIdentity(recipient, 'destinatario')
      if (recipientCheck.errors.name) errors.recipientName = recipientCheck.errors.name
      if (recipientCheck.errors.docNumber) errors.recipientDoc = recipientCheck.errors.docNumber
      if (recipientCheck.errors.phone) errors.recipientPhone = recipientCheck.errors.phone

      if (!senderCheck.errors.phone && !recipientCheck.errors.phone) {
        const phonePair = validateContactPhones(sender.phone, recipient.phone, noPhoneConfirmed)
        if (!phonePair.valid && phonePair.error) {
          errors.phones = phonePair.error
        }
      }
    }

    if (targetStep === 2) {
      if (items.length === 0 || items.some((it) => Number(it.quantity) < 1)) {
        errors.items = 'Ingrese al menos una unidad por bulto.'
      }
      if (effectiveFinalAmountCents < 0) {
        errors.price = customPriceError || 'Ingresa el precio acordado de la encomienda.'
      } else if (isZeroPrice && priceAdjustmentReason.trim().length < 3) {
        errors.price = 'Para un precio de Bs 0.00 especifica el motivo.'
      }
      if (!selectedTransport) {
        errors.transport = 'Selecciona el móvil y conductor asignado para esta encomienda.'
      }
      if (!prohibitedNoticeAccepted) {
        errors.notice = 'Debes confirmar la declaración de contenido antes de emitir la guía.'
      }
      if (!demo && userProfile?.role === 'secretaria' && cashShiftState === 'closed') {
        errors.cash = 'Tu turno de caja está cerrado. Abre Caja antes de emitir la guía.'
      }
      if (!demo && paymentTiming === 'origin_paid' && cashShiftState === 'closed') {
        errors.cash = 'Abre tu turno de caja para registrar un cobro en origen, o elige Por pagar en destino.'
      }
    }

    setValidationErrors(errors)
    return Object.keys(errors).length === 0
  }

  const handleNextStep = () => {
    setErrorMessage(null)
    if (validateStep(1)) {
      setStep(2)
    } else {
      setErrorMessage('Revisa los datos marcados en el Paso 1 antes de continuar.')
    }
  }

  const handleAddItem = () => {
    setItems((prev) => [
      ...prev,
      {
        description: '',
        category: 'bundle',
        quantity: 1,
        packaging: 'paquete',
        weightKg: 1,
        isFragile: false,
        isPerishable: false,
      },
    ])
  }

  const handleRemoveItem = (index: number) => {
    setItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev))
  }

  const handleUpdateItem = (index: number, patch: Partial<ParcelItem>) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)))
  }

  const matchingSuggestions = (queryText: string) => {
    const needle = queryText.trim().toLowerCase()
    if (needle.length < 2) return []
    return customerSuggestions
      .filter((c) => {
        const hay = `${c.name} ${c.docNumber || ''} ${c.phone || ''}`.toLowerCase()
        return hay.includes(needle)
      })
      .slice(0, 6)
  }

  const handleSelectSenderSuggestion = (c: ParcelCustomer) => {
    setSender({
      name: c.name,
      phone: c.phone || '',
      docType: c.docType && c.docType !== 'NINGUNO' ? c.docType : 'CI',
      docNumber: c.docNumber || '',
    })
    setSenderSearchQuery('')
  }

  const handleSelectRecipientSuggestion = (c: ParcelCustomer) => {
    setRecipient({
      name: c.name,
      phone: c.phone || '',
      docType: c.docType && c.docType !== 'NINGUNO' ? c.docType : 'CI',
      docNumber: c.docNumber || '',
    })
    setRecipientSearchQuery('')
  }

  const handleSubmitShipment = async () => {
    if (isSubmitting) return
    setErrorMessage(null)
    if (!validateStep(1)) {
      setStep(1)
      setErrorMessage('Corrige los datos del Paso 1 antes de emitir la guía.')
      return
    }
    if (!validateStep(2)) {
      setErrorMessage('Corrige los campos marcados antes de emitir la guía.')
      return
    }
    if (!selectedTransport) return

    setIsSubmitting(true)
    try {
      const input: Parameters<typeof createShipmentThroughBackend>[0] = {
        originBranchId,
        destinationBranchId,
        deliveryType,
        deliveryAddress: deliveryType === 'home' ? deliveryAddress.trim() : undefined,
        sender: {
          ...sender,
          name: sender.name.trim(),
          docNumber: (sender.docNumber || '').trim(),
          phone: sender.phone.trim(),
        },
        recipient: {
          ...recipient,
          name: recipient.name.trim(),
          docNumber: (recipient.docNumber || '').trim(),
          phone: recipient.phone.trim(),
        },
        noPhoneContactConfirmed: bothPhonesEmpty && noPhoneConfirmed,
        vehicleId: selectedTransport.vehicleId,
        driverId: selectedTransport.driverId,
        items: items.map((it) => ({
          ...it,
          description: [parcelLabels[it.category], it.description.trim()].filter(Boolean).join(' · '),
          quantity: Number(it.quantity) || 1,
          weightKg: Number(it.weightKg) || 0,
        })),
        paymentTiming,
        paymentMethod: paymentTiming === 'origin_paid' ? paymentMethod : undefined,
        discountCents: pricing?.discountCents ?? 0,
        ...(suggestedAmountCents === null ? {} : { suggestedAmountCents }),
        agreedAmountCents: effectiveFinalAmountCents,
        pricingMode: automaticParcelPricingEnabled ? 'automatic' : 'manual',
        priceAdjustmentReason:
          (automaticParcelPricingEnabled && isPriceCustomized && priceAdjustmentReason.trim().length > 0) || isZeroPrice
            ? priceAdjustmentReason.trim()
            : undefined,
        prohibitedGoodsNoticeAccepted: prohibitedNoticeAccepted,
        idempotencyKey,
      }

      const result = demo
        ? {
            shipment: demo.register({
              ...input,
              packageCount: totalPackages,
              totalWeightKg: totalWeight,
              finalAmountCents: effectiveFinalAmountCents,
              assignedVehicle: {
                vehicleId: selectedTransport.vehicleId,
                mobileNumber: selectedTransport.mobileNumber,
                vehiclePlate: selectedTransport.plate,
                driverId: selectedTransport.driverId,
                driverUid: null,
                driverName: selectedTransport.driverName,
                driverPhone: selectedTransport.driverPhone,
              },
            }),
          }
        : await createShipmentThroughBackend(input)

      setCreatedShipment(result.shipment)
      setStep(3)
      onSuccess(result.shipment)
    } catch (err: unknown) {
      console.error('Error al emitir guía:', err)
      setErrorMessage(err instanceof Error ? err.message : 'Error inesperado al emitir la guía de encomienda.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleCopyCode = () => {
    if (createdShipment) {
      void navigator.clipboard.writeText(createdShipment.trackingCode)
      setCopiedCode(true)
      setTimeout(() => setCopiedCode(false), 2000)
    }
  }

  const handleResetForNew = () => {
    setStep(1)
    setCreatedShipment(null)
    setErrorMessage(null)
    setValidationErrors({})
    setPrintFeedback('')
    setIdempotencyKey(`idemp_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`)
    setSender({ name: '', phone: '', docType: 'CI', docNumber: '' })
    setRecipient({ name: '', phone: '', docType: 'CI', docNumber: '' })
    setNoPhoneConfirmed(false)
    setDeliveryType('agency')
    setDeliveryAddress('')
    setItems([
      {
        description: '',
        category: 'bundle',
        quantity: 1,
        packaging: 'paquete',
        weightKg: 2,
        isFragile: false,
        isPerishable: false,
      },
    ])
    setPaymentTiming('origin_paid')
    setPaymentMethod('cash')
    setDiscountBob(0)
    setCustomPriceBob('')
    setIsPriceCustomized(false)
    setPriceAdjustmentReason('')
    setTransportQuery('')
    setSelectedTransport(null)
  }

  const canSubmitStep2 =
    Boolean(selectedTransport) &&
    prohibitedNoticeAccepted &&
    effectiveFinalAmountCents >= 0 &&
    (!isZeroPrice || priceAdjustmentReason.trim().length >= 3) &&
    items.every((it) => Number(it.quantity) >= 1) &&
    (demo || paymentTiming !== 'origin_paid' || cashShiftState !== 'closed')

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Encabezado */}
        <div className="bg-[#064e3b] text-white px-5 py-3.5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#facc15] text-[#064e3b] flex items-center justify-center font-bold">
              <Package className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-extrabold leading-tight">
                {step === 3 ? 'Guía Emitida Correctamente' : 'Nueva Encomienda'}
              </h2>
              <p className="text-[11px] text-emerald-100">
                {step === 1 && 'Paso 1 de 2 — Trayecto y Clientes'}
                {step === 2 && 'Paso 2 de 2 — Carga, Móvil y Pago'}
                {step === 3 && 'Lista para impresión y recepción en destino'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar asistente de nueva encomienda"
            className="p-1.5 rounded-lg hover:bg-emerald-800 text-emerald-200 hover:text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Barra de 2 pasos */}
        {step <= 2 && (
          <div className="bg-emerald-50/70 border-b border-emerald-100 px-5 py-2.5 flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`flex items-center gap-2 text-xs font-extrabold px-3 py-1.5 rounded-lg transition ${
                step === 1 ? 'bg-[#064e3b] text-[#facc15]' : 'text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center text-[11px]">1</span>
              <span>Trayecto y Clientes</span>
            </button>
            <div className="h-0.5 flex-1 bg-emerald-200" />
            <button
              type="button"
              onClick={() => {
                if (step === 1) handleNextStep()
              }}
              className={`flex items-center gap-2 text-xs font-extrabold px-3 py-1.5 rounded-lg transition ${
                step === 2 ? 'bg-[#064e3b] text-[#facc15]' : 'text-slate-500'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center text-[11px]">2</span>
              <span>Carga, Móvil y Pago</span>
            </button>
          </div>
        )}

        {/* Contenido */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-4">
          {errorMessage && step <= 2 && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* ================================================================= */}
          {/* PASO 1: TRAYECTO Y CLIENTES                                       */}
          {/* ================================================================= */}
          {step === 1 && (
            <div className="space-y-4">
              {/* Ruta y Modalidad */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3">
                <h3 className="text-xs font-black uppercase tracking-wider text-[#064e3b] flex items-center gap-1.5">
                  <MapPin className="w-4 h-4" />
                  Ruta y modalidad de entrega
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Agencia de origen *</label>
                    <select
                      value={originBranchId}
                      disabled={!isDirectiva && !demo}
                      onChange={(e) => {
                        const nextOrigin = e.target.value
                        setOriginBranchId(nextOrigin)
                        if (nextOrigin === destinationBranchId) {
                          setDestinationBranchId(nextOrigin === 'punata' ? 'cochabamba' : 'punata')
                        }
                      }}
                      className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white disabled:bg-slate-100"
                    >
                      {INITIAL_BRANCHES.map((b) => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Agencia de destino *</label>
                    <select
                      value={destinationBranchId}
                      onChange={(e) => setDestinationBranchId(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white"
                    >
                      {INITIAL_BRANCHES.map((b) => (
                        <option key={b.id} value={b.id} disabled={b.id === originBranchId}>{b.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Modalidad de entrega *</label>
                    <select
                      aria-label="Modalidad de entrega"
                      value={deliveryType}
                      onChange={(e) => setDeliveryType(e.target.value as 'agency' | 'home')}
                      className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
                    >
                      <option value="agency">Retiro en agencia</option>
                      <option value="home">Entrega a domicilio</option>
                    </select>
                  </div>
                </div>

                {validationErrors.route && (
                  <p className="text-[11px] font-semibold text-red-700">{validationErrors.route}</p>
                )}

                {deliveryType === 'home' && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Dirección exacta de entrega *</label>
                    <input
                      type="text"
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      placeholder="Ej. Av. Heroínas #450 entre Ayacucho y Junín, timbre negro"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
                    />
                    {validationErrors.deliveryAddress && (
                      <p className="text-[11px] font-semibold text-red-700 mt-1">{validationErrors.deliveryAddress}</p>
                    )}
                  </div>
                )}
              </div>

              {/* Remitente y Destinatario */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Remitente */}
                <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#064e3b]" />
                    Remitente (quien envía)
                  </h3>

                  <div className="relative">
                    <input
                      type="text"
                      value={senderSearchQuery}
                      onChange={(e) => setSenderSearchQuery(e.target.value)}
                      placeholder="Buscar cliente por nombre o CI..."
                      className="w-full pl-8 pr-3 py-1.5 text-[11px] border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:ring-1 focus:ring-[#064e3b]"
                    />
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                    {matchingSuggestions(senderSearchQuery).length > 0 && (
                      <ul className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                        {matchingSuggestions(senderSearchQuery).map((c, idx) => (
                          <li key={`s-${idx}`}>
                            <button
                              type="button"
                              onClick={() => handleSelectSenderSuggestion(c)}
                              className="w-full px-3 py-2 text-left hover:bg-emerald-50 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-semibold text-slate-800 truncate">{c.name}</span>
                              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                CI: {c.docNumber || 'Sin CI'}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Nombre completo *</label>
                    <input
                      type="text"
                      value={sender.name}
                      onChange={(e) => setSender({ ...sender, name: e.target.value })}
                      placeholder="Nombres y apellidos"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                    />
                    {validationErrors.senderName && (
                      <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.senderName}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">Tipo</label>
                      <select
                        value={sender.docType === 'NINGUNO' ? 'CI' : sender.docType}
                        onChange={(e) => setSender({ ...sender, docType: e.target.value as ParcelCustomer['docType'] })}
                        className="w-full px-2 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                      >
                        <option value="CI">CI</option>
                        <option value="NIT">NIT</option>
                        <option value="PASAPORTE">Pas.</option>
                        <option value="OTRO">Otro</option>
                      </select>
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">Documento de identidad (CI) *</label>
                      <input
                        type="text"
                        value={sender.docNumber || ''}
                        onChange={(e) => setSender({ ...sender, docNumber: e.target.value })}
                        placeholder="Ej. 4567890"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                      />
                      {validationErrors.senderDoc && (
                        <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.senderDoc}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Teléfono (opcional)</label>
                    <input
                      type="tel"
                      value={sender.phone}
                      onChange={(e) => {
                        setSender({ ...sender, phone: e.target.value })
                        if (e.target.value.trim()) setNoPhoneConfirmed(false)
                      }}
                      placeholder="Ej. 71712345"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                    />
                    {validationErrors.senderPhone && (
                      <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.senderPhone}</p>
                    )}
                  </div>
                </div>

                {/* Destinatario */}
                <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#064e3b]" />
                    Destinatario (quien recibe)
                  </h3>

                  <div className="relative">
                    <input
                      type="text"
                      value={recipientSearchQuery}
                      onChange={(e) => setRecipientSearchQuery(e.target.value)}
                      placeholder="Buscar cliente por nombre o CI..."
                      className="w-full pl-8 pr-3 py-1.5 text-[11px] border border-slate-200 rounded-lg bg-slate-50 focus:bg-white focus:ring-1 focus:ring-[#064e3b]"
                    />
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                    {matchingSuggestions(recipientSearchQuery).length > 0 && (
                      <ul className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg max-h-44 overflow-y-auto divide-y divide-slate-100">
                        {matchingSuggestions(recipientSearchQuery).map((c, idx) => (
                          <li key={`r-${idx}`}>
                            <button
                              type="button"
                              onClick={() => handleSelectRecipientSuggestion(c)}
                              className="w-full px-3 py-2 text-left hover:bg-emerald-50 flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-semibold text-slate-800 truncate">{c.name}</span>
                              <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                CI: {c.docNumber || 'Sin CI'}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Nombre completo *</label>
                    <input
                      type="text"
                      value={recipient.name}
                      onChange={(e) => setRecipient({ ...recipient, name: e.target.value })}
                      placeholder="Nombres y apellidos"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                    />
                    {validationErrors.recipientName && (
                      <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.recipientName}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">Tipo</label>
                      <select
                        value={recipient.docType === 'NINGUNO' ? 'CI' : recipient.docType}
                        onChange={(e) => setRecipient({ ...recipient, docType: e.target.value as ParcelCustomer['docType'] })}
                        className="w-full px-2 py-2 text-xs border border-slate-300 rounded-xl bg-white"
                      >
                        <option value="CI">CI</option>
                        <option value="NIT">NIT</option>
                        <option value="PASAPORTE">Pas.</option>
                        <option value="OTRO">Otro</option>
                      </select>
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">Documento de identidad (CI) *</label>
                      <input
                        type="text"
                        value={recipient.docNumber || ''}
                        onChange={(e) => setRecipient({ ...recipient, docNumber: e.target.value })}
                        placeholder="Ej. 7891234"
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                      />
                      {validationErrors.recipientDoc && (
                        <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.recipientDoc}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Teléfono (opcional)</label>
                    <input
                      type="tel"
                      value={recipient.phone}
                      onChange={(e) => {
                        setRecipient({ ...recipient, phone: e.target.value })
                        if (e.target.value.trim()) setNoPhoneConfirmed(false)
                      }}
                      placeholder="Ej. 76543210"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                    />
                    {validationErrors.recipientPhone && (
                      <p className="text-[11px] text-red-700 mt-0.5">{validationErrors.recipientPhone}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Confirmación expresa si no se ingresó ningún teléfono */}
              {bothPhonesEmpty && (
                <div className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 space-y-2">
                  <p className="text-xs font-bold text-amber-950">
                    No se ingresó teléfono del remitente ni del destinatario.
                  </p>
                  <label className="flex items-start gap-2.5 text-xs text-amber-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={noPhoneConfirmed}
                      onChange={(e) => setNoPhoneConfirmed(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-[#064e3b] focus:ring-[#064e3b]"
                    />
                    <span>Confirmo expresamente registrar esta encomienda sin número de teléfono de contacto.</span>
                  </label>
                  {(validationErrors.phones || (!senderPhoneCheck.valid && senderPhoneCheck.requiresConfirmation)) && (
                    <p className="text-[11px] font-semibold text-red-700">
                      {validationErrors.phones || senderPhoneCheck.error}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ================================================================= */}
          {/* PASO 2: CARGA, MÓVIL Y PAGO                                       */}
          {/* ================================================================= */}
          {step === 2 && (
            <div className="space-y-4">
              {/* Carga y bultos */}
              <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-[#064e3b] flex items-center gap-1.5">
                    <Package className="w-4 h-4" />
                    Detalle de la encomienda
                  </h3>
                  <button
                    type="button"
                    onClick={handleAddItem}
                    className="text-xs font-bold text-[#064e3b] hover:underline flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Agregar bulto
                  </button>
                </div>

                <div className="space-y-2.5">
                  {items.map((item, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-2 items-end p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                      <label className="col-span-12 sm:col-span-4 text-xs font-bold">Categoría
                        <select aria-label="Categoría" className="mt-1 w-full rounded-lg border p-2" value={item.category} onChange={e => {
                          const category = e.target.value as ParcelItem['category']
                          handleUpdateItem(idx, { category, packaging: category === 'box' ? 'caja' : category === 'envelope' ? 'sobre' : 'paquete',
                            isFragile: category === 'fragile', isPerishable: category === 'food' || category === 'perishable' })
                        }}>
                          {Object.entries(parcelLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                        </select>
                      </label>
                      <div className="col-span-12 sm:col-span-8">
                        <label htmlFor={`item-description-${idx}`} className="block text-xs font-bold text-slate-600 mb-1">Descripción (opcional)</label>
                        <input
                          type="text"
                          id={`item-description-${idx}`} value={item.description}
                          onChange={(e) => handleUpdateItem(idx, { description: e.target.value })}
                          placeholder="Ej. Caja con repuestos"
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </div>
                      <div className="col-span-4 sm:col-span-2">
                        <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Bultos *</label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          value={item.quantity}
                          onChange={(e) => handleUpdateItem(idx, { quantity: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                          className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-bold"
                        />
                      </div>
                      <div className="col-span-4 sm:col-span-2">
                        <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Peso (kg)</label>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={item.weightKg ?? 0}
                          onChange={(e) => handleUpdateItem(idx, { weightKg: Math.max(0, Number(e.target.value) || 0) })}
                          className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </div>
                      <div className="col-span-4 sm:col-span-2 flex items-center justify-end gap-1">
                        <label className="text-[10px] font-semibold text-slate-600 flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={item.isFragile}
                            onChange={(e) => handleUpdateItem(idx, { isFragile: e.target.checked })}
                          />
                          Frágil
                        </label>
                        {items.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(idx)}
                            aria-label="Quitar ítem"
                            className="p-1 text-red-600 hover:bg-red-50 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {validationErrors.items && <p className="text-[11px] font-semibold text-red-700">{validationErrors.items}</p>}
              </div>

              {/* Móvil y Conductor */}
              <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/40 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-black uppercase tracking-wider text-[#064e3b] flex items-center gap-1.5">
                    <Truck className="w-4 h-4" />
                    Móvil y conductor *
                  </h3>
                  {!demo && (
                    <button
                      type="button"
                      onClick={() => setIsQuickDriverModalOpen(true)}
                      className="px-2.5 py-1.5 rounded-lg bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] text-[11px] font-extrabold inline-flex items-center gap-1"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      Registrar nuevo móvil / conductor
                    </button>
                  )}
                </div>

                {selectedTransport ? (
                  <div className="p-3 rounded-xl bg-white border-2 border-[#064e3b] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-black text-[#064e3b]">
                        Móvil {selectedTransport.mobileNumber} · Placa {selectedTransport.plate}
                      </div>
                      <div className="text-xs font-semibold text-slate-700">
                        Conductor: {selectedTransport.driverName}
                        {selectedTransport.driverPhone ? ` · Tel. ${selectedTransport.driverPhone}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTransport(null)
                        setTransportQuery('')
                      }}
                      className="px-2.5 py-1 text-[11px] font-bold border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Cambiar
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        type="text"
                        value={transportQuery}
                        onChange={(e) => setTransportQuery(e.target.value)}
                        placeholder="Buscar por nombre del conductor, Nº de móvil o placa..."
                        className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
                      />
                    </div>
                    {filteredTransportOptions.length === 0 ? (
                      <div className="p-3 rounded-xl bg-white border border-dashed border-slate-300 text-xs text-slate-600 text-center">
                        No se encontró ningún móvil/conductor activo.{' '}
                        {!demo && (
                          <button
                            type="button"
                            onClick={() => setIsQuickDriverModalOpen(true)}
                            className="font-bold text-[#064e3b] underline"
                          >
                            Registrarlo ahora
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                        {filteredTransportOptions.map((opt) => (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setSelectedTransport(opt)}
                            className="p-2.5 text-left rounded-xl border border-slate-200 bg-white hover:border-[#064e3b] hover:bg-emerald-50 transition"
                          >
                            <div className="text-xs font-extrabold text-[#064e3b]">
                              Móvil {opt.mobileNumber} · <span className="font-mono">{opt.plate}</span>
                            </div>
                            <div className="text-[11px] font-medium text-slate-700 truncate">{opt.driverName}</div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {validationErrors.transport && (
                  <p className="text-[11px] font-semibold text-red-700">{validationErrors.transport}</p>
                )}
              </div>

              {/* Precio y Pago */}
              <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
                <h3 className="text-xs font-black uppercase tracking-wider text-[#064e3b]">
                  Precio y condición de pago
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Precio acordado (Bs) *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.50"
                      value={customPriceBob}
                      onChange={(e) => {
                        setCustomPriceBob(e.target.value)
                        setIsPriceCustomized(true)
                      }}
                      placeholder="Ej. 25"
                      className="w-full px-3 py-2 text-sm font-black font-mono border border-slate-300 rounded-xl focus:ring-2 focus:ring-[#064e3b]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">Condición de pago *</label>
                    <select
                      value={paymentTiming}
                      onChange={(e) => setPaymentTiming(e.target.value as 'origin_paid' | 'destination_cod')}
                      className="w-full px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
                    >
                      <option value="origin_paid">Pagado en origen</option>
                      <option value="destination_cod">Por pagar en destino</option>
                    </select>
                  </div>

                  {paymentTiming === 'origin_paid' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">Método de pago *</label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                        className="w-full px-3 py-2 text-xs font-bold border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-[#064e3b]"
                      >
                        <option value="cash">Efectivo</option>
                        <option value="qr">Pago QR</option>
                        <option value="transfer">Transferencia</option>
                      </select>
                    </div>
                  )}
                </div>

                {isZeroPrice && (
                  <div>
                    <label className="block text-[11px] font-bold text-amber-900 mb-1">Motivo de precio Bs 0.00 *</label>
                    <input
                      type="text"
                      value={priceAdjustmentReason}
                      onChange={(e) => setPriceAdjustmentReason(e.target.value)}
                      placeholder="Ej. Cortesía autorizada por directiva"
                      className="w-full px-3 py-2 text-xs border border-amber-300 rounded-xl bg-amber-50/50"
                    />
                  </div>
                )}

                {!demo && cashShiftState === 'closed' && (paymentTiming === 'origin_paid' || userProfile?.role === 'secretaria') && (
                  <p role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-[11px] font-semibold text-red-800">
                    Tu turno de caja está cerrado en {originBranch?.name}. Abre Caja del Turno antes de confirmar esta encomienda.
                  </p>
                )}
                {(validationErrors.price || validationErrors.cash) && (
                  <p className="text-[11px] font-semibold text-red-700">{validationErrors.price || validationErrors.cash}</p>
                )}
              </div>

              {/* Declaración jurada */}
              <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={prohibitedNoticeAccepted}
                  onChange={(e) => setProhibitedNoticeAccepted(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-[#064e3b] focus:ring-[#064e3b]"
                />
                <span>
                  <strong className="text-slate-900">Declaración de contenido:</strong> {DEFAULT_SWORN_DECLARATION_TEXT}
                </span>
              </label>
              {validationErrors.notice && <p className="text-[11px] font-semibold text-red-700">{validationErrors.notice}</p>}

              {/* Resumen antes de confirmar */}
              <div className="p-4 rounded-xl bg-[#064e3b]/5 border border-[#064e3b]/20 text-xs space-y-2">
                <div className="font-black uppercase tracking-wider text-[#064e3b] text-[11px]">
                  Resumen antes de emitir la guía
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-slate-700">
                  <div>Ruta: <strong>{originBranch?.city} → {destBranch?.city}</strong> ({getDeliveryTypeLabel(deliveryType)})</div>
                  <div>Destinatario: <strong>{recipient.name || '—'}</strong> (CI {recipient.docNumber || '—'})</div>
                  <div>Carga: <strong>{totalPackages} bulto(s)</strong> · {totalWeight.toFixed(1)} kg</div>
                  <div>
                    Móvil / Conductor:{' '}
                    <strong>
                      {selectedTransport
                        ? `Móvil ${selectedTransport.mobileNumber} (${selectedTransport.plate}) · ${selectedTransport.driverName}`
                        : 'Pendiente'}
                    </strong>
                  </div>
                  <div>
                    Pago:{' '}
                    <strong>
                      {paymentTiming === 'origin_paid'
                        ? `Pagado en origen (${paymentMethod === 'cash' ? 'Efectivo' : paymentMethod === 'qr' ? 'QR' : 'Transferencia'})`
                        : 'Por pagar en destino'}
                    </strong>
                  </div>
                  <div>
                    Precio:{' '}
                    <strong className="text-[#064e3b] font-mono">
                      {effectiveFinalAmountCents >= 0 ? formatCurrencyBob(effectiveFinalAmountCents, true) : 'Pendiente'}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* PASO 3: RESULTADO                                                 */}
          {/* ================================================================= */}
          {step === 3 && createdShipment && (
            <div className="text-center space-y-4 py-2">
              <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 text-[#064e3b] flex items-center justify-center">
                <CheckCircle2 className="w-9 h-9" />
              </div>

              <div>
                <h3 className="text-lg font-black text-slate-900">Guía emitida correctamente</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Disponible inmediatamente en la agencia de destino como <strong>pendiente de recepción</strong>.
                </p>
              </div>

              <div className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-100 border border-slate-300 rounded-xl">
                <span className="text-xl font-black font-mono text-[#064e3b] tracking-wider">
                  {createdShipment.trackingCode}
                </span>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  aria-label="Copiar código de seguimiento"
                  className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-600"
                >
                  {copiedCode ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <div className="max-w-lg mx-auto p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs grid grid-cols-1 sm:grid-cols-2 gap-2 text-left">
                <div>Ruta: <strong>{createdShipment.originCity} → {createdShipment.destinationCity}</strong></div>
                <div>Monto: <strong className="font-mono">{formatCurrencyBob(createdShipment.finalAmountCents, true)}</strong></div>
                <div>Móvil: <strong>{createdShipment.assignedVehicle ? `Móvil ${createdShipment.assignedVehicle.mobileNumber} (${createdShipment.assignedVehicle.vehiclePlate})` : '—'}</strong></div>
                <div>Conductor: <strong>{createdShipment.assignedVehicle?.driverName || '—'}</strong></div>
              </div>

              {printFeedback && <p role="status" className="text-xs font-semibold text-emerald-900">{printFeedback}</p>}

              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isPrintingGuide}
                  onClick={async () => {
                    setIsPrintingGuide(true)
                    setPrintFeedback('Preparando impresión…')
                    try {
                      const doc = printEngine.buildFromShipment(createdShipment, userProfile?.fullName || 'Operador')
                      setPrintFeedback((await printEngine.printDocument(doc)).message)
                    } catch (error) {
                      setPrintFeedback(error instanceof Error ? error.message : 'No se pudo preparar la impresión.')
                    } finally {
                      setIsPrintingGuide(false)
                    }
                  }}
                  className="px-5 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] font-extrabold text-xs rounded-xl shadow flex items-center gap-2"
                >
                  <Printer className="w-4 h-4" />
                  Imprimir Ticket Térmico
                </button>

                <button
                  type="button"
                  onClick={() => printShipmentGuidePdf(createdShipment)}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl flex items-center gap-2"
                >
                  <FileText className="w-4 h-4" />
                  Guía PDF
                </button>

                <button
                  type="button"
                  onClick={handleResetForNew}
                  className="px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-[#064e3b] font-bold text-xs rounded-xl border border-emerald-200"
                >
                  Registrar otra
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 border border-slate-300 hover:bg-slate-50 text-slate-600 font-semibold text-xs rounded-xl"
                >
                  Cerrar
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Barra inferior */}
        {step <= 2 && (
          <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex items-center justify-between shrink-0">
            {step === 2 ? (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null)
                  setStep(1)
                }}
                className="px-4 py-2 border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-white flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Volver al Paso 1
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 border border-slate-200 text-slate-500 text-xs font-semibold rounded-lg hover:bg-white"
              >
                Cancelar
              </button>
            )}

            {step === 1 ? (
              <button
                type="button"
                onClick={handleNextStep}
                className="px-5 py-2.5 bg-[#064e3b] hover:bg-emerald-800 text-[#facc15] text-xs font-extrabold rounded-xl shadow flex items-center gap-1.5"
              >
                Continuar a Carga, Móvil y Pago
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                data-tutorial-target="shipment-btn-submit"
                disabled={isSubmitting || !canSubmitStep2}
                onClick={handleSubmitShipment}
                className="px-6 py-2.5 bg-[#064e3b] hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-500 text-[#facc15] text-xs font-extrabold rounded-xl shadow flex items-center gap-2"
              >
                {isSubmitting ? (
                  <>
                    <div className="w-4 h-4 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin" />
                    Emitiendo Guía...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    Confirmar y Emitir Guía
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Modal inline de creación rápida de conductor y móvil */}
      {!demo && userProfile && (
        <QuickCreateDriverModal
          isOpen={isQuickDriverModalOpen}
          currentUser={userProfile}
          defaultBranchId={originBranchId}
          onClose={() => setIsQuickDriverModalOpen(false)}
          onSaved={(saved) => {
            if (saved.vehicleId) {
              setSelectedTransport({
                key: `${saved.driverId}::${saved.vehicleId}`,
                driverId: saved.driverId,
                driverName: saved.fullName,
                driverPhone: saved.phone,
                hasAuthAccount: false,
                vehicleId: saved.vehicleId,
                mobileNumber: saved.mobileNumber,
                plate: saved.plate,
                branchId: saved.branchId,
                isActive: true,
              })
            }
          }}
        />
      )}
    </div>
  )
}
