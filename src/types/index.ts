/**
 * Tipos canónicos del dominio de EXPRESO PUNATA
 * Adaptados para Cloud Firestore multisucursal (Punata y Cochabamba),
 * reglas de seguridad RBAC y subcolecciones de auditoría inmutable.
 */

export type UserRole =
  | 'secretaria'
  | 'soporte_pachax'
   | 'afiliado_admin'
  | 'afiliado'
  | 'encargado_agencia'
  | 'tesoreria'
  | 'directiva_admin'
  | 'conductor'

export interface UserProfile {
  uid: string
  fullName: string
  ci?: string | null
  email?: string
  phone: string
  role: UserRole
  commissionAdministrationApproved?: boolean
  primaryBranchId: string
  allowedBranchIds: string[]
  assignedVehiclePlate?: string
  assignedMobileNumber?: string
  isActive: boolean
  createdAt?: string
  createdAtIso?: string
  updatedAtIso?: string
  lastLoginAt?: string
  syncStatus?: 'syncing' | 'synced' | 'failed'
  createdReason?: string
  unionMemberId?: string
}

export interface UserAuditLog {
  id?: string
  entityType: string
  entityId: string
  action: string
  performedBy?: string
  performedByUid?: string
  performedByEmail?: string
  details?: Record<string, unknown>
  timestamp?: unknown
  timestampIso?: string
}

export interface Branch {
  id: string // 'punata' | 'cochabamba'
  code: string // 'PUN' | 'CBB'
  name: string
  city: string
  department: string
  address: string
  phone: string
  isActive: boolean
}

export interface StorageShelf {
  id: string // 'ESTANTE-A', 'ESTANTE-B'
  branchId: string
  name: string
  code: string
  description?: string
  floorCount?: number
  rowCountPerFloor?: number
  spaceCountPerFloor?: number
  capacityPerSpace?: number
  physicalWarehouseId?: string
  physicalWarehouseName?: string
  moduleCount: number // 5 módulos por defecto
}

export interface StorageModule {
  id: string // 'MOD-1' a 'MOD-5'
  shelfId: string
  branchId: string
  moduleNumber: number
  description?: string
  currentPackageCount: number
}

export type ParcelShipmentStatus =
  | 'received'
  | 'pending_dispatch'
  | 'dispatched'
  | 'in_transit'
  | 'received_at_dest'
  | 'partially_received'
  | 'incident_investigation'
  | 'stored'
  | 'ready_for_pickup'
  | 'in_delivery'
  | 'delivered'
  | 'damaged'
  | 'uncollected'
  | 'returned'
  | 'lost'
  | 'cancelled'
  | 'final_disposition_authorized'

export type PaymentTiming = 'origin_paid' | 'origin_pending' | 'destination_cod'
export type PaymentStatus = 'pending' | 'paid' | 'refunded' | 'uncollectible'
export type PaymentMethod = 'cash' | 'qr' | 'transfer'

export type PassengerTicketPaymentStatus = 'pending_verification' | 'paid_verified' | 'cancelled'
export type PassengerTicketUseStatus = 'pending_boarding' | 'partially_used' | 'used'
export type PassengerTicketSettlementStatus = 'pending_delivery' | 'delivered'

export interface PassengerTicketOperation {
  id: string
  operationNumber: string
  ticketCode: string
  branchId: string
  originBranchId: string
  destinationBranchId: string
  travelDate: string
  driverUid: string
  driverId?: string
  driverHasAuthAccount?: boolean
  driverRecordType?: 'administrative' | 'auth_user'
  driverName: string
  vehicleId?: string | null
  vehiclePlate?: string | null
  vehicleMobileNumber?: string | null
  passengerName?: string | null
  quantity: number
  unitAmountCents: number
  totalAmountCents: number
  paymentMethod: 'qr'
  paymentStatus: PassengerTicketPaymentStatus
  paymentVerificationStatus: 'pending' | 'verified' | 'not_applicable'
  paymentReference?: string | null
  paymentConfirmedAmountCents?: number | null
  paymentVerifiedAtIso?: string | null
  paymentVerifiedByUid?: string | null
  paymentVerifiedByName?: string | null
  paymentShiftId?: string | null
  paymentMovementId?: string | null
  settlementStatus: PassengerTicketSettlementStatus
  pendingSettlementCents: number
  expectedDeliveryDate?: string | null
  deliveredAtIso?: string | null
  deliveredByUid?: string | null
  deliveredByName?: string | null
  deliveryMovementId?: string | null
  useStatus: PassengerTicketUseStatus
  usedCount: number
  createdAtIso: string
  createdByUid: string
  createdByName: string
  cancelledAtIso?: string | null
  cancelledByUid?: string | null
  cancellationReason?: string | null
  updatedAtIso: string
}

export interface ParcelCustomer {
  customerId?: string
  name: string
  phone: string
  docType: 'CI' | 'NIT' | 'PASAPORTE' | 'OTRO' | 'NINGUNO'
  docNumber?: string
}

export interface ParcelItem {
  description: string
  category: 'general' | 'bundle' | 'jewelry' | 'envelope' | 'box' | 'food' | 'documents' | 'electronics' | 'clothing' | 'fragile' | 'perishable' | 'parts' | 'other'
  quantity: number
  packaging: 'caja' | 'sobre' | 'bolsa' | 'paquete' | 'fardo' | 'bidon' | 'otro'
  weightKg?: number
  declaredValue?: number
  isFragile: boolean
  isPerishable?: boolean
  handlingNotes?: string
}

export interface ParcelPhysicalLocation {
  branchId: string
  warehouseId?: string
  warehouseName?: string
  shelfId: string
  shelfName?: string
  moduleId: string
  moduleNumber?: number
  rowNumber?: number
  floorNumber?: number
  spaceNumber?: number
  position?: string
  storedAt: string
  storedByUid: string
  storedByName: string
}

export interface StoragePhotoEvidence {
  storagePath: string
  contentType: string
  sizeBytes: number
  originalFileName?: string
  capturedAtIso: string
  capturedByUid: string
  capturedByName: string
}

export interface DriverCustodyRecord {
  driverUid: string
  driverName: string
  mobileNumber: string
  collectedAmountCents: number
  collectedAmountBob: number
  collectedAt: string
  receiptNumber: string
  reconciled: boolean
  reconciledAt?: string
  reconciledByUid?: string
  reconciledShiftId?: string
}

export interface DeliverySignatureMetadata {
  storagePath: string
  downloadUrl?: string
  mimeType: string
  sizeBytes: number
  sha256?: string
  uploadedAtIso?: string
  verified?: boolean
}

export interface ParcelDeliveryRecord {
  deliveredAt: string
  deliveredAtIso?: string
  deliveredByUid: string
  deliveredByName: string
  deliveredByRole?: string
  deliveryChannel?: 'agency_counter' | 'route_delivery' | 'home_paper'
  paperReceiptConfirmed?: boolean
  receivedByName: string
  receivedByDocType?: string
  receivedByDocNumber?: string
  receivedByDoc?: string
  recipientRelationship: 'titular' | 'familiar' | 'apoderado' | 'empleado' | 'otro'
  authorizationNote?: string
  authorizedChangeReason?: string
  signature?: DeliverySignatureMetadata
  signatureDataUrl?: string
  signatureUrl?: string
  photoEvidenceUrl?: string
  deliveryNotes?: string
  branchId?: string
  collectedByDriverUid?: string
  collectedAmountCents?: number
}

export interface ParcelReceptionRecord {
  receivedAt?: string
  receivedAtIso?: string
  receivedByUid: string
  receivedByName: string
  receivedByRole?: string
  branchId: string
  expectedPackages: number
  receivedPackages: number
  condition: 'good' | 'damaged' | 'missing'
  hasDiscrepancy?: boolean
  notes?: string
}

export interface Shipment {
  tariffCommercialVersion?: string | number
  receivedAtIso?: string | { toDate: () => Date } | null
  arrivedAt?: string | { toDate: () => Date } | null
  arrivedAtIso?: string | null
  arrivedAtBranchId?: string | null
  arrivedPackages?: number | null
  receptionCondition?: 'good' | 'damaged' | 'missing' | null
  receptionRecord?: ParcelReceptionRecord | null
  noPhoneContactConfirmed?: boolean
  id: string
  trackingCode: string // Inmutable (ej. 'PUN-2026-00042')
  createdAt: string
  createdAtIso?: string
  registeredByUid: string
  registeredByName: string
  originBranchId: string
  originCity: string
  destinationBranchId: string
  destinationCity: string
  deliveryType: 'agency' | 'home' | 'direct_driver'
  deliveryAddress?: string
  handlingNotes?: string | null

  sender: ParcelCustomer
  recipient: ParcelCustomer

  items: ParcelItem[]
  packageCount: number
  totalWeightKg: number
  declaredValueTotal: number
  prohibitedGoodsNoticeAccepted: boolean

  // Ubicación física actual en almacén de destino (resumen rápido)
  storageLocation?: ParcelPhysicalLocation
  storagePhoto?: StoragePhotoEvidence

  // Finanzas del envío: centavos enteros como valor canónico y única fuente de verdad
  shippingFeeCents: number
  weightSurchargeCents: number
  homeDeliveryFeeCents: number
  discountCents: number
  suggestedAmountCents?: number
  agreedAmountCents?: number
  finalAmountCents: number
  isPriceAdjusted?: boolean
  priceAdjustmentReason?: string | null
  priceAdjustedByUid?: string | null
  priceAdjustedByName?: string | null
  priceAdjustedAt?: string | null
  finalAmountBob?: number // Proyección de solo lectura calculada al vuelo
  idempotencyKey?: string

  paymentTiming: PaymentTiming
  paymentStatus: PaymentStatus
  paymentMethod?: PaymentMethod
  paidAt?: string
  paidCashierUid?: string
  paidCashierName?: string
  paidShiftId?: string
  cashShiftId?: string | null
  financialMovementId?: string | null
  singleTransfer?: boolean
  manifestId?: string | null

  // Asignación de conductor/vehículo
  assignedVehicle?: {
    vehicleId?: string
    mobileNumber: string
    vehiclePlate: string
    driverId?: string | null
    driverUid?: string | null
    driverName: string
    driverPhone?: string
    manifestId?: string | null
    assignedAtIso?: string
    assignedByUid?: string
    assignedByName?: string
    assignmentMethod?: string
  }
  transportAssignment?: {
    vehicleId: string
    mobileNumber: string
    vehiclePlate: string
    driverId: string
    driverUid?: string | null
    driverName: string
    driverPhone?: string
    hasAuthAccount?: boolean
    assignedAtIso: string
    assignedByUid: string
    assignedByName: string
  }

  // Custodia de dinero de conductor en entregas en ruta
  driverCustody?: DriverCustodyRecord

  status: ParcelShipmentStatus

  // Resumen de entrega final
  deliveryRecord?: ParcelDeliveryRecord

  // Resumen de baja o disposición final
  finalDisposition?: {
    authorizedByUid: string
    authorizedByName: string
    authorizedAt: string
    reason: string
    resolutionType: 'destroyed' | 'donated' | 'auctioned' | 'indemnified'
  }
  hasIncident?: boolean
  currentIncidentNumber?: string
  currentIncidentType?: string
  incidentHistory?: ShipmentIncidentHistoryEntry[]
  auditHistory?: Array<{
    changedAt: string
    operatorUid: string
    operatorName: string
    operatorRole: string
    reason: string
    branchId?: string
    previousStatus?: string
    newStatus?: string
    previousValues: Record<string, unknown>
    newValues: Record<string, unknown>
  }>
}

export interface ShipmentNotification {
  id: string
  trackingCode: string
  originBranchId: string
  destinationBranchId: string
  status: string
  createdAtIso: string
  eventType: 'shipment_registered'
  readByUids: string[]
  isReadByCurrentUser: boolean
}

export interface CashShiftBreakdown {
  initialCashCents: number
  cashIncomeCents: number
  qrIncomeCents: number
  transferIncomeCents: number
  totalIncomeCents: number
  shipmentsIncomeCents: number
  codIncomeCents: number
  driverRemittanceCents?: number
  loanRepaymentsCents?: number
  fineIncomeCents?: number
  passengerTicketIncomeCents?: number
  contributionsIncomeCents: number
  monthlyFeesIncomeCents: number
  otherIncomeCents: number
  expensesCents: number
  refundsCents: number
  pendingIncomeCents: number
  netCashCents: number
}

export interface CashShift {
  id: string
  shiftNumber?: string
  branchId: string
  operatorUid: string
  operatorName: string
  openedAt: string
  closedAt?: string | null
  status: 'open' | 'handed_over' | 'closed'
  cashboxSessionId?: string
  handoverId?: string | null
  receivedFromShiftId?: string | null
  receivedFromOperatorUid?: string | null
  receivedFromOperatorName?: string | null

  initialCashCents: number
  initialCashBob?: number
  initialCashBreakdown?: Record<string, number> | null

  expectedCashCents: number
  expectedCashBob?: number

  actualCashCents?: number | null
  actualCashBob?: number | null
  actualCashBreakdown?: Record<string, number> | null

  differenceCents?: number | null
  differenceBob?: number | null
  differenceStatus?: 'conforme' | 'sobrante' | 'faltante' | null

  closedByUid?: string | null
  closedByName?: string | null
  notes?: string
  closingNotes?: string | null

  breakdown: CashShiftBreakdown
  movementsCount?: number
  closingSummary?: CashboxSessionClosingSummary | null
}

export interface CashShiftHandover {
  id: string
  handoverNumber: string
  cashboxSessionId: string
  branchId: string
  outgoingShiftId: string
  incomingShiftId: string
  outgoingOperatorUid: string
  outgoingOperatorName: string
  incomingOperatorUid: string
  incomingOperatorName: string
  initiatedByUid: string
  initiatedByName: string
  receivedCashCents: number | null
  carriedCashCents?: number
  expectedCashCents: number
  differenceCents: number | null
  notes: string
  timestampIso: string
  incomingConfirmedAtIso: string
  status: 'completed'
}

export interface CashboxSessionTurnSummary {
  shiftId: string
  shiftNumber: string
  operatorUid: string
  operatorName: string
  startedAtIso: string
  endedAtIso: string | null
  receivedCashCents: number
  incomeCents: number
  expenseCents: number
  expectedCashCents: number
  countedCashCents: number | null
  deliveredCashCents: number | null
  differenceCents: number | null
  notes: string
  receivedByUid: string | null
  receivedByName: string | null
}

export interface CashboxSessionClosingSummary {
  sessionId: string
  branchId: string
  openedByUid: string
  openedByName: string
  closedByUid: string
  closedByName: string
  openedAtIso: string
  closedAtIso: string
  turnCount: number
  handoverCount: number
  openingCashCents: number
  totalIncomeCents: number
  totalExpenseCents: number
  handoverDifferencesCents: number
  finalCloseDifferenceCents: number
  totalDifferencesCents: number
  finalExpectedCashCents: number
  finalCountedCashCents: number
  finalCashCents: number
  turns: CashboxSessionTurnSummary[]
}

export type FinancialMovementType =
  | 'loan_disbursement' | 'general_expense' | 'loan_repayment' | 'fine_income' | 'origin_paid' | 'driver_route_cod_collected'
  | 'shipment_income'
  | 'passenger_ticket_income'
  | 'passenger_ticket_payout'
  | 'cod_income'
  | 'driver_remittance'
  | 'contribution_income'
  | 'monthly_fee_income'
  | 'worker_payroll'
  | 'expense'
  | 'initial_cash'
  | 'refund'
  | 'adjustment'

export interface FinancialMovement {
  receiptNumber?: string
  category?: string
  id: string
  shiftId: string
  branchId: string
  operatorUid: string
  operatorName: string
  type: FinancialMovementType
  amountCents: number
  paymentMethod: PaymentMethod | 'none'
  concept: string
  description?: string
  referenceId?: string
  trackingCode?: string | null
  status: 'completed' | 'cancelled'
  timestamp: string
  notes?: string
  settlementType?: 'partial' | 'full'
}

export type CashMovement = FinancialMovement

export type FixedAssetCategory =
  | 'computacion'
  | 'muebles'
  | 'herramientas'
  | 'comunicacion'
  | 'balanzas_pesaje'
  | 'oficina'
  | 'inmuebles'
  | 'otro'

export type PatrimonialLocationId = 'sede_punata' | 'oficina_punata' | 'oficina_cochabamba'

export type FixedAssetStatus =
  | 'available'
  | 'in_use'
  | 'in_maintenance'
  | 'damaged'
  | 'out_of_service'
  | 'lost'
  | 'disposed'

export interface FixedAsset {
  id: string
  assetCode: string // ej. 'ACT-PUN-0012'
  barcodeQr: string
  name: string
  category: FixedAssetCategory
  description: string
  branchId: string // 'punata' | 'cochabamba'
  patrimonialLocationId?: PatrimonialLocationId
  quantityGroupId?: string
  quantityIndex?: number
  quantityTotal?: number
  qrPayload?: string
  propertyType?: string
  address?: string
  physicalLocation: string
  responsiblePersonUid?: string
  responsiblePersonName: string
  acquisitionDate: string
  acquisitionCostBob?: number
  acquisitionCostCents?: number
  status: FixedAssetStatus
  photoUrl?: string
  notes?: string
  createdAtIso?: string
  updatedAtIso?: string
  disposedReason?: string
  disposedAtIso?: string
  disposedByUid?: string
  disposedByName?: string
}

export interface PhysicalInventoryDocument {
  id: string
  title: string
  documentType: string
  description: string
  patrimonialLocationId: PatrimonialLocationId
  sheetCount: number
  documentDate: string
  responsibleReference?: string
  status: 'active' | 'archived' | 'missing'
  notes?: string
  createdAtIso?: string
  updatedAtIso?: string
}

export interface FixedAssetAuditLog {
  id: string
  assetId: string
  assetCode: string
  action: 'created' | 'update' | 'transfer' | 'maintenance' | 'status_change' | 'disposed'
  previousLocation?: string
  newLocation?: string
  previousResponsible?: string
  newResponsible?: string
  previousStatus?: string
  newStatus?: string
  details: string
  performedByUid: string
  performedByName: string
  timestampIso: string
}

export type WorkerRole =
  | 'secretaria'
  | 'estibador'
  | 'chofer_relevo'
  | 'limpieza'
  | 'seguridad'
  | 'administrativo'
  | 'encargado'
  | 'otro'

export type WorkerStatus = 'active' | 'inactive' | 'suspended'

export interface Worker {
  id: string
  workerCode: string // ej. 'TRA-001'
  fullName: string
  ci: string
  phone: string
  role: WorkerRole
  roleLabel?: string
  branchId: string // 'punata' | 'cochabamba' | 'ambas'
  salaryType: 'monthly' | 'daily' | 'per_task'
  baseSalaryBob: number
  baseSalaryCents: number
  status: WorkerStatus
  joinedAt: string
  notes?: string
  createdAtIso?: string
  updatedAtIso?: string
}

export interface WorkerPayment {
  id: string
  paymentNumber: string // ej. 'REC-TRA-2026-00001'
  workerId: string
  workerCode: string
  workerName: string
  workerRole: string
  workerCi: string
  amountBob: number
  amountCents: number
  concept: string
  period?: string // ej. '2026-10'
  paymentMethod: 'cash' | 'transfer' | 'check'
  shiftId?: string | null
  branchId: string
  paidAtIso: string
  registeredByUid: string
  registeredByName: string
  notes?: string
  status: 'completed' | 'cancelled'
}

export type ExpenseCategory =
  | 'alquiler'
  | 'servicios_basicos'
  | 'combustible'
  | 'mantenimiento'
  | 'material_escritorio'
  | 'viaticos'
  | 'impuestos_tasas'
  | 'otro'

export interface GeneralExpense {
  id: string
  voucherNumber: string // ej. 'EGR-2026-00001'
  category: ExpenseCategory
  branchId: string // 'punata' | 'cochabamba' | 'general'
  concept: string
  amountBob: number
  amountCents: number
  supplier?: string
  invoiceOrReceiptNumber?: string
  paymentMethod: 'cash' | 'transfer' | 'qr'
  shiftId?: string | null
  paidAtIso?: string
  createdAtIso: string
  createdByUid: string
  createdByName: string
  status: 'completed' | 'cancelled'
  notes?: string
}

export interface UnionMember {
  id: string
  memberNumber: string
  fullName: string
  ci: string
  ciComplement?: string
  phone: string
  alternatePhone?: string
  alternatePhoneRelationship?: 'madre' | 'padre' | 'hijo_a' | 'hermano_a' | 'esposo_a' | 'otros' | '' | null
  alternatePhoneRelationshipOther?: string | null
  driverLicenseCategory?: 'A' | 'B' | 'C' | '' | null
  address?: string
  locality?: string
  birthDate?: string
  joinedAt: string
  retiredAt?: string
  status: 'active' | 'inactive' | 'suspended' | 'honorary' | 'retired'
  category: 'propietario_transporte' | 'hijo_propietario' | 'conductor' | 'socio_general'
  vehiclePlate?: string
  assignedMobileNumber?: string
  primaryDriverUid?: string | null
  primaryDriverName?: string | null
  primaryDriverLinkedAtIso?: string
  monthlyFeeBob: number
  monthlyFeeCents?: number
  notes?: string
  createdAtIso?: string
  updatedAtIso?: string
  branchId?: string
}

export type AnnualBoardStatus = 'planned' | 'active' | 'completed' | 'cancelled'
export interface AnnualBoardMember {
  memberId: string
  memberNumber: string
  fullName: string
  position: string
}
export interface AnnualBoard {
  id: string
  year: number
  startDate: string
  endDate: string
  electedAt: string
  members: AnnualBoardMember[]
  observations: string
  status: AnnualBoardStatus
  createdAtIso: string
  updatedAtIso: string
  createdByName?: string
  updatedByName?: string
}

export type UnionSportsAttendance = 'pending' | 'present' | 'late' | 'absent' | 'exempt'
export type UnionSportsEventStatus = 'scheduled' | 'completed'
export interface UnionSportsJustification {
  id: string
  reason: string
  requestDate: string
  requestedAtIso: string
  requestedByUid: string
  requestedByName: string
  status: 'pending' | 'approved' | 'rejected'
  decisionByUid?: string
  decisionByName?: string
  decisionAtIso?: string
  decisionNotes?: string
}
export interface UnionSportsParticipant {
  id: string
  memberId: string
  memberNumber: string
  memberName: string
  attendance: UnionSportsAttendance
  attendanceHistory: Array<{ attendance: UnionSportsAttendance; changedAtIso: string; changedByName: string; reason?: string }>
  fineId?: string | null
  sportsFine?: { id: string; fineNumber: string; amountCents: number; paidCents: number; balanceCents: number; status: string; financialReviewRequired?: boolean } | null
  justifications: UnionSportsJustification[]
}
export interface UnionSportsEvent {
  finePolicy?: { lateFineCents: number; absentFineCents: number; version: number }
  id: string
  date: string
  scheduledTime: string
  activityName: string
  place?: string
  notes?: string
  status: UnionSportsEventStatus
  participantCount: number
  createdAtIso: string
  createdByName: string
  participants: UnionSportsParticipant[]
}

export interface UnionMonthlyDue {
  id: string
  dueNumber?: string
  memberId: string
  memberNumber: string
  memberName: string
  period: string
  periodLabel: string
  amountBob: number
  amountCents?: number
  dueDate: string
  status: 'paid' | 'partial' | 'pending' | 'overdue'
  paidAmountBob: number
  paidAmountCents?: number
  balanceBob: number
  balanceCents?: number
  paidAtIso?: string | null
  paidShiftId?: string | null
  paymentsCount?: number
  payments?: UnionDuePayment[]
  notes?: string
  createdAtIso?: string
}

export interface UnionDuePayment {
  id: string
  paymentId: string
  dueId: string
  memberId: string
  memberNumber: string
  memberName: string
  period: string
  periodLabel: string
  receiptNumber: string
  amountCents: number
  amountBob: number
  paymentMethod: 'cash' | 'qr' | 'transfer'
  branchId: string
  collectedByUid: string
  collectedByName: string
  paidAtIso: string
  remainingBalanceCents: number
  remainingBalanceBob: number
  status: 'paid' | 'partial'
}

// =========================================================================
// TIPOS DE LOGÍSTICA INTERAGENCIAS: Vehículos, Conductores, Manifiestos y Almacén
// =========================================================================

export interface Vehicle {
  operatingScope?: 'both' | 'punata' | 'cochabamba'
  id: string
  mobileNumber: string // ej. '04', '12' (número interno de móvil)
  plate: string // ej. '3456-ABC' (placa oficial)
  branchId: string // 'punata' | 'cochabamba'
  brand?: string
  model?: string
  capacityKg?: number
  assignedDriverId?: string | null
  assignedDriverUid?: string | null
  assignedDriverName?: string | null
  assignedDriverPhone?: string | null
  status: 'active' | 'in_maintenance' | 'inactive'
  notes?: string
  createdAt?: string
  createdAtIso?: string
  updatedAtIso?: string
}

export interface ManifestShipmentSummary {
  shipmentId: string
  trackingCode: string
  senderName: string
  recipientName: string
  packageCount: number
  totalWeightKg: number
  paymentStatus: PaymentStatus
  paymentTiming: PaymentTiming
  suggestedAmountCents?: number
  agreedAmountCents?: number
  finalAmountCents: number
  isPriceAdjusted?: boolean
  priceAdjustmentReason?: string | null
  priceAdjustedByUid?: string | null
  priceAdjustedByName?: string | null
  priceAdjustedAt?: string | null
  deliveryType: 'agency' | 'home' | 'direct_driver'
}

export interface ManifestDiscrepancy {
  shipmentId: string
  trackingCode: string
  issueType: 'missing' | 'damaged' | 'excess' | 'other'
  expectedPackages: number
  receivedPackages: number
  notes: string
  reportedAt: string
  reportedByUid: string
}

export interface DispatchManifest {
  singleTransfer?: boolean
  id: string
  manifestNumber: string // ej. 'MAN-PUN-2026-0001'
  originBranchId: string
  destinationBranchId: string
  vehicleId: string
  vehiclePlate: string
  mobileNumber: string
  driverUid: string
  driverName: string
  driverPhone?: string
  shipmentIds: string[]
  shipmentSummaries: ManifestShipmentSummary[]
  totalShipments: number
  totalPackages: number
  totalWeightKg: number
  totalCodAmountCents: number
  status: 'dispatched' | 'in_transit' | 'received' | 'cancelled'
  departureNotes?: string
  dispatchedAt: string
  dispatchedAtIso?: string
  dispatchedByUid: string
  dispatchedByName: string
  driverCustodyStatus: 'pending' | 'accepted'
  driverCustodyAt?: string | null
  driverCustodyNotes?: string | null
  receivedAt?: string | null
  receivedAtIso?: string | null
  receivedByUid?: string | null
  receivedByName?: string | null
  receptionNotes?: string | null
  discrepancies?: ManifestDiscrepancy[]
}

export interface StorageLocationAssignment {
  shipmentId: string
  trackingCode: string
  branchId: string
  shelfId: string
  shelfName: string
  moduleId: string
  moduleNumber: number
  position?: string
  assignedAt: string
  assignedByUid: string
  assignedByName: string
}

export interface DriverDirectoryEntry {
  id?: string
  driverId?: string
  uid: string
  authUid?: string | null
  hasAuthAccount?: boolean
  recordType?: 'administrative' | 'auth_user'
  fullName: string
  phone: string
  mobileNumber?: string | null
  plate?: string | null
  vehicleId?: string | null
  assignedVehiclePlate?: string | null
  assignedMobileNumber?: string | null
  branchId?: 'punata' | 'cochabamba' | 'both' | string
  unionMemberId?: string | null
  isActive: boolean
  status?: 'active' | 'inactive'
  notes?: string
  createdAtIso?: string
  updatedAtIso?: string
}

export interface DriverCustodyAccount {
  driverUid: string
  driverName: string
  cashUnderCustodyCents: number
  pendingRemittanceCents: number
  totalCollectedCents: number
  totalRemittedCents: number
  lastActivityAtIso?: string
  updatedAtIso?: string
}

export interface DriverCustodyRecord {
  id: string
  driverUid: string
  driverName: string
  type: 'route_collection' | 'remittance_to_cashier' | 'adjustment'
  shipmentId?: string
  trackingCode?: string
  amountCents: number
  amountBob: number
  paymentMethod: 'cash'
  status: 'pending_remittance' | 'partially_remitted' | 'reconciled'
  remittedAmountCents: number
  settlementIds: string[]
  createdAtIso: string
}

export interface DriverSettlement {
  id: string
  settlementNumber: string
  driverUid: string
  driverName: string
  receivedByUid: string
  receivedByName: string
  branchId: string
  cashShiftId: string
  amountCents: number
  amountBob?: number
  paymentMethod: string
  previousDriverBalanceCents?: number
  remainingDriverBalanceCents?: number
  notes?: string
  reconciledShipmentIds?: string[]
  shipmentIds: string[]
  createdAtIso: string
}

// =========================================================================
// FASE 5A: COMISIONES DE CONDUCTORES (SEPARADAS DE CUSTODIA COD)
// =========================================================================

export type DriverCommissionRuleType = 'percentage' | 'fixed_per_shipment'

export interface DriverCommissionRule {
  type: DriverCommissionRuleType
  value: number // ej. 10 (%) o 200 (centavos por guía)
}

export interface DriverCommissionAccount {
  driverUid: string
  driverName: string
  accruedCents: number // total acumulado por encomiendas transportadas
  paidCents: number // total pagado al chofer
  pendingCents: number // saldo pendiente por cobrar (accrued - paid)
  lastAccruedAtIso?: string
  lastSettledAtIso?: string
  updatedAtIso?: string
}

export interface DriverCommissionRecord {
  id: string
  driverUid: string
  driverName: string
  manifestId?: string
  shipmentId: string
  trackingCode: string
  baseShippingAmountCents: number | null
  ruleApplied: DriverCommissionRule
  commissionAmountCents: number
  commissionAmountBob: number
  status: 'accrued' | 'partially_paid' | 'paid'
  paidAmountCents: number
  voucherIds: string[]
  createdAtIso: string
  settledAtIso?: string
}

export interface DriverCommissionVoucher {
  id: string
  voucherNumber: string
  driverUid: string
  driverName: string
  branchId: string
  cashShiftId: string
  settledAmountCents: number
  settledAmountBob: number
  previousPendingCents: number
  remainingPendingCents: number
  commissionRecordIds: string[]
  shipmentIds: string[]
  notes?: string
  paidByUid: string
  paidByName: string
  createdAtIso: string
}

// =========================================================================
// FASE 5B: CONSUMIBLES E INSUMOS DE OPERACIÓN
// =========================================================================

export type ConsumableCategory =
  | 'thermal_rolls'
  | 'security_seals'
  | 'tape'
  | 'packaging_boxes'
  | 'envelopes'
  | 'labels'
  | 'other'

export type ConsumableMovementType =
  | 'entry' // ingreso por compra o remesa
  | 'consumption' // salida por uso en ventanilla
  | 'adjustment' // ajuste por inventario físico
  | 'transfer' // traspaso entre sucursales

export interface ConsumableItem {
  id: string
  code: string // ej. ROL-80MM, PRE-SEG
  barcode?: string
  name: string
  category: ConsumableCategory
  branchId: string
  currentStock: number
  unit: string // 'rollos', 'unidades', 'paquetes', 'cajas'
  minStockAlert: number
  isLowStock?: boolean
  costPerUnitCents?: number
  costPerUnitBob?: number
  status: 'active' | 'archived'
  lastMovementAtIso?: string
  createdAtIso: string
  updatedAtIso: string
}

export interface ConsumableMovement {
  id: string
  consumableId: string
  consumableCode: string
  consumableName: string
  branchId: string
  type: ConsumableMovementType
  quantity: number
  previousStock: number
  newStock: number
  unitCostCents?: number
  unitCostBob?: number
  reason: string
  referenceDocument?: string
  performedByUid: string
  performedByName: string
  timestampIso: string
}

// =========================================================================
// FASE 5C: INCIDENCIAS, DEVOLUCIONES Y PÉRDIDAS DE ENCOMIENDAS
// =========================================================================

export type ShipmentIncidentType =
  | 'uncollected' // Rezagada / no recogida en plazo
  | 'returned' // Devuelta a origen
  | 'lost' // Extraviada / pérdida
  | 'damaged' // Averiada / rotura / daño
  | 'partial_delivery' // Entrega incompleta
  | 'exceptional_delivery' // Entrega autorizada excepcional

export interface ShipmentIncidentHistoryEntry {
  incidentNumber: string
  incidentType: ShipmentIncidentType
  description: string
  reportedBy: string
  dateIso: string
}

export type ShipmentIncidentStatus =
  | 'open'
  | 'investigating'
  | 'resolved'
  | 'compensated'

export interface ShipmentIncident {
  id: string
  incidentNumber: string // ej. INC-2026-0001
  shipmentId: string
  trackingCode: string
  branchId: string
  incidentType: ShipmentIncidentType
  description: string
  responsiblePerson?: string
  evidenceUrl?: string
  status: ShipmentIncidentStatus
  compensationAmountCents: number
  compensationAmountBob: number
  financialConsequence: 'none' | 'cash_indemnity' | 'union_reserve_indemnity'
  indemnityPaidAtIso?: string
  indemnityCashShiftId?: string
  resolutionNotes?: string
  resolvedAtIso?: string
  authorizedByUid?: string
  authorizedByName?: string
  reportedByUid: string
  reportedByName: string
  createdAtIso: string
  updatedAtIso: string
}

export type ShipmentContactMethod = 'phone' | 'whatsapp' | 'sms' | 'other'
export type ShipmentContactResult = 'answered' | 'no_answer' | 'wrong_number' | 'pickup_commitment'
export interface ShipmentContact {
  id: string
  shipmentId: string
  trackingCode: string
  contactedAtIso: string
  method: ShipmentContactMethod
  result: ShipmentContactResult
  notes: string
  performedByUid: string
  performedByName: string
  branchId: string
  createdAtIso: string
}

// =========================================================================
// FASE 7: CONFIGURACIÓN OFICIAL PERSISTENTE
// =========================================================================

export type SystemConfigStatus = 'configured' | 'unconfigured' | 'error' | 'emulated'

export interface SystemConfig {
  id: string
  reportPreferences?: { datePreset?: 'today' | 'this_week' | 'this_month' | 'last_month' }
  documentNotices?: Partial<Record<'passengers' | 'contributions' | 'personnel' | 'inventory', string>>
  company: {
    name: string
    tradeName: string
    legalName: string
    acronym: string
    legalNotice: string
    logoUrl?: string
    taxNotice?: string
  }
  branches: Record<string, {
    name: string
    code: string
    city: string
    department: string
    address?: string
    phone?: string
    managerName?: string
    isActive: boolean
  }>
  tariffs: {
    baseFeeCents: number
    baseFeeBob: number
    freeWeightKg: number
    extraKgRateCents: number
    extraKgRateBob: number
    homeDeliveryFeeCents: number
    homeDeliveryFeeBob: number
  }
  commissions: {
    defaultType: DriverCommissionRuleType
    defaultValue: number
  }
  dues: {
    monthlyDueCents: number
    monthlyDueBob: number
    lateFeePercentage: number
    gracePeriodDays: number
  }
  printing: {
    headerNotice?: string
    footerNotice?: string
    cutPaper: boolean
    openDrawer: boolean
  }
  status?: SystemConfigStatus
  isOfficial?: boolean
  updatedAtIso: string
  updatedByUid?: string
  updatedByName?: string
}

export interface SystemConfigResponse {
  success: boolean
  status: SystemConfigStatus
  isOfficial: boolean
  isDefault: boolean
  config: SystemConfig | null
  message?: string
  error?: string
}
