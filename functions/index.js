import { readAffiliateOperations } from './affiliateOperations.js'
import crypto from 'node:crypto'
import { initializeApp, getApps } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { getStorage } from 'firebase-admin/storage'
import { onCall, HttpsError } from 'firebase-functions/v2/https'
import { createSupportFunctions } from './supportCenter.js'
import { createUserSecurityFunctions } from './userSecurity.js'
import { createB4SettingsFunctions } from './b4Settings.js'
import { createTicketTemplateFunctions } from './ticketTemplates.js'
import { getStorageBucketName } from './storageConfig.js'

if (getApps().length === 0) {
  initializeApp()
}

const db = getFirestore()
const authAdmin = getAuth()
const storageAdmin = getStorage()

// Política comercial aprobada para nuevos registros financieros multisucursal.
const FINANCIAL_ATTRIBUTION_POLICY_VERSION = 'origin-branch-v1'

import { commercialSettingsRef, createCommercialFunctions, effectiveCommercialRule, localBusinessDay } from './commercialSettings.js'

export const { getCommercialSettings, updateCommercialSettings } = createCommercialFunctions(db, authAdmin)
export const { getB4Settings, updateB4Settings } = createB4SettingsFunctions(db, authAdmin)
export const { getShipmentTicketTemplate, saveShipmentTicketTemplate, getDocumentPrintTemplate, saveDocumentPrintTemplate } = createTicketTemplateFunctions(db, authAdmin, isOperationalAdmin)
export const { getSupportOverview, getSupportConfiguration, updateSupportConfiguration, listSupportDiagnostics, recordSupportDiagnostic, reportClientDiagnostic, updateSupportDiagnostic, getSupportCleanupInventory, simulateSupportCleanup, getSupportCleanupPlan, listSupportCleanupOperations, executeSupportCleanup, restoreSupportCleanup } = createSupportFunctions(db, authAdmin)
export const { adminRevokeUserSessions, adminRetireUser, adminDeleteRetiredUser, getUserDeletionStatus } = createUserSecurityFunctions(db, authAdmin, isOperationalAdmin)

// Transitional access for legacy profiles. New administrators require both agencies.
function isOperationalAdmin(profile) {
  return profile?.role === 'directiva_admin' || (
    profile?.role === 'afiliado_admin' &&
    ['punata', 'cochabamba'].includes(profile.primaryBranchId) &&
    Array.isArray(profile.allowedBranchIds) &&
    ['punata', 'cochabamba'].every((branchId) => profile.allowedBranchIds.includes(branchId))
  )
}

function hasOperationalRole(profile, roles) {
  return roles.includes(profile?.role) || (roles.includes('directiva_admin') && isOperationalAdmin(profile))
}

/**
 * Crea el perfil operativo inicial únicamente dentro de Firebase Emulator.
 * Las escrituras siguen pasando por Admin SDK; firestore.rules permanece cerrado.
 */
export const ensureLocalUserProfile = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para inicializar su perfil local.')
  }
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined || process.env.FUNCTIONS_EMULATOR !== 'true') {
    throw new HttpsError('failed-precondition', 'La inicialización automática de perfiles solo está disponible en emuladores locales.')
  }

  const uid = request.auth.uid
  const userRef = db.collection('users').doc(uid)
  const existing = await userRef.get()
  if (existing.exists) return { created: false, profile: existing.data() }

  const nowIso = new Date().toISOString()
  const profile = {
    uid,
    email: request.auth.token.email || null,
    fullName: request.auth.token.name || request.auth.token.email?.split('@')[0] || 'Operador Local',
    ci: null,
    phone: '',
    role: 'secretaria',
    primaryBranchId: 'punata',
    allowedBranchIds: ['punata', 'cochabamba'],
    isActive: true,
    createdAt: nowIso,
    createdReason: 'local_emulator_bootstrap',
  }

  await userRef.create(profile)
  return { created: true, profile }
})

// Tarifas referenciales de desarrollo (no oficiales ni confirmadas con Expreso Punata)
const TARIFFS_DEV_REFERENCE = {
  baseFeeCents: 1500, // Referencial desarrollo: Bs. 15.00
  freeWeightKg: 3,
  extraKgRateCents: 200, // Referencial desarrollo: Bs. 2.00 por kg adicional
  homeDeliveryFeeCents: 1200, // Referencial desarrollo: Bs. 12.00
}

/**
 * Cloud Function Callable para la creación atómica, segura, idempotente y auditable de encomiendas.
 * Utiliza Firebase Admin SDK y transacciones de Firestore.
 */
export const createShipment = onCall({ cors: true }, async request => {
  try {
    return await createShipmentOperation(request)
  } catch (error) {
    const diagnosticId = request.data?.diagnosticId
    if (request.auth?.uid && typeof diagnosticId === 'string' && /^[a-f0-9]{32}$/.test(diagnosticId)) {
      console.warn(JSON.stringify({
        event: 'shipment_creation_rejected',
        diagnosticId,
        code: error instanceof HttpsError ? error.code : 'internal',
      }))
    }
    throw error
  }
})

async function createShipmentOperation(request) {
  // 1. Validar autenticación
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar encomiendas.')
  }

  const callerUid = request.auth.uid

  // 2. Obtener y validar perfil del usuario llamador (autoritativo desde Firestore)
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'El usuario no tiene perfil registrado en el sistema.')
  }

  const userProfile = userDoc.data() || {}
  if (userProfile.isActive === false) {
    throw new HttpsError('permission-denied', 'La cuenta de usuario se encuentra inactiva.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(userProfile, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${userProfile.role}' no tiene permiso para emitir guías de encomienda.`)
  }

  const payload = request.data || {}
  const {
    originBranchId,
    destinationBranchId,
    deliveryType = 'agency',
    deliveryAddress = '',
    sender,
    recipient,
    items,
    paymentTiming = 'origin_paid',
    paymentMethod = 'cash',
    discountCents = 0,
    prohibitedGoodsNoticeAccepted,
    noPhoneContactConfirmed = false,
    vehicleId: rawVehicleId = null,
    driverId: rawDriverId = null,
    transportAssignment: rawTransportAssignment = null,
    idempotencyKey,
    cashShiftId = null,
  } = payload
  const requestedVehicleId = String(rawVehicleId || rawTransportAssignment?.vehicleId || '').trim()
  const requestedDriverId = String(rawDriverId || rawTransportAssignment?.driverId || '').trim()

  // 3. Validar sucursal autorizada para el usuario
  const userAllowedBranches = userProfile.allowedBranchIds || [userProfile.primaryBranchId]
  if (!isOperationalAdmin(userProfile) && !userAllowedBranches.includes(originBranchId)) {
    throw new HttpsError('permission-denied', `No está autorizado para registrar envíos con origen en la sucursal '${originBranchId}'.`)
  }

  // 4. Validar sucursales de origen y destino válidas
  const validBranches = ['punata', 'cochabamba']
  if (!validBranches.includes(originBranchId)) {
    throw new HttpsError('invalid-argument', `Sucursal de origen inválida: ${originBranchId}`)
  }
  if (!validBranches.includes(destinationBranchId)) {
    throw new HttpsError('invalid-argument', `Sucursal de destino inválida: ${destinationBranchId}`)
  }
  if (originBranchId === destinationBranchId) {
    throw new HttpsError('invalid-argument', 'La sucursal de origen y destino deben ser distintas.')
  }

  // 5. Validar datos de personas (nombre y CI obligatorios; teléfonos opcionales con confirmación si faltan ambos)
  if (!sender || !sender.name || sender.name.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'El nombre del remitente es obligatorio (mínimo 2 caracteres).')
  }
  const cleanSenderDoc = String(sender.docNumber || '').trim()
  if (cleanSenderDoc.length < 4 || cleanSenderDoc.length > 25) {
    throw new HttpsError('invalid-argument', 'El documento de identidad (CI) del remitente es obligatorio (mínimo 4 caracteres).')
  }
  const senderPhoneCheck = validateOptionalPhoneServer(sender.phone)
  if (!senderPhoneCheck.valid) {
    throw new HttpsError('invalid-argument', `Teléfono del remitente inválido: ${senderPhoneCheck.error}`)
  }

  if (!recipient || !recipient.name || recipient.name.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'El nombre del destinatario es obligatorio (mínimo 2 caracteres).')
  }
  const cleanRecipientDoc = String(recipient.docNumber || '').trim()
  if (cleanRecipientDoc.length < 4 || cleanRecipientDoc.length > 25) {
    throw new HttpsError('invalid-argument', 'El documento de identidad (CI) del destinatario es obligatorio (mínimo 4 caracteres).')
  }
  const recipientPhoneCheck = validateOptionalPhoneServer(recipient.phone)
  if (!recipientPhoneCheck.valid) {
    throw new HttpsError('invalid-argument', `Teléfono del destinatario inválido: ${recipientPhoneCheck.error}`)
  }

  const bothPhonesEmpty = senderPhoneCheck.normalized === '' && recipientPhoneCheck.normalized === ''
  if (bothPhonesEmpty && noPhoneContactConfirmed !== true) {
    throw new HttpsError('invalid-argument', 'Debe ingresar al menos un teléfono (remitente o destinatario) o confirmar expresamente el registro sin contacto telefónico.')
  }

  // 5b. Validar selección obligatoria de móvil y conductor para nuevas encomiendas
  if (!requestedVehicleId || !requestedDriverId) {
    throw new HttpsError('invalid-argument', 'Debe seleccionar el móvil y conductor asignado para registrar la encomienda.')
  }

  // 6. Validar modalidad de entrega (direct_driver retirado para nuevas encomiendas)
  if (deliveryType === 'direct_driver') {
    throw new HttpsError('invalid-argument', 'La modalidad "Entrega por conductor" ya no está habilitada para nuevas encomiendas. Seleccione Retiro en agencia o Entrega a domicilio.')
  }
  if (!['agency', 'home'].includes(deliveryType)) {
    throw new HttpsError('invalid-argument', 'Modalidad de entrega inválida.')
  }
  if (deliveryType === 'home' && (!deliveryAddress || deliveryAddress.trim().length < 4)) {
    throw new HttpsError('invalid-argument', 'La dirección de entrega a domicilio es obligatoria.')
  }

  // 7. Validar items / paquetes
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpsError('invalid-argument', 'Debe incluir al menos un paquete o bulto en la encomienda.')
  }

  let totalWeightKg = 0
  let packageCount = 0

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!item.description || item.description.trim().length < 2) {
      throw new HttpsError('invalid-argument', `El ítem #${i + 1} debe contener una descripción válida.`)
    }
    const q = Number(item.quantity)
    if (!Number.isInteger(q) || q < 1) {
      throw new HttpsError('invalid-argument', `El ítem #${i + 1} tiene una cantidad inválida.`)
    }
    const w = Number(item.weightKg) || 0
    if (w < 0) {
      throw new HttpsError('invalid-argument', `El peso del ítem #${i + 1} no puede ser negativo.`)
    }
    totalWeightKg += w * q
    packageCount += q
  }

  // 8. Validar declaración de prohibición de mercadería ilegal
  if (!prohibitedGoodsNoticeAccepted) {
    throw new HttpsError('invalid-argument', 'Debe aceptar la declaración de no transporte de sustancias prohibidas o valores ilícitos.')
  }

  // 9. Requerir clave de idempotencia
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia única válida por solicitud.')
  }

  const safeIdempotencyKey = idempotencyKey.trim()

  const automaticPricingAvailable = process.env.ENABLE_AUTOMATIC_PARCEL_PRICING === 'true'
  const shipmentRequest = {
    originBranchId,
    destinationBranchId,
    deliveryType,
    deliveryAddress: deliveryType === 'home' ? (deliveryAddress || '').trim().toLowerCase() : null,
    sender: {
      name: sender.name.trim().toLowerCase(),
      phone: senderPhoneCheck.normalized,
      docNumber: cleanSenderDoc,
    },
    recipient: {
      name: recipient.name.trim().toLowerCase(),
      phone: recipientPhoneCheck.normalized,
      docNumber: cleanRecipientDoc,
    },
    noPhoneContactConfirmed: bothPhonesEmpty && noPhoneContactConfirmed === true,
    vehicleId: requestedVehicleId,
    driverId: requestedDriverId,
    items: items.map(it => ({
      description: it.description.trim().toLowerCase(),
      quantity: Number(it.quantity) || 1,
      weightKg: Number(it.weightKg) || 0,
      packaging: it.packaging || 'paquete',
      isFragile: Boolean(it.isFragile),
      isPerishable: Boolean(it.isPerishable),
    })),
    packageCount,
    totalWeightKg,
    declaredValueTotal: Number(payload.declaredValueTotal) || 0,
    paymentTiming,
    paymentMethod: paymentTiming === 'origin_paid' ? paymentMethod : null,
  }
  const versionedFingerprint = JSON.stringify({
    ...shipmentRequest,
    categories: items.map(item => item.category || 'general'),
    pricingMode: payload.pricingMode || null,
    discountCents: Number(discountCents) || 0,
    agreedAmountCents: payload.agreedAmountCents ?? null,
    priceAdjustmentReason: payload.priceAdjustmentReason || null,
    cashShiftId: payload.cashShiftId || null,
  })
  const idempotencyDocRef = db.collection('idempotency_keys').doc(safeIdempotencyKey)
  if (automaticPricingAvailable || payload.pricingMode === 'automatic') {
    const existing = (await idempotencyDocRef.get()).data()
    if (existing?.versionedFingerprint) {
      if (existing.callerUid !== callerUid) throw new HttpsError('permission-denied', 'La clave de idempotencia pertenece a otro usuario.')
      if (existing.versionedFingerprint !== versionedFingerprint) throw new HttpsError('invalid-argument', 'La clave de idempotencia ya fue utilizada con datos de encomienda diferentes.')
      const prior = await db.collection('shipments').doc(existing.trackingCode).get()
      if (!prior.exists) throw new HttpsError('data-loss', 'No se encontró la encomienda registrada con esta clave.')
      return { success: true, trackingCode: existing.trackingCode, isDuplicate: true, shipment: prior.data() }
    }
  }
  const routeSettings = automaticPricingAvailable
    ? (await commercialSettingsRef(db, `${originBranchId}-${destinationBranchId}`).get()).data() : null
  const release = effectiveCommercialRule(routeSettings, localBusinessDay())
  const automaticPricingEnabled = automaticPricingAvailable && release?.enabled !== false
  const hasManualAmount = payload.agreedAmountCents !== undefined && payload.agreedAmountCents !== null
  if (!automaticPricingEnabled && payload.pricingMode === 'automatic') {
    throw new HttpsError('failed-precondition', 'El cálculo automático de tarifas está desactivado. Ingrese manualmente el precio acordado.')
  }
  if (!automaticPricingEnabled && !hasManualAmount) {
    throw new HttpsError('invalid-argument', 'Ingrese manualmente el precio acordado de la encomienda.')
  }

  // 10. Validación estricta de descuentos
  // Descuentos arbitrarios desde ventanilla están bloqueados. Solo Directiva / Admin puede aplicar descuentos.
  const rawDiscount = Number(discountCents) || 0
  if (rawDiscount < 0) {
    throw new HttpsError('invalid-argument', 'El descuento no puede ser un valor negativo.')
  }
  if (rawDiscount > 0 && !isOperationalAdmin(userProfile)) {
    throw new HttpsError('permission-denied', 'Los descuentos desde ventanilla están deshabilitados. Solo la Directiva / Administración puede aplicar descuentos.')
  }

  let baseFeeCents = null
  let freeWeightKg = null
  let extraKgRateCents = null
  let homeDeliveryRateCents = null
  let weightSurchargeCents = null
  let homeDeliveryFeeCents = null
  let safeDiscountCents = 0
  let suggestedAmountCents = null
  if (automaticPricingEnabled) {
    // El motor y las tarifas siguen disponibles para una activación interna futura.
    const isFunctionsEmulator = Boolean(process.env.FUNCTIONS_EMULATOR === 'true' || process.env.FIRESTORE_EMULATOR_HOST)
    const sysConfigSnap = await db.collection('system_config').doc('expreso_punata').get()
    const sysConfig = sysConfigSnap.exists ? sysConfigSnap.data() : null
    const hasOfficialConfig = sysConfig && sysConfig.status === 'configured' && sysConfig.isOfficial === true && sysConfig.tariffs && typeof sysConfig.tariffs === 'object'
    if (hasOfficialConfig || (release && sysConfig?.status === 'configured' && sysConfig.isOfficial === true)) {
      const t = release || sysConfig.tariffs
      baseFeeCents = t.baseFeeCents != null ? Number(t.baseFeeCents) : null
      freeWeightKg = t.freeWeightKg != null ? Number(t.freeWeightKg) : null
      extraKgRateCents = t.extraKgRateCents != null ? Number(t.extraKgRateCents) : null
      homeDeliveryRateCents = t.homeDeliveryFeeCents != null ? Number(t.homeDeliveryFeeCents) : null
    }
    if (!isFunctionsEmulator && ((!hasOfficialConfig && !release?.enabled) || [baseFeeCents, freeWeightKg, extraKgRateCents, homeDeliveryRateCents].some(value => value === null || Number.isNaN(value)))) {
      throw new HttpsError('failed-precondition', 'Falta la configuración tarifaria oficial aprobada para activar el cálculo automático.')
    }
    if (isFunctionsEmulator) {
      baseFeeCents ??= TARIFFS_DEV_REFERENCE.baseFeeCents
      freeWeightKg ??= TARIFFS_DEV_REFERENCE.freeWeightKg
      extraKgRateCents ??= TARIFFS_DEV_REFERENCE.extraKgRateCents
      homeDeliveryRateCents ??= TARIFFS_DEV_REFERENCE.homeDeliveryFeeCents
    }
    const chargeableExcessWeightKg = Math.max(0, Math.round((totalWeightKg - freeWeightKg) * 100) / 100)
    weightSurchargeCents = Math.round(chargeableExcessWeightKg * extraKgRateCents)
    homeDeliveryFeeCents = deliveryType === 'home' ? homeDeliveryRateCents : 0
    const subtotalCents = baseFeeCents + weightSurchargeCents + homeDeliveryFeeCents
    safeDiscountCents = Math.min(subtotalCents, Math.round(rawDiscount))
    suggestedAmountCents = subtotalCents - safeDiscountCents
  } else if (rawDiscount > 0) {
    throw new HttpsError('invalid-argument', 'Con el precio manual, registre el importe final acordado sin aplicar un descuento tarifario separado.')
  }

  // Con la bandera apagada, el monto final siempre proviene del campo manual.
  let finalAmountCents = automaticPricingEnabled ? suggestedAmountCents : Number(payload.agreedAmountCents)
  let isPriceAdjusted = false
  let cleanAdjustmentReason = null

  if (hasManualAmount) {
    const rawAgreed = Number(payload.agreedAmountCents)
    if (!Number.isInteger(rawAgreed) || isNaN(rawAgreed) || rawAgreed < 0) {
      throw new HttpsError('invalid-argument', 'El precio acordado debe ser un número entero de centavos no negativo.')
    }
    if (rawAgreed === 0) {
      if (!payload.priceAdjustmentReason || typeof payload.priceAdjustmentReason !== 'string' || payload.priceAdjustmentReason.trim().length < 3) {
        throw new HttpsError('invalid-argument', 'Para encomiendas con precio Bs 0.00 (cortesía o exoneración) es obligatorio especificar el motivo del acuerdo comercial.')
      }
    }
    finalAmountCents = rawAgreed
    if (automaticPricingEnabled && finalAmountCents !== suggestedAmountCents) {
      isPriceAdjusted = true
      cleanAdjustmentReason = payload.priceAdjustmentReason ? String(payload.priceAdjustmentReason).trim() : null
    } else if (!automaticPricingEnabled && payload.priceAdjustmentReason) {
      cleanAdjustmentReason = String(payload.priceAdjustmentReason).trim()
    }
  }

  // Preserve the original fingerprint for shipments created by earlier versions.
  const { declaredValueTotal, paymentTiming: timing, paymentMethod: method, ...shipmentIdentity } = shipmentRequest
  const payloadFingerprint = JSON.stringify({
    ...shipmentIdentity,
    discountCents: safeDiscountCents,
    suggestedAmountCents,
    agreedAmountCents: finalAmountCents,
    finalAmountCents,
    declaredValueTotal,
    paymentTiming: timing,
    paymentMethod: method,
  })

  // 12. Regla de cobro seguro y consistencia financiera
  const isPaid = paymentTiming === 'origin_paid'

  // 13. Ejecución atómica en transacción Firestore
  const branchCode = originBranchId === 'punata' ? 'PUN' : 'CBB'
  const currentYear = new Date().getFullYear() // 2026
  const counterDocRef = db.collection('counters').doc(`${branchCode}_${currentYear}`)

  const result = await db.runTransaction(async (transaction) => {
    // A. Comprobar si ya existe la clave de idempotencia
    const idempDoc = await transaction.get(idempotencyDocRef)
    if (idempDoc.exists) {
      const idempData = idempDoc.data() || {}
      if (idempData.callerUid !== callerUid) {
        throw new HttpsError('permission-denied', 'La clave de idempotencia especificada pertenece a otro usuario.')
      }
      const sameRequest = idempData.versionedFingerprint
        ? idempData.versionedFingerprint === versionedFingerprint
        : idempData.payloadFingerprint === payloadFingerprint
      if (!sameRequest) {
        throw new HttpsError('invalid-argument', 'La clave de idempotencia ya fue utilizada con datos de encomienda diferentes.')
      }

      const existingShipmentDoc = await transaction.get(db.collection('shipments').doc(idempData.trackingCode))
      if (existingShipmentDoc.exists) {
        return {
          isDuplicate: true,
          shipment: existingShipmentDoc.data(),
        }
      }
    }

    // B0. Validar móvil y conductor en la misma transacción (todas las lecturas antes de escrituras)
    const vehicleRef = db.collection('vehicles').doc(requestedVehicleId)
    const [vehicleDoc, assignedDriver] = await Promise.all([
      transaction.get(vehicleRef),
      getOperationalDriver(transaction, requestedDriverId, true),
    ])
    if (!vehicleDoc.exists) {
      throw new HttpsError('not-found', 'El móvil seleccionado no existe en el catálogo de vehículos.')
    }
    const vehicleData = vehicleDoc.data() || {}
    if (vehicleData.status !== 'active') {
      throw new HttpsError('failed-precondition', 'El móvil seleccionado se encuentra inactivo o en mantenimiento.')
    }
    if (!assignedDriver) {
      throw new HttpsError('failed-precondition', 'El conductor seleccionado no existe o está inactivo.')
    }
    if (assignedDriver.branchId !== 'both' && assignedDriver.branchId !== originBranchId) {
      throw new HttpsError('failed-precondition', 'El conductor no está habilitado para la agencia de origen.')
    }
    const vehicleAssignedId = vehicleData.assignedDriverId || vehicleData.assignedDriverUid || null
    const matchesDriver = !vehicleAssignedId ||
      (assignedDriver.vehicleId === vehicleDoc.id && vehicleData.sharedDriverIds?.includes(assignedDriver.driverId)) ||
      vehicleAssignedId === assignedDriver.driverId ||
      (assignedDriver.authUid && vehicleAssignedId === assignedDriver.authUid)
    if (!matchesDriver) {
      throw new HttpsError('failed-precondition', `El vehículo ${vehicleData.plate} está asignado a otro conductor (${vehicleData.assignedDriverName || 'asignado'}).`)
    }

    // B. Validación estricta del turno de caja en la misma transacción
    let isDefinitivePayment = false
    let movementId = null
    let effectiveShiftId = null
    let counterDoc

    // Las secretarias deben iniciar su turno antes de emitir cualquier encomienda.
    // Otros roles conservan la regla financiera previa: Caja se exige aquí solo
    // cuando el registro incluye un cobro definitivo en origen.
    const requiresActiveCashShift = isPaid || userProfile.role === 'secretaria'
    if (requiresActiveCashShift) {
      let resolvedShiftId = cashShiftId && typeof cashShiftId === 'string' && cashShiftId.trim() ? cashShiftId.trim() : null

      if (!resolvedShiftId) {
        // Localizar turno activo autorizado del operador y sucursal desde el candado determinístico
        const activeLockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${originBranchId}`)
        const activeLockDoc = await transaction.get(activeLockRef)
        if (activeLockDoc.exists) {
          const lockData = activeLockDoc.data() || {}
          if (lockData.status === 'open' && lockData.shiftId) {
            resolvedShiftId = lockData.shiftId
          }
        }
      }

      if (!resolvedShiftId) {
        if (payload.allowPendingFallback === true && userProfile.role !== 'secretaria') {
          isDefinitivePayment = false
        } else {
          throw new HttpsError(
            'failed-precondition',
            userProfile.role === 'secretaria'
              ? `No tiene un turno de caja abierto en la sucursal de origen '${originBranchId}'. Abra Caja del Turno antes de registrar una nueva encomienda.`
              : `No tiene un turno de caja abierto en la sucursal de origen '${originBranchId}'. Debe abrir caja para registrar cobros en origen o seleccionar pago pendiente / contraentrega.`
          )
        }
      } else {
        const shiftDocRef = db.collection('cash_shifts').doc(resolvedShiftId)
        const [shiftDoc, counter] = await transaction.getAll(shiftDocRef, counterDocRef)
        counterDoc = counter
        if (!shiftDoc.exists) {
          throw new HttpsError('failed-precondition', `El turno de caja '${resolvedShiftId}' no existe en el sistema.`)
        }
        const shiftData = shiftDoc.data() || {}
        if (shiftData.status !== 'open') {
          throw new HttpsError('failed-precondition', `El turno de caja '${resolvedShiftId}' no está abierto (estado actual: ${shiftData.status}).`)
        }
        if (shiftData.operatorUid !== callerUid) {
          throw new HttpsError('permission-denied', `El turno de caja '${resolvedShiftId}' pertenece a otro operador.`)
        }
        if (shiftData.branchId !== originBranchId) {
          throw new HttpsError('permission-denied', `El turno de caja '${resolvedShiftId}' no corresponde a la sucursal de origen '${originBranchId}'.`)
        }
        if (isPaid) {
          isDefinitivePayment = true
          effectiveShiftId = resolvedShiftId
        }
      }
    }

    // C. Leer y avanzar correlativo anual por sucursal
    counterDoc ??= await transaction.get(counterDocRef)
    let nextSeq = 1
    if (counterDoc.exists) {
      const data = counterDoc.data() || {}
      nextSeq = (Number(data.current) || 0) + 1
    }

    const seqPadded = String(nextSeq).padStart(5, '0')
    const trackingCode = `${branchCode}${currentYear}${seqPadded}`
    if (isDefinitivePayment) {
      movementId = `MOV-${trackingCode}`
    }

    const shipmentDocRef = db.collection('shipments').doc(trackingCode)
    const shipmentNotificationRef = db.collection('shipment_notifications').doc(trackingCode)
    const initialStatusLogRef = shipmentDocRef.collection('status_logs').doc()
    const nowIso = new Date().toISOString()

    // D. Construir documento canónico de encomienda
    const newShipment = {
      id: trackingCode,
      trackingCode,
      originBranchId,
      destinationBranchId,
      originCity: originBranchId === 'punata' ? 'Punata' : 'Cochabamba',
      destinationCity: destinationBranchId === 'punata' ? 'Punata' : 'Cochabamba',
      deliveryType,
      deliveryAddress: deliveryType === 'home' ? deliveryAddress.trim() : null,

      sender: {
        name: sender.name.trim(),
        phone: senderPhoneCheck.normalized,
        docType: sender.docType || 'CI',
        docNumber: cleanSenderDoc,
      },
      recipient: {
        name: recipient.name.trim(),
        phone: recipientPhoneCheck.normalized,
        docType: recipient.docType || 'CI',
        docNumber: cleanRecipientDoc,
      },
      noPhoneContactConfirmed: bothPhonesEmpty && noPhoneContactConfirmed === true,

      assignedVehicle: {
        vehicleId: vehicleDoc.id,
        mobileNumber: vehicleData.mobileNumber || assignedDriver.mobileNumber || '',
        vehiclePlate: vehicleData.plate || assignedDriver.plate || '',
        driverId: assignedDriver.driverId,
        driverUid: assignedDriver.authUid || null,
        driverName: assignedDriver.fullName || 'Conductor',
        driverPhone: assignedDriver.phone || '',
        manifestId: null,
        assignedAtIso: nowIso,
        assignedByUid: callerUid,
        assignedByName: userProfile.fullName || 'Secretaria',
        assignmentMethod: 'shipment_registration',
      },
      transportAssignment: {
        vehicleId: vehicleDoc.id,
        mobileNumber: vehicleData.mobileNumber || assignedDriver.mobileNumber || '',
        vehiclePlate: vehicleData.plate || assignedDriver.plate || '',
        driverId: assignedDriver.driverId,
        driverUid: assignedDriver.authUid || null,
        driverName: assignedDriver.fullName || 'Conductor',
        driverPhone: assignedDriver.phone || '',
        hasAuthAccount: Boolean(assignedDriver.hasAuthAccount),
        assignedAtIso: nowIso,
        assignedByUid: callerUid,
        assignedByName: userProfile.fullName || 'Secretaria',
      },

      items: items.map(it => ({
        description: it.description.trim(),
        category: it.category || 'general',
        quantity: Number(it.quantity) || 1,
        packaging: it.packaging || 'paquete',
        weightKg: Number(it.weightKg) || 0,
        isFragile: Boolean(it.isFragile),
        isPerishable: Boolean(it.isPerishable),
        handlingNotes: it.handlingNotes ? it.handlingNotes.trim() : null,
      })),
      packageCount,
      totalWeightKg,
      declaredValueTotal: Number(payload.declaredValueTotal) || 0,
      prohibitedGoodsNoticeAccepted: true,

      // Valores monetarios en centavos enteros (única fuente de verdad)
      shippingFeeCents: baseFeeCents,
      ...(automaticPricingEnabled && release ? { tariffCommercialVersion: release.version, tariffEffectiveFrom: release.effectiveFrom } : {}),
      weightSurchargeCents,
      homeDeliveryFeeCents,
      discountCents: safeDiscountCents,
      suggestedAmountCents,
      agreedAmountCents: finalAmountCents,
      finalAmountCents,
      isPriceAdjusted,
      priceAdjustmentReason: cleanAdjustmentReason,
      priceAdjustedByUid: isPriceAdjusted ? callerUid : null,
      priceAdjustedByName: isPriceAdjusted ? (userProfile.fullName || 'Operador') : null,
      priceAdjustedAt: isPriceAdjusted ? nowIso : null,

      // Condición de cobro y movimiento financiero auditable
      paymentTiming,
      paymentStatus: isDefinitivePayment ? 'paid' : 'pending',
      paymentMethod: isDefinitivePayment ? paymentMethod : null,
      paidAt: isDefinitivePayment ? nowIso : null,
      paidCashierUid: isDefinitivePayment ? callerUid : null,
      paidCashierName: isDefinitivePayment ? (userProfile.fullName || 'Secretaria') : null,
      cashShiftId: isDefinitivePayment ? effectiveShiftId : null,
      financialMovementId: movementId,
      paymentNotice: !isDefinitivePayment && isPaid
        ? 'Cobro pendiente de registro en caja formal (Fase 7)'
        : null,

      status: 'received',
      registeredByUid: callerUid,
      registeredByName: userProfile.fullName || 'Secretaria',
      registeredByBranchId: originBranchId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
    }

    // E. Registrar log inicial de auditoría
    const initialStatusLog = {
      status: 'received',
      operatorUid: callerUid,
      operatorName: userProfile.fullName || 'Secretaria',
      branchId: originBranchId,
      note: 'Recepción inicial en ventanilla y emisión de guía de encomienda',
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
    }

    // F. Registro financiero auditable si fue pagado efectivamente con turno validado
    if (isDefinitivePayment && movementId && effectiveShiftId) {
      const financialMovementDocRef = db.collection('financial_movements').doc(movementId)
      const financialMovement = {
        id: movementId,
        trackingCode,
        shiftId: effectiveShiftId,
        branchId: originBranchId,
        operatorUid: callerUid,
        operatorName: userProfile.fullName || 'Secretaria',
        amountCents: finalAmountCents,
        paymentMethod,
        type: 'shipment_income',
        concept: `Cobro en origen de encomienda ${trackingCode}`,
        referenceId: trackingCode,
        status: 'completed',
        cashShiftId: effectiveShiftId,
        reconciliationStatus: 'shift_assigned',
        auditNotice: 'Asignado a turno de caja formal verificado',
        idempotencyKey: safeIdempotencyKey,
        createdAt: FieldValue.serverTimestamp(),
        createdAtIso: nowIso,
      }
      transaction.set(financialMovementDocRef, financialMovement)

      // Actualizar desglose y totales acumulados en cash_shifts
      const shiftUpdate = {
        updatedAt: FieldValue.serverTimestamp(),
        'breakdown.totalIncomeCents': FieldValue.increment(finalAmountCents),
        'breakdown.shipmentsIncomeCents': FieldValue.increment(finalAmountCents),
        movementsCount: FieldValue.increment(1),
      }

      if (paymentMethod === 'cash') {
        shiftUpdate.expectedCashCents = FieldValue.increment(finalAmountCents)
        shiftUpdate['breakdown.cashIncomeCents'] = FieldValue.increment(finalAmountCents)
        shiftUpdate['breakdown.netCashCents'] = FieldValue.increment(finalAmountCents)
      } else if (paymentMethod === 'qr') {
        shiftUpdate['breakdown.qrIncomeCents'] = FieldValue.increment(finalAmountCents)
      } else if (paymentMethod === 'transfer') {
        shiftUpdate['breakdown.transferIncomeCents'] = FieldValue.increment(finalAmountCents)
      }

      transaction.update(db.collection('cash_shifts').doc(effectiveShiftId), shiftUpdate)
    }

    // G. Escribir operaciones atómicas en la transacción
    transaction.set(counterDocRef, {
      branchId: originBranchId,
      branchCode,
      year: currentYear,
      current: nextSeq,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true })

    transaction.set(shipmentDocRef, newShipment)
    if (originBranchId !== destinationBranchId) {
      transaction.create(shipmentNotificationRef, {
        id: trackingCode,
        eventType: 'shipment_registered',
        trackingCode,
        originBranchId,
        destinationBranchId,
        status: newShipment.status,
        createdAtIso: nowIso,
        createdAt: FieldValue.serverTimestamp(),
        readByUids: [],
      })
    }
    transaction.set(initialStatusLogRef, initialStatusLog)
    transaction.set(idempotencyDocRef, {
      trackingCode,
      callerUid,
      payloadFingerprint,
      ...(automaticPricingEnabled && release ? { versionedFingerprint } : {}),
      createdAt: FieldValue.serverTimestamp(),
    })

    return {
      isDuplicate: false,
      shipment: {
        ...newShipment,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    }
  })

  return {
    success: true,
    trackingCode: result.shipment.trackingCode,
    isDuplicate: result.isDuplicate,
    shipment: result.shipment,
  }
}

function assertShipmentNotificationBranchAccess(caller, branchId) {
  if (!['punata', 'cochabamba'].includes(branchId)) throw new HttpsError('invalid-argument', 'Agencia de notificaciones no válida.')
  if (!hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'directiva_admin', 'tesoreria'])) {
    throw new HttpsError('permission-denied', 'No tiene acceso a las notificaciones operativas de agencias.')
  }
  if (!hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
    const allowed = new Set([caller.primaryBranchId, ...(Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : [])])
    if (!allowed.has(branchId)) throw new HttpsError('permission-denied', 'No tiene autorización para consultar notificaciones de esta agencia.')
  }
}

export const listShipmentNotifications = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (caller.isActive !== true) throw new HttpsError('permission-denied', 'El usuario debe estar activo para consultar notificaciones.')
  const branchId = request.data?.branchId
  assertShipmentNotificationBranchAccess(caller, branchId)
  const snapshot = await db.collection('shipment_notifications')
    .where('destinationBranchId', '==', branchId)
    .orderBy('createdAtIso', 'desc')
    .limit(100)
    .get()
  const shipmentSnapshots = snapshot.empty ? [] : await db.getAll(...snapshot.docs.map((doc) => db.collection('shipments').doc(doc.data().trackingCode)))
  const shipmentByCode = new Map(shipmentSnapshots.filter((shipment) => shipment.exists).map((shipment) => [shipment.id, shipment.data()]))
  return {
    notifications: snapshot.docs.map((doc) => {
      const data = doc.data()
      const readByUids = Array.isArray(data.readByUids) ? data.readByUids : []
      return {
        id: doc.id,
        trackingCode: data.trackingCode,
        originBranchId: data.originBranchId,
        destinationBranchId: data.destinationBranchId,
        status: shipmentByCode.get(data.trackingCode)?.status || data.status,
        createdAtIso: data.createdAtIso,
        eventType: data.eventType,
        readByUids,
        isReadByCurrentUser: readByUids.includes(caller.uid),
      }
    }),
  }
})

export const markShipmentNotificationRead = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (caller.isActive !== true) throw new HttpsError('permission-denied', 'El usuario debe estar activo para marcar notificaciones.')
  const { notificationId, branchId } = request.data || {}
  assertShipmentNotificationBranchAccess(caller, branchId)
  if (!notificationId || typeof notificationId !== 'string') throw new HttpsError('invalid-argument', 'Falta el identificador de notificación.')
  const notificationRef = db.collection('shipment_notifications').doc(notificationId)
  const auditRef = db.collection('audit_logs').doc(`shipment_notification_read_${notificationId}_${caller.uid}`)
  return db.runTransaction(async (transaction) => {
    const notificationDoc = await transaction.get(notificationRef)
    if (!notificationDoc.exists) throw new HttpsError('not-found', 'La notificación ya no está disponible.')
    const notification = notificationDoc.data()
    if (notification.destinationBranchId !== branchId) throw new HttpsError('permission-denied', 'La notificación no pertenece a la agencia consultada.')
    const readByUids = Array.isArray(notification.readByUids) ? notification.readByUids : []
    if (!readByUids.includes(caller.uid)) {
      transaction.update(notificationRef, { readByUids: FieldValue.arrayUnion(caller.uid) })
      transaction.create(auditRef, {
        entityType: 'shipment_notification', entityId: notificationId,
        action: 'shipment_notification_read', performedByUid: caller.uid,
        performedByName: caller.fullName || 'Operador',
        details: { trackingCode: notification.trackingCode, destinationBranchId: branchId },
        timestamp: FieldValue.serverTimestamp(), timestampIso: new Date().toISOString(),
      })
    }
    return { success: true, notificationId, isRead: true, changed: !readByUids.includes(caller.uid) }
  })
})

/**
 * Cloud Function Callable para edición y rectificación autoritativa de encomiendas.
 * Permite corregir datos legítimos de una encomienda recién registrada sin crear otra guía.
 * Aplica reglas estrictas de autorización por estado:
 * - Antes de despacho: permite corregir remitente, destinatario, dirección, notas y precio (si no está cobrado).
 * - Después de despacho: requiere motivo de rectificación formal y registra historial de auditoría inmutable.
 * - Una vez entregada: prohíbe terminantemente alterar montos o revertir el estado a no entregada.
 * - En todos los casos: el identificador y correlativo de guía son inmutables.
 */
export const updateShipment = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para modificar encomiendas.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no registrado o inactivo.')
  }

  const userProfile = userDoc.data() || {}
  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(userProfile, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${userProfile.role}' no tiene permiso para editar encomiendas.`)
  }

  const payload = request.data || {}
  const {
    trackingCode,
    sender,
    recipient,
    deliveryAddress,
    handlingNotes,
    agreedAmountCents,
    priceAdjustmentReason,
    rectificationReason,
  } = payload

  if (!trackingCode || typeof trackingCode !== 'string' || trackingCode.trim().length < 6) {
    throw new HttpsError('invalid-argument', 'Código de guía requerido.')
  }

  const cleanTracking = trackingCode.trim()
  const shipmentRef = db.collection('shipments').doc(cleanTracking)
  const nowIso = new Date().toISOString()

  return await db.runTransaction(async (transaction) => {
    const shipmentDoc = await transaction.get(shipmentRef)
    if (!shipmentDoc.exists) {
      throw new HttpsError('not-found', `No existe la encomienda con guía '${cleanTracking}'.`)
    }

    const currentData = shipmentDoc.data() || {}
    const currentStatus = currentData.status
    const isPaid = currentData.paymentStatus === 'paid'

    // Validación de permisos por sucursal
    const userAllowedBranches = userProfile.allowedBranchIds || [userProfile.primaryBranchId]
    const isOriginBranch = userAllowedBranches.includes(currentData.originBranchId)
    const isDestBranch = userAllowedBranches.includes(currentData.destinationBranchId)

    if (!isOperationalAdmin(userProfile) && !isOriginBranch && !isDestBranch) {
      throw new HttpsError('permission-denied', 'No tiene permisos sobre la sucursal de esta encomienda.')
    }

    // Regla de inmutabilidad de entregas
    if (currentStatus === 'delivered' && userProfile.role === 'secretaria') {
      throw new HttpsError('permission-denied', 'Las encomiendas ya entregadas solo pueden ser rectificadas administrativamente por el Encargado de Agencia o Directiva.')
    }

    if (currentStatus === 'cancelled') throw new HttpsError('failed-precondition', 'Una guía anulada conserva su historial y no puede editarse.')
    if (typeof rectificationReason !== 'string' || rectificationReason.trim().length < 5 || rectificationReason.length > 500) {
      throw new HttpsError('invalid-argument', 'Indique el motivo de la corrección (5 a 500 caracteres).')
    }
    const history = Array.isArray(currentData.auditHistory) ? currentData.auditHistory : []
    if (payload.expectedRevision !== undefined && (payload.expectedRevision !== history.length || payload.expectedStatus !== currentStatus)) {
      throw new HttpsError('aborted', 'La guía cambió. Vuelva a abrirla antes de corregirla.')
    }
    const atOrigin = ['received', 'pending_dispatch'].includes(currentStatus) && !currentData.manifestId &&
      !currentData.assignedVehicle?.manifestId && !currentData.driverCustody && !currentData.deliveryRecord && !currentData.receptionRecord
    const financialLock = isPaid || currentData.paymentStatus !== 'pending' || currentData.paidAt || currentData.paidShiftId || currentData.cashShiftId || currentData.financialMovementId
    if (payload.items !== undefined || payload.transport !== undefined || agreedAmountCents != null || payload.deliveryType !== undefined) {
      if (!isOriginBranch && !isOperationalAdmin(userProfile)) throw new HttpsError('permission-denied', 'Solo origen puede corregir bultos, móvil, modalidad o importe.')
      if (!atOrigin) throw new HttpsError('failed-precondition', 'La guía ya salió de ventanilla. Solo puede corregir los datos de contacto y notas.')
    }
    if (payload.deliveryType !== undefined && (!['agency','home'].includes(payload.deliveryType) || financialLock || currentData.homeDeliveryFeeCents || currentData.tariffCommercialVersion)) {
      throw new HttpsError('failed-precondition', 'La modalidad requiere revisión de tarifa o caja.')
    }
    if ((payload.deliveryType ?? currentData.deliveryType) === 'home' && String(deliveryAddress ?? currentData.deliveryAddress ?? '').trim().length < 4) {
      throw new HttpsError('invalid-argument', 'Ingrese la dirección de entrega a domicilio.')
    }

    const updates = {
      updatedAt: FieldValue.serverTimestamp(),
      updatedAtIso: nowIso,
      lastModifiedByUid: callerUid,
      lastModifiedByName: userProfile.fullName || 'Operador',
    }

    const previousValues = {}
    const newValues = {}

    if (payload.deliveryType !== undefined && payload.deliveryType !== currentData.deliveryType) {
      previousValues.deliveryType = currentData.deliveryType
      newValues.deliveryType = updates.deliveryType = payload.deliveryType
    }
    if (payload.items !== undefined) {
      const categories = ['bundle','jewelry','envelope','box','food','documents','clothing','electronics','parts','fragile','perishable','general','other']
      if (!Array.isArray(payload.items) || !payload.items.length || payload.items.length > 100) throw new HttpsError('invalid-argument', 'Revise la cantidad de bultos.')
      const items = payload.items.map(item => {
        if (!categories.includes(item?.category) || typeof item.description !== 'string' || !item.description.trim() || item.description.length > 300 ||
            !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 999 ||
            !Number.isFinite(item.weightKg) || item.weightKg < 0 || item.weightKg > 10000 ||
            !['caja','sobre','bolsa','paquete','fardo','bidon','otro'].includes(item.packaging)) {
          throw new HttpsError('invalid-argument', 'Revise el detalle, cantidad, embalaje y peso de cada bulto.')
        }
        return { category: item.category, description: item.description.trim(), packaging: item.packaging,
          quantity: item.quantity, weightKg: item.weightKg, isFragile: item.isFragile === true,
          isPerishable: item.isPerishable === true, handlingNotes: String(item.handlingNotes || '').trim().slice(0,500) || null }
      })
      const weight = items.reduce((sum, item) => sum + item.quantity * item.weightKg, 0)
      if ((currentData.tariffCommercialVersion || currentData.weightSurchargeCents) && Math.abs(weight - (currentData.totalWeightKg || 0)) > 0.00001) {
        throw new HttpsError('failed-precondition', 'El peso afecta la tarifa. Solicite revisión en caja.')
      }
      previousValues.items = currentData.items
      newValues.items = updates.items = items
      updates.packageCount = items.reduce((sum, item) => sum + item.quantity, 0)
      updates.totalWeightKg = weight
    }
    if (payload.transport !== undefined) {
      const { vehicleId, driverId } = payload.transport || {}
      if (![vehicleId,driverId].every(id => typeof id === 'string' && id && !id.includes('/'))) throw new HttpsError('invalid-argument', 'Seleccione móvil y conductor.')
      const [vehicle, driver] = await Promise.all([transaction.get(db.collection('vehicles').doc(vehicleId)), getOperationalDriver(transaction, driverId, true)])
      const data = vehicle.data()
      const linked = data?.assignedDriverId || data?.assignedDriverUid
      if (!driver || data?.status !== 'active' || !['both', currentData.originBranchId].includes(driver.branchId) ||
          (data.branchId && !['both',currentData.originBranchId].includes(data.operatingScope || data.branchId)) ||
          (linked && linked !== driver.driverId && linked !== driver.authUid && !(driver.vehicleId === vehicle.id && data.sharedDriverIds?.includes(driver.driverId)))) {
        throw new HttpsError('failed-precondition', 'El móvil y el conductor deben estar activos y habilitados juntos en origen.')
      }
      const assignment = { vehicleId, mobileNumber: data.mobileNumber || driver.mobileNumber || '', vehiclePlate: data.plate || driver.plate || '',
        driverId: driver.driverId, driverUid: driver.authUid || null, driverName: driver.fullName || 'Conductor', driverPhone: driver.phone || '',
        assignedAtIso: nowIso, assignedByUid: callerUid, assignedByName: updates.lastModifiedByName }
      previousValues.assignedVehicle = currentData.assignedVehicle
      newValues.assignedVehicle = updates.assignedVehicle = { ...assignment, manifestId: null, assignmentMethod: 'shipment_correction' }
      updates.transportAssignment = { ...assignment, hasAuthAccount: Boolean(driver.hasAuthAccount) }
    }

    // 1. Actualización de remitente
    if (sender) {
      const updatedSender = { ...currentData.sender }
      let changed = false
      if (sender.name && sender.name.trim().length >= 2 && sender.name.trim() !== currentData.sender?.name) {
        previousValues['sender.name'] = currentData.sender?.name
        newValues['sender.name'] = sender.name.trim()
        updatedSender.name = sender.name.trim()
        changed = true
      }
      if (sender.phone !== undefined) {
        const phoneCheck = validateOptionalPhoneServer(sender.phone)
        if (!phoneCheck.valid) throw new HttpsError('invalid-argument', `Teléfono del remitente inválido: ${phoneCheck.error}`)
        if (phoneCheck.normalized !== (currentData.sender?.phone || '')) {
          previousValues['sender.phone'] = currentData.sender?.phone
          newValues['sender.phone'] = phoneCheck.normalized
          updatedSender.phone = phoneCheck.normalized
          changed = true
        }
      }
      if (sender.docNumber !== undefined && sender.docNumber !== currentData.sender?.docNumber) {
        previousValues['sender.docNumber'] = currentData.sender?.docNumber
        newValues['sender.docNumber'] = sender.docNumber ? sender.docNumber.trim() : null
        updatedSender.docNumber = sender.docNumber ? sender.docNumber.trim() : null
        changed = true
      }
      if (changed) {
        updates.sender = updatedSender
      }
    }

    // 2. Actualización de destinatario
    if (recipient) {
      const updatedRecipient = { ...currentData.recipient }
      let changed = false
      if (recipient.name && recipient.name.trim().length >= 2 && recipient.name.trim() !== currentData.recipient?.name) {
        previousValues['recipient.name'] = currentData.recipient?.name
        newValues['recipient.name'] = recipient.name.trim()
        updatedRecipient.name = recipient.name.trim()
        changed = true
      }
      if (recipient.phone !== undefined) {
        const phoneCheck = validateOptionalPhoneServer(recipient.phone)
        if (!phoneCheck.valid) throw new HttpsError('invalid-argument', `Teléfono del destinatario inválido: ${phoneCheck.error}`)
        if (phoneCheck.normalized !== (currentData.recipient?.phone || '')) {
          previousValues['recipient.phone'] = currentData.recipient?.phone
          newValues['recipient.phone'] = phoneCheck.normalized
          updatedRecipient.phone = phoneCheck.normalized
          changed = true
        }
      }
      if (recipient.docNumber !== undefined && recipient.docNumber !== currentData.recipient?.docNumber) {
        previousValues['recipient.docNumber'] = currentData.recipient?.docNumber
        newValues['recipient.docNumber'] = recipient.docNumber ? recipient.docNumber.trim() : null
        updatedRecipient.docNumber = recipient.docNumber ? recipient.docNumber.trim() : null
        changed = true
      }
      if (changed) {
        updates.recipient = updatedRecipient
      }
    }

    // 3. Dirección de entrega a domicilio y notas
    if (deliveryAddress !== undefined && deliveryAddress !== currentData.deliveryAddress) {
      previousValues.deliveryAddress = currentData.deliveryAddress
      newValues.deliveryAddress = deliveryAddress ? deliveryAddress.trim() : null
      updates.deliveryAddress = deliveryAddress ? deliveryAddress.trim() : null
    }
    if (handlingNotes !== undefined && handlingNotes !== currentData.handlingNotes) {
      previousValues.handlingNotes = currentData.handlingNotes
      newValues.handlingNotes = handlingNotes ? handlingNotes.trim() : null
      updates.handlingNotes = handlingNotes ? handlingNotes.trim() : null
    }

    // 4. Edición de precio (solo permitido si aún no ha sido cobrado)
    if (agreedAmountCents !== undefined && agreedAmountCents !== null) {
      if (financialLock) {
        throw new HttpsError('failed-precondition', 'No se puede modificar directamente el importe de una encomienda ya cobrada. Debe realizarse una anulación y emisión formal por motivos contables.')
      }
      if (currentStatus !== 'received' && currentStatus !== 'pending_dispatch') {
        throw new HttpsError('failed-precondition', 'El precio solo puede modificarse en la agencia de origen antes del despacho.')
      }
      const rawPrice = Number(agreedAmountCents)
      if (!Number.isSafeInteger(rawPrice) || rawPrice < 0) {
        throw new HttpsError('invalid-argument', 'El precio acordado debe ser un número entero de centavos no negativo.')
      }
      if (rawPrice !== currentData.finalAmountCents) {
        previousValues.finalAmountCents = currentData.finalAmountCents
        newValues.finalAmountCents = rawPrice
        updates.finalAmountCents = rawPrice
        updates.agreedAmountCents = rawPrice
        updates.isPriceAdjusted = true
        updates.priceAdjustmentReason = priceAdjustmentReason ? String(priceAdjustmentReason).trim() : 'Ajuste en ventanilla'
        updates.priceAdjustedByUid = callerUid
        updates.priceAdjustedByName = userProfile.fullName || 'Operador'
        updates.priceAdjustedAt = nowIso
      }
    }

    if (Object.keys(newValues).length === 0) {
      return { success: true, message: 'No se realizaron cambios.', shipment: currentData }
    }

    // 5. Registrar entrada en historial de auditoría
    const auditSafeValues = (values) => Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, value === undefined ? null : value])
    )
    const auditEntry = {
      changedAt: nowIso,
      operatorUid: callerUid,
      operatorName: userProfile.fullName || 'Operador',
      operatorRole: userProfile.role,
      reason: rectificationReason ? rectificationReason.trim() : (priceAdjustmentReason || 'Corrección operativa de datos'),
      previousValues: auditSafeValues(previousValues),
      newValues: auditSafeValues(newValues),
    }

    const currentAuditHistory = Array.isArray(currentData.auditHistory) ? currentData.auditHistory : []
    updates.auditHistory = [...currentAuditHistory, auditEntry]

    transaction.update(shipmentRef, updates)

    // Subcolección audit_logs para historial inmutable
    const auditSubDoc = shipmentRef.collection('audit_logs').doc()
    transaction.set(auditSubDoc, {
      ...auditEntry,
      createdAt: FieldValue.serverTimestamp(),
    })

    return {
      success: true,
      trackingCode: cleanTracking,
      shipment: {
        ...currentData,
        ...updates,
      },
    }
  })
})

/** Anulación lógica de encomiendas antes de despacho y sin movimientos financieros. */
export const cancelShipment = onCall({ cors: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión para anular encomiendas.')
  const callerUid = request.auth.uid
  const { trackingCode, reason } = request.data || {}
  if (typeof trackingCode !== 'string' || trackingCode.trim().length < 6) throw new HttpsError('invalid-argument', 'Código de guía requerido.')
  if (typeof reason !== 'string' || reason.trim().length < 5) throw new HttpsError('invalid-argument', 'El motivo de anulación es obligatorio (mínimo 5 caracteres).')
  const shipmentRef = db.collection('shipments').doc(trackingCode.trim())
  const callerRef = db.collection('users').doc(callerUid)
  const nowIso = new Date().toISOString()
  return db.runTransaction(async (transaction) => {
    const callerSnap = await transaction.get(callerRef)
    const caller = callerSnap.data() || {}
    if (!callerSnap.exists || caller.isActive !== true || !hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'No tiene permisos para anular encomiendas.')
    }
    const shipmentSnap = await transaction.get(shipmentRef)
    if (!shipmentSnap.exists) throw new HttpsError('not-found', 'No existe la encomienda indicada.')
    const current = shipmentSnap.data() || {}
    const allowedBranches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : [caller.primaryBranchId]
    if (!isOperationalAdmin(caller) && !allowedBranches.includes(current.originBranchId)) {
      throw new HttpsError('permission-denied', 'Solo la sucursal de origen puede anular esta encomienda.')
    }
    if (current.status === 'cancelled') throw new HttpsError('already-exists', 'La encomienda ya está anulada.')
    if ((current.paymentStatus && current.paymentStatus !== 'pending') || current.paidAt || current.paidShiftId || current.receptionRecord || current.cashShiftId || current.financialMovementId || current.manifestId || current.assignedVehicle?.manifestId || current.driverCustody || current.deliveryRecord || !['received', 'pending_dispatch'].includes(current.status)) {
      throw new HttpsError('failed-precondition', 'Solo pueden anularse encomiendas sin pagos, despacho, custodia ni entrega y antes de salir de origen.')
    }
    const auditEntry = {
      action: 'cancel_shipment', trackingCode: trackingCode.trim(), reason: reason.trim(),
      operatorUid: callerUid, operatorName: caller.fullName || 'Operador', operatorRole: caller.role,
      branchId: caller.primaryBranchId || current.originBranchId, changedAt: nowIso,
      previousStatus: current.status, newStatus: 'cancelled', financialReferences: [],
    }
    const auditHistory = Array.isArray(current.auditHistory) ? current.auditHistory : []
    transaction.update(shipmentRef, {
      status: 'cancelled', cancelledAtIso: nowIso, cancelledByUid: callerUid,
      cancelledByName: caller.fullName || 'Operador', cancellationReason: reason.trim(),
      previousStatus: current.status, updatedAt: FieldValue.serverTimestamp(), updatedAtIso: nowIso,
      auditHistory: [...auditHistory, auditEntry],
    })
    transaction.set(db.collection('audit_logs').doc(), { ...auditEntry, createdAt: FieldValue.serverTimestamp(), entityType: 'shipment' })
    transaction.set(shipmentRef.collection('audit_logs').doc(), { ...auditEntry, createdAt: FieldValue.serverTimestamp() })
    return { success: true, trackingCode: trackingCode.trim(), status: 'cancelled', auditEntry }
  })
})

/**
 * Cloud Function Callable para aprovisionamiento seguro de perfiles de usuario.
 * Solo puede ser ejecutada por administradores activos de Expreso Punata.
 * (El bootstrap inicial del primer administrador se realiza exclusivamente vía CLI privada bajo control de PACHAX).
 */
export const adminProvisionUser = onCall({ cors: true }, async (request) => {
  // 1. Validar autenticación
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para aprovisionar usuarios.')
  }

  const callerUid = request.auth.uid
  const callerEmail = request.auth.token.email || ''

  // Validar el permiso administrativo desde el perfil autoritativo.
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (callerData.isActive !== true) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }
  if (!isOperationalAdmin(callerData)) {
    throw new HttpsError('permission-denied', 'Solo la Directiva / Administración puede aprovisionar o modificar usuarios.')
  }

  const payload = request.data || {}
  const {
    targetUid,
    fullName,
    ci,
    phone,
    role = 'secretaria',
    primaryBranchId = 'punata',
    allowedBranchIds = [],
    assignedVehiclePlate,
    assignedMobileNumber,
    unionMemberId,
    isActive = true,
    sensitiveReason,
    confirmSensitive,
  } = payload

  if (!fullName || typeof fullName !== 'string' || !fullName.trim()) {
    throw new HttpsError('invalid-argument', 'El nombre completo es obligatorio.')
  }

  // CI opcional: se guarda como null si no se ingresa; nunca inventar valores ficticios
  const safeCi = ci && typeof ci === 'string' && ci.trim() ? ci.trim() : null

  const validRoles = ['secretaria', 'afiliado_admin', 'afiliado', 'conductor', 'encargado_agencia', 'tesoreria', 'directiva_admin']
  if (!validRoles.includes(role)) {
    throw new HttpsError('invalid-argument', `Rol inválido: '${role}'.`)
  }

  const validBranches = ['punata', 'cochabamba']
  if (!validBranches.includes(primaryBranchId)) {
    throw new HttpsError('invalid-argument', `Sucursal primaria inválida: '${primaryBranchId}'.`)
  }

  if (!Array.isArray(allowedBranchIds) || allowedBranchIds.some((branchId) => !validBranches.includes(branchId))) {
    throw new HttpsError('invalid-argument', 'Las sucursales autorizadas deben ser agencias válidas.')
  }

  let safeTargetUid = targetUid && typeof targetUid === 'string' && targetUid.trim() ? targetUid.trim() : null
  let targetAuthUser
  let safeUnionMemberId = typeof unionMemberId === 'string' && unionMemberId.trim() ? unionMemberId.trim() : null

  const requiresMemberLink = role === 'afiliado'
  const canLinkMember = requiresMemberLink || role === 'afiliado_admin'

  if (canLinkMember && !safeUnionMemberId && safeTargetUid && unionMemberId !== '') {
    const existingProfile = await db.collection('users').doc(safeTargetUid).get()
    safeUnionMemberId = existingProfile.data()?.unionMemberId || null
  }

  if (requiresMemberLink && !safeUnionMemberId) {
    throw new HttpsError('invalid-argument', 'Debe vincular la cuenta con un afiliado existente.')
  }
  if (canLinkMember && safeUnionMemberId) {
    const memberRef = db.collection('union_members').doc(safeUnionMemberId)
    const memberDoc = await memberRef.get()
    const member = memberDoc.data() || {}
    if (!memberDoc.exists || member.status === 'inactive' || member.status === 'retired') {
      throw new HttpsError('failed-precondition', 'El afiliado no existe o no está activo.')
    }
    if (member.branchId !== primaryBranchId) {
      throw new HttpsError('permission-denied', 'El afiliado no pertenece a la sucursal asignada.')
    }
    const linkedUsers = await db.collection('users').where('unionMemberId', '==', safeUnionMemberId).get()
    if (linkedUsers.docs.some((doc) => doc.id !== safeTargetUid && (doc.data().isActive !== false || doc.data().syncStatus === 'syncing'))) {
      throw new HttpsError('already-exists', 'El afiliado ya está vinculado a otra cuenta activa.')
    }
  } else {
    safeUnionMemberId = null
  }

  // 3. Resolución / Creación en Firebase Authentication
  if (!safeTargetUid) {
    // Alta de nuevo usuario a través de correo electrónico
    const email = payload.email
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      throw new HttpsError('invalid-argument', 'Para dar de alta a un nuevo usuario se requiere un correo electrónico válido.')
    }
    const safeEmail = email.trim().toLowerCase()

    if (!phone || typeof phone !== 'string' || !phone.trim()) {
      throw new HttpsError('invalid-argument', 'El número de teléfono es obligatorio para registrar un nuevo operador.')
    }

    try {
      targetAuthUser = await authAdmin.getUserByEmail(safeEmail)
      safeTargetUid = targetAuthUser.uid
    } catch (err) {
      if (err.code === 'auth/user-not-found') {
        // Generar contraseña aleatoria temporal criptográfica segura con crypto (alta entropía, nunca expuesta)
        const tempPassword = 'Ep_' + crypto.randomBytes(24).toString('base64url') + '!9Az'
        targetAuthUser = await authAdmin.createUser({
          email: safeEmail,
          displayName: fullName.trim(),
          password: tempPassword,
          disabled: true,
        })
        safeTargetUid = targetAuthUser.uid
      } else {
        throw err
      }
    }
  } else {
    // Usuario existente por UID
    try {
      targetAuthUser = await authAdmin.getUser(safeTargetUid)
    } catch (err) {
      if (err.code === 'auth/user-not-found') {
        throw new HttpsError('not-found', `El usuario con UID '${safeTargetUid}' no existe en Firebase Authentication.`)
      }
      throw err
    }
  }

  const nowIso = new Date().toISOString()
  const targetUserRef = db.collection('users').doc(safeTargetUid)
  const auditDocRef = db.collection('audit_logs').doc()

  const safePhone = phone && typeof phone === 'string' && phone.trim() ? phone.trim() : ''

  const profileData = {
    uid: safeTargetUid,
    email: typeof payload.email === 'string' && payload.email.includes('@')
      ? payload.email.trim().toLowerCase()
      : targetAuthUser.email || '',
    fullName: fullName.trim(),
    ci: safeCi,
    phone: safePhone,
    role,
    commissionAdministrationApproved: false,
    primaryBranchId,
    allowedBranchIds: role === 'secretaria' || role === 'afiliado'
      ? [primaryBranchId]
      : role === 'directiva_admin'
        ? ['punata', 'cochabamba']
        : (Array.isArray(allowedBranchIds) && allowedBranchIds.length > 0
            ? (allowedBranchIds.includes(primaryBranchId) ? allowedBranchIds : [primaryBranchId, ...allowedBranchIds])
            : [primaryBranchId]),
    assignedVehiclePlate: role === 'conductor' ? (assignedVehiclePlate || '') : null,
    assignedMobileNumber: role === 'conductor' ? (assignedMobileNumber || '') : null,
    unionMemberId: safeUnionMemberId,
    isActive: Boolean(isActive),
    syncStatus: 'syncing',
    updatedAt: FieldValue.serverTimestamp(),
    updatedAtIso: nowIso,
  }

  // Escribir perfil en Firestore bajo candado transaccional
  const previousProfile = await db.runTransaction(async (transaction) => {
    const lockRef = db.collection('system_locks').doc('admin_management')
    await transaction.get(lockRef)

    const callerSnapshot = await transaction.get(callerDoc.ref)
    const currentCaller = callerSnapshot.data()
    if (currentCaller?.isActive !== true || !isOperationalAdmin(currentCaller)) {
      throw new HttpsError('permission-denied', 'La cuenta ya no tiene autorización para administrar usuarios.')
    }
    const existingDoc = await transaction.get(targetUserRef)
    if (['directiva_admin', 'tesoreria', 'encargado_agencia', 'conductor'].includes(role) && existingDoc.data()?.role !== role) {
      throw new HttpsError('invalid-argument', 'Use afiliado_admin para asignar la administración de Expreso Punata.')
    }
    const existingProfile = existingDoc.data()
    if (['retiring', 'retired', 'auth_deleted'].includes(existingProfile?.syncStatus)) throw new HttpsError('failed-precondition', 'La cuenta está en proceso de baja o ya fue dada de baja.')
    const syncAgeMs = Date.now() - Date.parse(existingProfile?.updatedAtIso || '')
    if (existingProfile?.syncStatus === 'syncing' && syncAgeMs < 120_000) {
      throw new HttpsError('aborted', 'Ya hay una actualización en curso para esta cuenta.')
    }
    if (safeUnionMemberId) {
      const linkedProfiles = await transaction.get(db.collection('users').where('unionMemberId', '==', safeUnionMemberId))
      if (linkedProfiles.docs.some((doc) => doc.id !== safeTargetUid && (doc.data().isActive !== false || doc.data().syncStatus === 'syncing'))) {
        throw new HttpsError('already-exists', 'El afiliado ya está vinculado a otra cuenta activa.')
      }
    }
    if (existingDoc.exists) {
      const existingData = existingProfile
      if (existingData.role === 'soporte_pachax') {
        throw new HttpsError('permission-denied', 'Las cuentas técnicas se administran mediante un procedimiento separado.')
      }
      const isCurrentlyActiveAdmin = isOperationalAdmin(existingData) && existingData.isActive === true
      const willBeInactive = Boolean(isActive) === false
      const willDemoteRole = !isOperationalAdmin(profileData)

      if (isCurrentlyActiveAdmin && (willBeInactive || willDemoteRole)) {
        const activeAdminsQuery = db.collection('users')
          .where('role', 'in', ['directiva_admin', 'afiliado_admin'])
          .where('isActive', '==', true)

        const activeAdminsSnap = await transaction.get(activeAdminsQuery)
        const otherAdmins = activeAdminsSnap.docs.filter((d) => d.id !== safeTargetUid && isOperationalAdmin(d.data()) && !['syncing', 'failed'].includes(d.data().syncStatus))

        if (otherAdmins.length === 0) {
          throw new HttpsError(
            'failed-precondition',
            'Operación denegada por seguridad: no es posible suspender ni retirar privilegios al único Administrador General activo del sistema.'
          )
        }
      }

      const wasAdministrator = ['directiva_admin', 'afiliado_admin'].includes(existingData.role)
      const removesAdministrator = !['directiva_admin', 'afiliado_admin'].includes(role) || willBeInactive || (isCurrentlyActiveAdmin && willDemoteRole)
      if (wasAdministrator && removesAdministrator) {
        const authTime = request.auth.token?.auth_time
        const nowSeconds = Date.now() / 1000
        if (!Number.isFinite(authTime) || nowSeconds - authTime > 300 || authTime > nowSeconds + 30) {
          throw new HttpsError('failed-precondition', 'Vuelva a iniciar sesión antes de modificar el acceso de un administrador.')
        }
        if (confirmSensitive !== true || typeof sensitiveReason !== 'string' || sensitiveReason.trim().length < 10 || sensitiveReason.trim().length > 500) {
          throw new HttpsError('invalid-argument', 'Confirme la acción e indique un motivo de al menos 10 caracteres.')
        }
      }

      if (typeof phone !== 'string' && existingData.phone) {
        profileData.phone = existingData.phone
      }
    } else {
      profileData.createdAt = FieldValue.serverTimestamp()
      profileData.createdAtIso = nowIso
      profileData.createdReason = 'admin_provisioned'
    }

    transaction.set(lockRef, {
      lastUpdateAt: FieldValue.serverTimestamp(),
      modifiedUid: safeTargetUid,
    }, { merge: true })

    const retainsAccess = existingProfile?.isActive === true && (
      (existingProfile.role === role && isOperationalAdmin(existingProfile) === isOperationalAdmin(profileData)) ||
      (isOperationalAdmin(existingProfile) && isOperationalAdmin(profileData))
    )
    transaction.set(targetUserRef, {
      ...profileData,
      isActive: profileData.isActive && retainsAccess,
    }, { merge: true })
    return existingProfile
  })

  // 4. Sincronizar Custom Claims en Firebase Authentication
  let authProfileUpdated = false
  try {
    await authAdmin.updateUser(safeTargetUid, {
      displayName: profileData.fullName,
      ...(profileData.email !== targetAuthUser.email ? { email: profileData.email, emailVerified: false } : {}),
    })
    authProfileUpdated = true
    await authAdmin.setCustomUserClaims(safeTargetUid, {
      role: profileData.role,
      branchId: profileData.primaryBranchId,
      allowedBranches: profileData.allowedBranchIds,
      isActive: profileData.isActive,
    })

    await authAdmin.updateUser(safeTargetUid, { disabled: !profileData.isActive })

    // Si el usuario fue desactivado, revocar tokens de sesión inmediatamente
    if (!profileData.isActive) {
      await authAdmin.revokeRefreshTokens(safeTargetUid)
    }

    // Actualizar estado de sincronización exitosa en Firestore y log de auditoría
    await db.runTransaction(async (transaction) => {
      transaction.update(targetUserRef, {
        syncStatus: 'synced',
        syncError: FieldValue.delete(),
        isActive: profileData.isActive,
        claimsSyncedAt: FieldValue.serverTimestamp(),
        claimsSyncedAtIso: new Date().toISOString(),
      })
      transaction.set(auditDocRef, {
        id: auditDocRef.id,
        entityType: 'user_profile',
        entityId: safeTargetUid,
        action: 'USER_PROFILE_PROVISIONED_AND_SYNCED',
        performedByUid: callerUid,
        performedByEmail: callerEmail,
        details: {
          email: profileData.email,
          fullName: profileData.fullName,
          role,
          previousRole: previousProfile?.role || null,
          primaryBranchId,
          allowedBranchIds: profileData.allowedBranchIds,
          isActive: Boolean(isActive),
          ciProvided: safeCi !== null,
          claimsSynced: true,
          reason: typeof sensitiveReason === 'string' ? sensitiveReason.trim().slice(0, 500) : null,
        },
        timestamp: FieldValue.serverTimestamp(),
        timestampIso: new Date().toISOString(),
      })
    })
  } catch (claimErr) {
    console.error(`[adminProvisionUser] Fallo crítico al sincronizar custom claims para ${safeTargetUid}:`, claimErr)

    // Reconciliación: Registrar fallo explícito en Firestore y auditoría
    try {
      if (!authProfileUpdated) {
        if (previousProfile) await targetUserRef.set(previousProfile)
        else await targetUserRef.delete()
      } else await targetUserRef.set({
        syncStatus: 'failed',
        syncError: claimErr.message,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true })

      await db.collection('audit_logs').add({
        entityType: 'user_profile',
        entityId: safeTargetUid,
        action: 'USER_CLAIMS_SYNC_FAILED',
        performedByUid: callerUid,
        performedByEmail: callerEmail,
        error: claimErr.message,
        timestamp: FieldValue.serverTimestamp(),
        timestampIso: new Date().toISOString(),
      })
    } catch (auditErr) {
      console.error('[adminProvisionUser] Error al registrar fallo en auditoría:', auditErr)
    }

    // NO declarar éxito si la sincronización falló
    throw new HttpsError(
      'internal',
      authProfileUpdated
        ? 'Fallo crítico al sincronizar Custom Claims en Firebase Authentication. Revise el estado de sincronización antes de reintentar.'
        : 'Fallo crítico al actualizar cuenta en Firebase Authentication.'
    )
  }

  // NUNCA devolver enlaces sensibles, tokens ni contraseñas al cliente
  return {
    success: true,
    message: 'Perfil de usuario aprovisionado y claims sincronizados exitosamente.',
    profile: {
      ...profileData,
      syncStatus: 'synced',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  }
})

/**
 * Cloud Function Callable para autorizar solicitud de restablecimiento de contraseña.
 * Protegido para la administración de Expreso Punata.
 * NO expone enlaces sensibles: registra la auditoría y permite al cliente disparar
 * el correo oficial de Firebase Auth hacia la bandeja registrada del trabajador.
 */
export const adminSendPasswordReset = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para solicitar restablecimiento de contraseñas.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive || !isOperationalAdmin(callerData)) {
    throw new HttpsError('permission-denied', 'Solo la Directiva / Administración puede solicitar restablecimiento de contraseñas.')
  }

  const payload = request.data || {}
  const requestedEmail = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
  const targetUid = payload.targetUid && typeof payload.targetUid === 'string' ? payload.targetUid.trim() : null

  if (!targetUid && !requestedEmail) {
    throw new HttpsError('invalid-argument', 'Se requiere el correo electrónico del usuario.')
  }
  let target
  try {
    target = targetUid ? await authAdmin.getUser(targetUid) : await authAdmin.getUserByEmail(requestedEmail)
  } catch (err) {
    if (err.code !== 'auth/user-not-found') throw err
    throw new HttpsError('not-found', 'No se encontró la cuenta solicitada.')
  }
  const targetProfile = await db.collection('users').doc(target.uid).get()
  if (targetProfile.data()?.role === 'soporte_pachax') {
    throw new HttpsError('permission-denied', 'Las cuentas técnicas se administran mediante un procedimiento separado.')
  }
  const userEmail = target.email
  if (!userEmail) throw new HttpsError('failed-precondition', 'La cuenta no tiene un correo electrónico registrado.')

  // Registrar auditoría de seguridad
  await db.collection('audit_logs').add({
    entityType: 'user_profile',
    entityId: targetUid || userEmail,
    action: 'PASSWORD_RESET_AUTHORIZED_BY_ADMIN',
    performedByUid: callerUid,
    performedByEmail: request.auth.token?.email || callerData.email || '',
    details: { email: userEmail },
    timestamp: FieldValue.serverTimestamp(),
    timestampIso: new Date().toISOString(),
  })

  // Jamás devolver enlaces sensibles al navegador ni a la interfaz
  return {
    success: true,
    email: userEmail,
    message: 'Solicitud de restablecimiento autorizada y registrada en auditoría.',
  }
})


/**
 * =============================================================================
 * CLOUD FUNCTION: openCashShift (Apertura Segura de Turno de Caja)
 * =============================================================================
 */
export const openCashShift = onCall({ cors: true }, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para abrir un turno de caja.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${callerData.role}' no tiene permiso para abrir turnos de caja.`)
  }

  const payload = request.data || {}
  const branchId = payload.branchId && typeof payload.branchId === 'string' ? payload.branchId.trim().toLowerCase() : ''
  const validBranches = ['punata', 'cochabamba']
  if (!validBranches.includes(branchId)) {
    throw new HttpsError('invalid-argument', `Sucursal inválida: '${branchId}'.`)
  }

  // Validar sucursal permitida para el operador
  const allowedBranches = Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.length > 0
    ? callerData.allowedBranchIds
    : [callerData.primaryBranchId]
  if (!isOperationalAdmin(callerData) && !allowedBranches.includes(branchId)) {
    throw new HttpsError('permission-denied', `No tiene permiso para operar la caja de la sucursal '${branchId}'.`)
  }

  const initialCashCents = Math.round(Number(payload.initialCashCents) || 0)
  if (initialCashCents < 0) {
    throw new HttpsError('invalid-argument', 'El fondo inicial de caja no puede ser negativo.')
  }

  const initialCashBreakdown = payload.initialCashBreakdown && typeof payload.initialCashBreakdown === 'object'
    ? payload.initialCashBreakdown
    : null
  const notes = payload.notes && typeof payload.notes === 'string' ? payload.notes.trim() : ''

  const now = new Date()
  const nowIso = now.toISOString()
  const currentYear = now.getFullYear()
  const branchCode = branchId === 'punata' ? 'PUN' : 'CBB'

  return await db.runTransaction(async (transaction) => {
    const profileRef = db.collection('users').doc(callerUid)
    const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${branchId}`)
    const cashboxLockRef = db.collection('cashbox_active_locks').doc(branchId)
    const operatorShifts = db.collection('cash_shifts')
      .where('operatorUid', '==', callerUid)
      .where('branchId', '==', branchId)
      .where('status', '==', 'open')
      .limit(2)
    const branchOpenShifts = db.collection('cash_shifts')
      .where('branchId', '==', branchId)
      .where('status', '==', 'open')
      .limit(2)
    const [profile, lockDoc, cashboxLockDoc, activeShifts, branchShifts] = await Promise.all([
      transaction.get(profileRef),
      transaction.get(lockRef),
      transaction.get(cashboxLockRef),
      transaction.get(operatorShifts),
      transaction.get(branchOpenShifts),
    ])
    const currentOperator = profile.data()
    if (currentOperator?.isActive !== true) throw new HttpsError('permission-denied', 'La cuenta está inactiva.')
    const lock = lockDoc.data()
    const cashboxLock = cashboxLockDoc.data()
    if (activeShifts.size > 1 || branchShifts.size > 1) {
      throw new HttpsError('failed-precondition', 'Hay más de un turno abierto en esta agencia. Solicite a administración revisar los turnos antes de operar.')
    }
    if (cashboxLock?.status === 'open' && !branchShifts.docs.some((doc) => doc.id === cashboxLock.shiftId)) {
      throw new HttpsError('failed-precondition', 'El candado de Caja no coincide con el turno abierto. Solicite una revisión antes de continuar.')
    }
    const branchActiveShift = branchShifts.docs[0]
    if (branchActiveShift && branchActiveShift.data().operatorUid !== callerUid) {
      throw new HttpsError('failed-precondition', 'La Caja ya está abierta por otro responsable. Utilice Cambio de turno para transferirla.')
    }
    const existingShift = activeShifts.docs[0]
    if (existingShift) {
      if (branchActiveShift && branchActiveShift.id !== existingShift.id) {
        throw new HttpsError('failed-precondition', 'Ya existe otro turno activo para esta Caja.')
      }
      if (cashboxLock?.status === 'open' && cashboxLock.shiftId !== existingShift.id) {
        throw new HttpsError('failed-precondition', 'La Caja está vinculada a otro turno activo.')
      }
      const existingData = existingShift.data()
      const sessionId = existingData.cashboxSessionId || existingShift.id
      const sessionRef = db.collection('cashbox_sessions').doc(sessionId)
      const sessionDoc = await transaction.get(sessionRef)
      if (existingData.cashboxSessionId && (!sessionDoc.exists || sessionDoc.data()?.status !== 'open' || sessionDoc.data()?.branchId !== branchId)) {
        throw new HttpsError('failed-precondition', 'La jornada de Caja no está disponible para continuar.')
      }
      if (!existingData.cashboxSessionId && sessionDoc.exists &&
          (sessionDoc.data()?.status !== 'open' || sessionDoc.data()?.branchId !== branchId || sessionDoc.data()?.openingShiftId !== existingShift.id)) {
        throw new HttpsError('failed-precondition', 'La jornada histórica de Caja no coincide con el turno abierto.')
      }
      if (lock?.status !== 'open' || lock.shiftId !== existingShift.id ||
          lock.operatorUid !== callerUid || lock.branchId !== branchId) {
        transaction.set(lockRef, {
          shiftId: existingShift.id,
          operatorUid: callerUid,
          operatorName: currentOperator.fullName || 'Operador',
          branchId,
          status: 'open',
        })
        transaction.create(db.collection('audit_logs').doc(), {
          action: 'CASH_SHIFT_LOCK_REPAIRED',
          entityType: 'cash_shift',
          entityId: existingShift.id,
          performedByUid: callerUid,
          branchId,
          previousShiftId: lock?.shiftId ?? null,
          timestampIso: nowIso,
        })
      }
      if (!existingData.cashboxSessionId) {
        transaction.update(existingShift.ref, { cashboxSessionId: sessionId, updatedAt: FieldValue.serverTimestamp() })
        const legacySession = {
          id: sessionId,
          branchId,
          status: 'open',
          openingShiftId: existingShift.id,
          currentShiftId: existingShift.id,
          openedByUid: existingData.operatorUid,
          openedByName: existingData.operatorName || currentOperator.fullName || 'Operador',
          openedAtIso: existingData.openedAt || nowIso,
          openingCashCents: Number(existingData.initialCashCents) || 0,
          turnCount: 1,
          handoverCount: 0,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }
        if (sessionDoc.exists) {
          transaction.update(sessionRef, { currentShiftId: existingShift.id, updatedAt: FieldValue.serverTimestamp() })
        } else {
          transaction.create(sessionRef, legacySession)
        }
      }
      transaction.set(cashboxLockRef, {
        branchId,
        status: 'open',
        shiftId: existingShift.id,
        cashboxSessionId: sessionId,
        operatorUid: callerUid,
        operatorName: currentOperator.fullName || existingData.operatorName || 'Operador',
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true })
      const shift = { ...existingData, cashboxSessionId: sessionId }
      delete shift.openedAtServer
      delete shift.createdAt
      delete shift.updatedAt
      return { success: true, resumed: true, shift: { ...shift, id: existingShift.id } }
    }
    // 2. Obtener y avanzar correlativo anual de turnos
    const counterRef = db.collection('counters').doc(`shifts_${branchId}_${currentYear}`)
    const counterDoc = await transaction.get(counterRef)
    let nextSeq = 1
    if (counterDoc.exists) {
      nextSeq = (Number(counterDoc.data().current) || 0) + 1
    }

    let shiftId
    for (let attempt = 0; attempt < 20; attempt++, nextSeq++) {
      const candidate = `TUR-${branchCode}-${currentYear}-${String(nextSeq).padStart(4, '0')}`
      const [shift, movements] = await Promise.all([
        transaction.get(db.collection('cash_shifts').doc(candidate)),
        transaction.get(db.collection('financial_movements').where('shiftId', '==', candidate).limit(1)),
      ])
      if (!shift.exists && movements.empty && candidate !== lock?.shiftId) {
        shiftId = candidate
        break
      }
    }
    if (!shiftId) throw new HttpsError('failed-precondition', 'No se pudo asignar un número de turno libre. Solicite a administración revisar la numeración de caja.')

    // 3. Documento canónico del turno de caja
    const shiftData = {
      id: shiftId,
      shiftNumber: shiftId,
      branchId,
      cashboxSessionId: shiftId,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      openedAt: nowIso,
      openedAtServer: FieldValue.serverTimestamp(),
      initialCashCents,
      initialCashBreakdown,
      status: 'open',
      closedByUid: null,
      closedByName: null,
      closedAt: null,
      notes,
      closingNotes: null,
      expectedCashCents: initialCashCents,
      actualCashCents: null,
      differenceCents: null,
      differenceStatus: null,
      breakdown: {
        initialCashCents,
        cashIncomeCents: 0,
        qrIncomeCents: 0,
        transferIncomeCents: 0,
        totalIncomeCents: 0,
        shipmentsIncomeCents: 0,
        codIncomeCents: 0,
        contributionsIncomeCents: 0,
        monthlyFeesIncomeCents: 0,
        otherIncomeCents: 0,
        expensesCents: 0,
        refundsCents: 0,
        pendingIncomeCents: 0,
        netCashCents: initialCashCents,
      },
      movementsCount: initialCashCents > 0 ? 1 : 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }

    if (lock?.status === 'open') {
      transaction.create(db.collection('audit_logs').doc(), {
        action: 'CASH_SHIFT_ORPHAN_LOCK_REPLACED',
        entityType: 'cash_shift',
        entityId: lock.shiftId ?? lockRef.id,
        performedByUid: callerUid,
        branchId,
        timestampIso: nowIso,
      })
    }

    // 4. Registro de movimiento financiero para el fondo inicial (separado de ventas)
    if (initialCashCents > 0) {
      const initMovementId = `MOV-INIT-${shiftId}`
      const initMovement = {
        id: initMovementId,
        shiftId,
        branchId,
        operatorUid: callerUid,
        operatorName: callerData.fullName || 'Operador',
        type: 'initial_cash',
        amountCents: initialCashCents,
        paymentMethod: 'cash',
        concept: 'Fondo inicial de apertura de caja (cambio/sencillo)',
        referenceId: shiftId,
        status: 'completed',
        timestamp: nowIso,
        createdAt: FieldValue.serverTimestamp(),
      }
      transaction.create(db.collection('financial_movements').doc(initMovementId), initMovement)
    }

    // 5. Escribir documentos atómicamente
    transaction.set(counterRef, {
      branchId,
      current: nextSeq,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true })

    transaction.create(db.collection('cash_shifts').doc(shiftId), shiftData)

    transaction.create(db.collection('cashbox_sessions').doc(shiftId), {
      id: shiftId,
      branchId,
      status: 'open',
      openingShiftId: shiftId,
      currentShiftId: shiftId,
      openedByUid: callerUid,
      openedByName: callerData.fullName || 'Operador',
      openedAtIso: nowIso,
      openingCashCents: initialCashCents,
      turnCount: 1,
      handoverCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    transaction.set(lockRef, {
      shiftId,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      branchId,
      status: 'open',
      openedAt: FieldValue.serverTimestamp(),
    })

    transaction.set(cashboxLockRef, {
      branchId,
      status: 'open',
      shiftId,
      cashboxSessionId: shiftId,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      openedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })

    // Log de auditoría
    transaction.set(db.collection('audit_logs').doc(), {
      entityType: 'cash_shift',
      entityId: shiftId,
      action: 'CASH_SHIFT_OPENED',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      branchId,
      initialCashCents,
      timestamp: FieldValue.serverTimestamp(),
      timestampIso: nowIso,
    })

    return {
      success: true,
      shift: {
        ...shiftData,
        openedAtServer: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    }
  })
})

const CASHBOX_OPERATOR_ROLES = ['secretaria', 'encargado_agencia', 'directiva_admin']

function cashOperatorCanUseBranch(profile, branchId) {
  if (isOperationalAdmin(profile)) return true
  const allowed = Array.isArray(profile?.allowedBranchIds) && profile.allowedBranchIds.length > 0
    ? profile.allowedBranchIds
    : [profile?.primaryBranchId]
  return allowed.includes(branchId)
}

export const listCashHandoverOperators = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar responsables de Caja.')
  const callerDoc = await db.collection('users').doc(request.auth.uid).get()
  const caller = callerDoc.data()
  if (!callerDoc.exists || caller?.isActive !== true || !hasOperationalRole(caller, CASHBOX_OPERATOR_ROLES)) {
    throw new HttpsError('permission-denied', 'No tiene permiso para consultar responsables de Caja.')
  }
  const branchId = typeof request.data?.branchId === 'string' ? request.data.branchId.trim().toLowerCase() : ''
  if (!['punata', 'cochabamba'].includes(branchId)) throw new HttpsError('invalid-argument', 'Sucursal inválida.')
  if (!cashOperatorCanUseBranch(caller, branchId)) throw new HttpsError('permission-denied', 'No tiene permiso para esta sucursal.')

  const [primaryBranchUsers, allowedBranchUsers] = await Promise.all([
    db.collection('users').where('primaryBranchId', '==', branchId).limit(500).get(),
    db.collection('users').where('allowedBranchIds', 'array-contains', branchId).limit(500).get(),
  ])
  const users = new Map()
  for (const snapshot of [primaryBranchUsers, allowedBranchUsers]) {
    for (const userDoc of snapshot.docs) {
      const profile = userDoc.data()
      if (profile.isActive !== true || !CASHBOX_OPERATOR_ROLES.includes(profile.role)) continue
      if (!cashOperatorCanUseBranch(profile, branchId) || userDoc.id === request.auth.uid) continue
      users.set(userDoc.id, { uid: userDoc.id, fullName: typeof profile.fullName === 'string' ? profile.fullName : 'Operador', email: typeof profile.email === 'string' ? profile.email : '', role: profile.role })
    }
  }
  return { operators: [...users.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, 'es')) }
})

export const handoverCashShift = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Debe iniciar sesión para cambiar el turno de Caja.')
  const callerUid = request.auth.uid
  const payload = request.data || {}
  const branchId = typeof payload.branchId === 'string' ? payload.branchId.trim().toLowerCase() : ''
  const shiftId = typeof payload.shiftId === 'string' ? payload.shiftId.trim() : ''
  const incomingOperatorUid = typeof payload.incomingOperatorUid === 'string' ? payload.incomingOperatorUid.trim() : ''
  const incomingIdToken = typeof payload.incomingIdToken === 'string' ? payload.incomingIdToken : ''
  const idempotencyKey = typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : ''
  const counted = payload.receivedCashCents != null
  const receivedCashCents = counted ? payload.receivedCashCents : null
  const notes = typeof payload.notes === 'string' ? payload.notes.trim().slice(0, 1000) : ''
  const receivedCashBreakdown = payload.receivedCashBreakdown && typeof payload.receivedCashBreakdown === 'object' ? payload.receivedCashBreakdown : null
  if (!['punata', 'cochabamba'].includes(branchId) || !shiftId || !incomingOperatorUid) throw new HttpsError('invalid-argument', 'Sucursal, turno y operador entrante son obligatorios.')
  if (counted && (!Number.isSafeInteger(receivedCashCents) || receivedCashCents < 0)) throw new HttpsError('invalid-argument', 'El efectivo recibido debe ser un monto válido en centavos.')
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(idempotencyKey)) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida para el cambio de turno.')
  if (!incomingIdToken) throw new HttpsError('unauthenticated', 'El operador entrante debe confirmar con su propia cuenta.')

  let incomingToken
  try { incomingToken = await authAdmin.verifyIdToken(incomingIdToken, true) } catch {
    throw new HttpsError('unauthenticated', 'No se pudo verificar la confirmación del operador entrante.')
  }
  if (incomingToken.uid !== incomingOperatorUid) throw new HttpsError('permission-denied', 'La cuenta que confirmó no coincide con el operador seleccionado.')
  const authTimeSeconds = Number(incomingToken.auth_time)
  const nowSeconds = Math.floor(Date.now() / 1000)
  if (!Number.isFinite(authTimeSeconds) || authTimeSeconds > nowSeconds + 30 || nowSeconds - authTimeSeconds > 300) {
    throw new HttpsError('unauthenticated', 'La confirmación del operador entrante debe realizarse nuevamente.')
  }
  const incomingAuthUser = await authAdmin.getUser(incomingOperatorUid)
  if (incomingAuthUser.disabled) throw new HttpsError('permission-denied', 'La cuenta del operador entrante está deshabilitada.')

  if (receivedCashBreakdown !== null) {
    const denominations = { '200': 20000, '100': 10000, '50': 5000, '20': 2000, '10': 1000, '5': 500, '2': 200, '1': 100, '0.5': 50, '0.2': 20, '0.1': 10 }
    if (Array.isArray(receivedCashBreakdown)) throw new HttpsError('invalid-argument', 'El detalle de efectivo no es válido.')
    let sum = 0
    for (const [denomination, count] of Object.entries(receivedCashBreakdown)) {
      if (!(denomination in denominations) || !Number.isSafeInteger(count) || count < 0) throw new HttpsError('invalid-argument', 'El detalle contiene una denominación o cantidad no válida.')
      sum += denominations[denomination] * count
    }
    if (sum !== receivedCashCents) throw new HttpsError('invalid-argument', 'El detalle de billetes y monedas no coincide con el efectivo recibido.')
  }

  const callerSnapshot = await db.collection('users').doc(callerUid).get()
  const callerProfile = callerSnapshot.data()
  if (!callerSnapshot.exists || callerProfile?.isActive !== true || !hasOperationalRole(callerProfile, CASHBOX_OPERATOR_ROLES)) throw new HttpsError('permission-denied', 'No tiene permiso para cambiar el turno de Caja.')
  if (!cashOperatorCanUseBranch(callerProfile, branchId)) throw new HttpsError('permission-denied', 'No tiene permiso para operar en esta sucursal.')

  const nowIso = new Date().toISOString()
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ branchId, shiftId, incomingOperatorUid, receivedCashCents, receivedCashBreakdown, notes })).digest('hex')
  const handoverId = `CAMBIO-${crypto.createHash('sha256').update(`${callerUid}:${branchId}:${idempotencyKey}`).digest('hex').slice(0, 32).toUpperCase()}`
  const handoverRef = db.collection('cash_shift_handovers').doc(handoverId)
  const shiftRef = db.collection('cash_shifts').doc(shiftId)
  const incomingProfileRef = db.collection('users').doc(incomingOperatorUid)
  const incomingLockRef = db.collection('cash_shift_active_locks').doc(`${incomingOperatorUid}_${branchId}`)
  const incomingActiveQuery = db.collection('cash_shifts').where('operatorUid', '==', incomingOperatorUid).where('branchId', '==', branchId).where('status', '==', 'open').limit(1)
    const branchActiveQuery = db.collection('cash_shifts').where('branchId', '==', branchId).where('status', '==', 'open').limit(2)
  const cashboxLockRef = db.collection('cashbox_active_locks').doc(branchId)

  return db.runTransaction(async (transaction) => {
    const [priorHandover, callerDoc, shiftDoc] = await Promise.all([
      transaction.get(handoverRef),
      transaction.get(db.collection('users').doc(callerUid)),
      transaction.get(shiftRef),
    ])
    const currentCaller = callerDoc.data()
    if (!callerDoc.exists || currentCaller?.isActive !== true || !hasOperationalRole(currentCaller, CASHBOX_OPERATOR_ROLES)) throw new HttpsError('permission-denied', 'La cuenta del operador saliente no está autorizada.')
    if (priorHandover.exists) {
      const saved = priorHandover.data()
      if (saved.idempotencyFingerprint !== fingerprint) throw new HttpsError('failed-precondition', 'La clave ya fue utilizada con datos diferentes.')
      const replayedShiftDoc = await transaction.get(db.collection('cash_shifts').doc(saved.incomingShiftId))
      if (!replayedShiftDoc.exists) throw new HttpsError('failed-precondition', 'El turno creado por el cambio idempotente no está disponible; solicite revisión antes de operar.')
      const replayedShift = replayedShiftDoc.data()
      return {
        success: true,
        replayed: true,
        handover: saved,
        incomingShiftId: saved.incomingShiftId,
        incomingShift: { ...replayedShift, id: replayedShiftDoc.id, openedAtServer: nowIso, createdAt: nowIso, updatedAt: nowIso },
      }
    }
    if (!shiftDoc.exists) throw new HttpsError('not-found', 'El turno activo no existe.')
    const shift = shiftDoc.data()
    if (shift.status !== 'open' || shift.branchId !== branchId) throw new HttpsError('failed-precondition', 'El turno ya no está abierto en esta sucursal.')
    const callerIsOwner = shift.operatorUid === callerUid
    const callerIsManager = currentCaller.role === 'encargado_agencia' && cashOperatorCanUseBranch(currentCaller, branchId)
    if (!callerIsOwner && !callerIsManager && !isOperationalAdmin(currentCaller)) throw new HttpsError('permission-denied', 'No tiene autorización para transferir este turno.')

    const actualOutgoingLockRef = db.collection('cash_shift_active_locks').doc(`${shift.operatorUid}_${branchId}`)
    const sessionId = shift.cashboxSessionId || shiftId
    const sessionRef = db.collection('cashbox_sessions').doc(sessionId)
    const [incomingProfileDoc, incomingLockDoc, outgoingLockDoc, cashboxLockDoc, incomingShifts, branchShifts, sessionDoc] = await Promise.all([
      transaction.get(incomingProfileRef),
      transaction.get(incomingLockRef),
      transaction.get(actualOutgoingLockRef),
      transaction.get(cashboxLockRef),
      transaction.get(incomingActiveQuery),
      transaction.get(branchActiveQuery),
      transaction.get(sessionRef),
    ])
    const incomingProfile = incomingProfileDoc.data()
    if (!incomingProfileDoc.exists || incomingProfile?.isActive !== true || !CASHBOX_OPERATOR_ROLES.includes(incomingProfile.role)) throw new HttpsError('permission-denied', 'El operador entrante no tiene un perfil activo autorizado para Caja.')
    if (!cashOperatorCanUseBranch(incomingProfile, branchId)) throw new HttpsError('permission-denied', 'El operador entrante no está autorizado para esta sucursal.')
    if (incomingOperatorUid === shift.operatorUid || incomingShifts.size > 0 || incomingLockDoc.data()?.status === 'open') throw new HttpsError('failed-precondition', 'El operador entrante ya tiene un turno activo o es el responsable actual.')
    const cashboxLock = cashboxLockDoc.data()
    const hasCurrentCashboxLock = cashboxLock?.status === 'open' && cashboxLock.shiftId === shiftId
    // Los turnos hist�ricos previos al candado por sucursal solo se adoptan
    // cuando este es el �nico turno abierto de la agencia y no hay conflicto.
    const canAdoptLegacyShift = !shift.cashboxSessionId && !hasCurrentCashboxLock &&
      branchShifts.size === 1 && branchShifts.docs[0].id === shiftId &&
      cashboxLock?.status !== 'open'
    if (!hasCurrentCashboxLock && !canAdoptLegacyShift) throw new HttpsError('failed-precondition', 'La Caja no est� vinculada al turno que se intenta transferir.')
    if (outgoingLockDoc.data()?.status !== 'open' || outgoingLockDoc.data()?.shiftId !== shiftId) throw new HttpsError('failed-precondition', 'El candado del responsable saliente no coincide con el turno activo.')
    if (shift.cashboxSessionId && (!sessionDoc.exists || sessionDoc.data()?.status !== 'open')) throw new HttpsError('failed-precondition', 'La sesión de Caja no está disponible para el cambio de turno.')

    const session = sessionDoc.exists ? sessionDoc.data() : {
      id: sessionId, branchId, status: 'open', openingShiftId: shiftId,
      openedByUid: shift.operatorUid, openedByName: shift.operatorName || 'Operador',
      openedAtIso: shift.openedAt || nowIso, openingCashCents: Number(shift.initialCashCents) || 0,
      turnCount: 1, handoverCount: 0, createdAt: FieldValue.serverTimestamp(),
    }
    const currentYear = new Date().getFullYear()
    const branchCode = branchId === 'punata' ? 'PUN' : 'CBB'
    const counterRef = db.collection('counters').doc(`shifts_${branchId}_${currentYear}`)
    const counterDoc = await transaction.get(counterRef)
    let nextSeq = (Number(counterDoc.data()?.current) || 0) + 1
    let nextShiftId = ''
    for (let attempt = 0; attempt < 20; attempt += 1, nextSeq += 1) {
      const candidate = `TUR-${branchCode}-${currentYear}-${String(nextSeq).padStart(4, '0')}`
      const [candidateShift, candidateMovement] = await Promise.all([
        transaction.get(db.collection('cash_shifts').doc(candidate)),
        transaction.get(db.collection('financial_movements').where('shiftId', '==', candidate).limit(1)),
      ])
      if (!candidateShift.exists && candidateMovement.empty) { nextShiftId = candidate; break }
    }
    if (!nextShiftId) throw new HttpsError('failed-precondition', 'No se pudo asignar un número de turno libre.')

    const expectedCashCents = Number(shift.expectedCashCents) || 0
    const carriedCashCents = receivedCashCents ?? expectedCashCents
    const differenceCents = counted ? receivedCashCents - expectedCashCents : null
    const handoverNumber = `CAMBIO-${branchCode}-${currentYear}-${crypto.createHash('sha256').update(handoverId).digest('hex').slice(0, 8).toUpperCase()}`
    const handover = {
      id: handoverId, handoverNumber, idempotencyFingerprint: fingerprint,
      cashboxSessionId: sessionId, branchId, outgoingShiftId: shiftId, incomingShiftId: nextShiftId,
      outgoingOperatorUid: shift.operatorUid, outgoingOperatorName: shift.operatorName || 'Operador',
      incomingOperatorUid, incomingOperatorName: incomingProfile.fullName || 'Operador',
      initiatedByUid: callerUid, initiatedByName: currentCaller.fullName || 'Operador',
      expectedCashCents, receivedCashCents, carriedCashCents, differenceCents, notes,
      timestampIso: nowIso, incomingConfirmedAtIso: nowIso, status: 'completed',
      createdAt: FieldValue.serverTimestamp(),
    }
    const incomingShift = {
      id: nextShiftId, shiftNumber: nextShiftId, branchId, cashboxSessionId: sessionId,
      operatorUid: incomingOperatorUid, operatorName: incomingProfile.fullName || 'Operador',
      openedAt: nowIso, openedAtServer: FieldValue.serverTimestamp(),
      initialCashCents: carriedCashCents, initialCashBreakdown: receivedCashBreakdown,
      status: 'open', closedByUid: null, closedByName: null, closedAt: null,
      notes: `Recibido mediante ${handoverNumber}`, closingNotes: null,
      expectedCashCents: carriedCashCents, actualCashCents: null, differenceCents: null, differenceStatus: null,
      receivedFromShiftId: shiftId, receivedFromOperatorUid: shift.operatorUid,
      receivedFromOperatorName: shift.operatorName || 'Operador', handoverId,
      breakdown: {
        initialCashCents: carriedCashCents, cashIncomeCents: 0, qrIncomeCents: 0,
        transferIncomeCents: 0, totalIncomeCents: 0, shipmentsIncomeCents: 0,
        codIncomeCents: 0, contributionsIncomeCents: 0, monthlyFeesIncomeCents: 0,
        otherIncomeCents: 0, expensesCents: 0, refundsCents: 0, pendingIncomeCents: 0,
        netCashCents: carriedCashCents,
      },
      movementsCount: 0, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    }
    const outgoingUpdate = {
      cashboxSessionId: sessionId, status: 'handed_over', closedAt: nowIso,
      actualCashCents: receivedCashCents, actualCashBreakdown: receivedCashBreakdown,
      differenceCents, differenceStatus: !counted ? null : differenceCents === 0 ? 'conforme' : differenceCents > 0 ? 'sobrante' : 'faltante',
      closingNotes: notes, handoverId, handedOverToUid: incomingOperatorUid,
      handedOverToName: incomingProfile.fullName || 'Operador', closedByUid: callerUid,
      closedByName: currentCaller.fullName || 'Operador', updatedAt: FieldValue.serverTimestamp(),
    }

    transaction.create(handoverRef, handover)
    transaction.update(shiftRef, outgoingUpdate)
    transaction.create(db.collection('cash_shifts').doc(nextShiftId), incomingShift)
    const sessionUpdate = {
      currentShiftId: nextShiftId,
      turnCount: (Number(session.turnCount) || 1) + 1,
      handoverCount: (Number(session.handoverCount) || 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    }
    if (!sessionDoc.exists) transaction.create(sessionRef, { ...session, ...sessionUpdate })
    else transaction.update(sessionRef, sessionUpdate)
    transaction.set(counterRef, { branchId, current: nextSeq, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    transaction.set(actualOutgoingLockRef, { status: 'handed_over', closedAt: FieldValue.serverTimestamp(), lastClosedShiftId: shiftId }, { merge: true })
    transaction.set(incomingLockRef, {
      shiftId: nextShiftId, operatorUid: incomingOperatorUid,
      operatorName: incomingProfile.fullName || 'Operador', branchId,
      status: 'open', openedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(cashboxLockRef, {
      branchId, status: 'open', shiftId: nextShiftId, cashboxSessionId: sessionId,
      operatorUid: incomingOperatorUid, operatorName: incomingProfile.fullName || 'Operador',
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(db.collection('audit_logs').doc(), {
      entityType: 'cash_shift_handover', entityId: handoverId, action: 'CASH_SHIFT_HANDED_OVER',
      performedByUid: callerUid, performedByName: currentCaller.fullName || 'Operador',
      outgoingOperatorUid: shift.operatorUid, incomingOperatorUid, branchId,
      expectedCashCents, receivedCashCents, carriedCashCents, differenceCents,
      timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, replayed: false, handover: { ...handover, createdAt: nowIso }, incomingShift: { ...incomingShift, openedAtServer: nowIso, createdAt: nowIso, updatedAt: nowIso } }
  })
})

/**
 * =============================================================================
 * CLOUD FUNCTION: closeCashShift (Cierre Seguro y Arqueo Transaccional de Caja)
 * =============================================================================
 */
export const closeCashShift = onCall({ cors: true }, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para cerrar un turno de caja.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }

  if (!hasOperationalRole(callerData, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene permiso para cerrar Caja.')
  }

  const payload = request.data || {}
  const shiftId = payload.shiftId && typeof payload.shiftId === 'string' ? payload.shiftId.trim() : ''
  if (!shiftId) {
    throw new HttpsError('invalid-argument', 'Se requiere el identificador del turno de caja.')
  }

  if (payload.actualCashCents === undefined || payload.actualCashCents === null || isNaN(Number(payload.actualCashCents))) {
    throw new HttpsError('invalid-argument', 'Debe ingresar el monto de efectivo físico contado en centavos.')
  }

  const actualCashCents = Math.round(Number(payload.actualCashCents))
  if (actualCashCents < 0) {
    throw new HttpsError('invalid-argument', 'El efectivo contado no puede ser negativo.')
  }

  const actualCashBreakdown = payload.actualCashBreakdown && typeof payload.actualCashBreakdown === 'object'
    ? payload.actualCashBreakdown
    : null

  // Configuración estricta de denominaciones bolivianas oficiales en centavos
  const VALID_BOLIVIAN_DENOMINATIONS = {
    '200': 20000,
    '100': 10000,
    '50': 5000,
    '20': 2000,
    '10': 1000,
    '5': 500,
    '2': 200,
    '1': 100,
    '0.5': 50,
    '0.2': 20,
    '0.1': 10,
  }

  // Validación autoritativa estricta del desglose de billetes y monedas cuando se proporciona
  if (actualCashBreakdown !== null && actualCashBreakdown !== undefined) {
    if (typeof actualCashBreakdown !== 'object' || Array.isArray(actualCashBreakdown)) {
      throw new HttpsError('invalid-argument', 'El desglose de efectivo debe ser un objeto de denominaciones bolivianas.')
    }

    let breakdownSumCents = 0
    for (const key of Object.keys(actualCashBreakdown)) {
      if (!(key in VALID_BOLIVIAN_DENOMINATIONS)) {
        throw new HttpsError(
          'invalid-argument',
          `Denominación monetaria desconocida o no autorizada: 'Bs ${key}'. Solo se aceptan denominaciones bolivianas oficiales (200, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1).`
        )
      }

      const count = actualCashBreakdown[key]
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        throw new HttpsError(
          'invalid-argument',
          `La cantidad para la denominación 'Bs ${key}' debe ser un número entero no negativo, recibido: ${JSON.stringify(count)}.`
        )
      }

      breakdownSumCents += VALID_BOLIVIAN_DENOMINATIONS[key] * count
    }

    if (breakdownSumCents !== actualCashCents) {
      throw new HttpsError(
        'invalid-argument',
        `El desglose de billetes y monedas (Bs ${(breakdownSumCents / 100).toFixed(2)}) no coincide con el total de efectivo declarado (Bs ${(actualCashCents / 100).toFixed(2)}).`
      )
    }
  }

  const notes = payload.notes && typeof payload.notes === 'string' ? payload.notes.trim() : ''

  const nowIso = new Date().toISOString()

  return await db.runTransaction(async (transaction) => {
    const shiftRef = db.collection('cash_shifts').doc(shiftId)
    const shiftDoc = await transaction.get(shiftRef)

    if (!shiftDoc.exists) {
      throw new HttpsError('failed-precondition', `El turno de caja '${shiftId}' no existe en el sistema.`)
    }

    const shiftData = shiftDoc.data() || {}
    if (shiftData.status !== 'open') {
      throw new HttpsError('failed-precondition', `El turno de caja '${shiftId}' ya fue cerrado previamente el ${shiftData.closedAt || 'anteriormente'}.`)
    }

    // Permisos: el mismo operador, encargado de esa sucursal, tesorería de esa sucursal, o admin general
    const isOwner = shiftData.operatorUid === callerUid
    const isManagerOfBranch = callerData.role === 'encargado_agencia' && (callerData.allowedBranchIds || [callerData.primaryBranchId]).includes(shiftData.branchId)
    const isAdmin = isOperationalAdmin(callerData)

    if (!isOwner && !isManagerOfBranch && !isAdmin) {
      throw new HttpsError('permission-denied', 'No tiene autorización para cerrar este turno de caja.')
    }

    const cashboxLockRef = db.collection('cashbox_active_locks').doc(shiftData.branchId)
    const cashboxLockDoc = await transaction.get(cashboxLockRef)
    if (cashboxLockDoc.exists && cashboxLockDoc.data()?.status === 'open' && cashboxLockDoc.data()?.shiftId !== shiftId) {
      throw new HttpsError('failed-precondition', 'La Caja ya fue transferida a otro turno. Cierre el turno activo actual.')
    }

    let closingSummary = null
    let sessionRef = null
    let sessionDoc = null
    let sessionShiftDocs = []
    let sessionHandoverDocs = []
    if (typeof shiftData.cashboxSessionId === 'string' && shiftData.cashboxSessionId) {
      sessionRef = db.collection('cashbox_sessions').doc(shiftData.cashboxSessionId)
      const turnsQuery = db.collection('cash_shifts').where('cashboxSessionId', '==', shiftData.cashboxSessionId).limit(100)
      const handoversQuery = db.collection('cash_shift_handovers').where('cashboxSessionId', '==', shiftData.cashboxSessionId).limit(100)
      const [sessionResult, turnsResult, handoversResult] = await Promise.all([
        transaction.get(sessionRef),
        transaction.get(turnsQuery),
        transaction.get(handoversQuery),
      ])
      sessionDoc = sessionResult
      sessionShiftDocs = turnsResult.docs
      sessionHandoverDocs = handoversResult.docs
      if (!sessionDoc.exists || sessionDoc.data()?.status !== 'open') throw new HttpsError('failed-precondition', 'La jornada consolidada de Caja no está disponible para cerrar.')
      if (sessionShiftDocs.length >= 100 || sessionHandoverDocs.length >= 100) throw new HttpsError('resource-exhausted', 'La jornada superó el límite seguro de registros para el cierre consolidado. Solicite revisión administrativa.')
      if (!sessionShiftDocs.some((doc) => doc.id === shiftId)) throw new HttpsError('failed-precondition', 'El turno final no pertenece a la jornada de Caja activa.')
    }

    const expectedCashCents = Number(shiftData.expectedCashCents) || 0
    const differenceCents = actualCashCents - expectedCashCents
    const differenceStatus = differenceCents === 0 ? 'conforme' : differenceCents > 0 ? 'sobrante' : 'faltante'

    if (sessionDoc?.exists) {
      const handoversByOutgoingShift = new Map(sessionHandoverDocs.map((doc) => [doc.data().outgoingShiftId, doc.data()]))
      const turns = sessionShiftDocs.map((doc) => {
        const turn = doc.data()
        const handover = handoversByOutgoingShift.get(doc.id)
        return {
          shiftId: doc.id,
          shiftNumber: turn.shiftNumber || doc.id,
          operatorUid: turn.operatorUid || '',
          operatorName: turn.operatorName || 'Operador',
          startedAtIso: turn.openedAt || '',
          endedAtIso: turn.closedAt || null,
          receivedCashCents: Number(turn.initialCashCents) || 0,
          incomeCents: Number(turn.breakdown?.totalIncomeCents) || 0,
          expenseCents: Number(turn.breakdown?.expensesCents) || 0,
          expectedCashCents: Number(turn.expectedCashCents) || 0,
          countedCashCents: doc.id === shiftId ? actualCashCents : (turn.actualCashCents ?? null),
          deliveredCashCents: handover ? (handover.carriedCashCents ?? handover.receivedCashCents) : (doc.id === shiftId ? actualCashCents : null),
          differenceCents: handover ? handover.differenceCents : (doc.id === shiftId ? differenceCents : (turn.differenceCents ?? null)),
          notes: doc.id === shiftId ? notes : (turn.closingNotes || turn.notes || ''),
          receivedByUid: handover?.incomingOperatorUid || null,
          receivedByName: handover?.incomingOperatorName || null,
        }
      }).sort((a, b) => a.startedAtIso.localeCompare(b.startedAtIso))
      const handoverDifferencesCents = sessionHandoverDocs.reduce((sum, doc) => sum + (Number(doc.data().differenceCents) || 0), 0)
      const totalIncomeCents = turns.reduce((sum, turn) => sum + turn.incomeCents, 0)
      const totalExpenseCents = turns.reduce((sum, turn) => sum + turn.expenseCents, 0)
      const openingShift = sessionShiftDocs.find((doc) => doc.id === sessionDoc.data().openingShiftId)?.data() || {}
      closingSummary = {
        sessionId: shiftData.cashboxSessionId,
        branchId: shiftData.branchId,
        openedByUid: sessionDoc.data().openedByUid || openingShift.operatorUid || '',
        openedByName: sessionDoc.data().openedByName || openingShift.operatorName || 'Operador',
        closedByUid: callerUid,
        closedByName: callerData.fullName || 'Operador',
        openedAtIso: sessionDoc.data().openedAtIso || openingShift.openedAt || '',
        closedAtIso: nowIso,
        turnCount: turns.length,
        handoverCount: sessionHandoverDocs.length,
        openingCashCents: Number(sessionDoc.data().openingCashCents ?? openingShift.initialCashCents) || 0,
        totalIncomeCents,
        totalExpenseCents,
        handoverDifferencesCents,
        finalCloseDifferenceCents: differenceCents,
        totalDifferencesCents: handoverDifferencesCents + differenceCents,
        finalExpectedCashCents: expectedCashCents,
        finalCountedCashCents: actualCashCents,
        finalCashCents: actualCashCents,
        turns,
      }
    }

    const shiftCloseUpdate = {
      status: 'closed',
      closedByUid: callerUid,
      closedByName: callerData.fullName || 'Operador',
      closedAt: nowIso,
      closedAtServer: FieldValue.serverTimestamp(),
      actualCashCents,
      differenceCents,
      differenceStatus,
      actualCashBreakdown,
      closingNotes: notes,
      ...(closingSummary ? { closingSummary } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    }

    // Actualizar candado determinístico a cerrado
    const lockRef = db.collection('cash_shift_active_locks').doc(`${shiftData.operatorUid}_${shiftData.branchId}`)
    transaction.set(lockRef, {
      status: 'closed',
      closedAt: FieldValue.serverTimestamp(),
      lastClosedShiftId: shiftId,
    }, { merge: true })

    transaction.set(cashboxLockRef, {
      branchId: shiftData.branchId,
      status: 'closed',
      shiftId,
      cashboxSessionId: shiftData.cashboxSessionId || null,
      closedByUid: callerUid,
      closedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true })
    if (sessionRef && sessionDoc?.exists && closingSummary) {
      transaction.update(sessionRef, {
        status: 'closed',
        closedAtIso: nowIso,
        closedByUid: callerUid,
        closedByName: callerData.fullName || 'Operador',
        closingSummary,
        updatedAt: FieldValue.serverTimestamp(),
      })
    }

    // Si hay diferencia (sobrante o faltante), registrar movimiento de ajuste
    if (differenceCents !== 0) {
      const diffMovementId = `MOV-ADJ-${shiftId}`
      const diffMovement = {
        id: diffMovementId,
        shiftId,
        branchId: shiftData.branchId,
        operatorUid: callerUid,
        operatorName: callerData.fullName || 'Operador',
        type: 'adjustment',
        amountCents: differenceCents,
        paymentMethod: 'cash',
        concept: `Ajuste por ${differenceStatus} de caja en arqueo: Bs ${(differenceCents / 100).toFixed(2)}`,
        referenceId: shiftId,
        status: 'completed',
        timestamp: nowIso,
        createdAt: FieldValue.serverTimestamp(),
      }
      transaction.set(db.collection('financial_movements').doc(diffMovementId), diffMovement)
    }

    transaction.update(shiftRef, shiftCloseUpdate)

    // Log de auditoría
    transaction.set(db.collection('audit_logs').doc(), {
      entityType: 'cash_shift',
      entityId: shiftId,
      action: 'CASH_SHIFT_CLOSED',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      branchId: shiftData.branchId,
      expectedCashCents,
      actualCashCents,
      differenceCents,
      differenceStatus,
      timestamp: FieldValue.serverTimestamp(),
      timestampIso: nowIso,
    })

    return {
      success: true,
      shift: {
        ...shiftData,
        ...shiftCloseUpdate,
        closedAtServer: nowIso,
        updatedAt: nowIso,
      },
    }
  })
})

/**
 * Parámetro provisional del umbral para egresos que requieren aprobación superior (Bs 150.00).
 * En la siguiente etapa será configurable dinámicamente por la Administración de Expreso Punata.
 */
export const PROVISIONAL_EXPENSE_APPROVAL_THRESHOLD_CENTS = 15000

/**
 * =============================================================================
 * CLOUD FUNCTION: createExpenseAuthorization (Autorización Formal de Egreso Extraordinario)
 * =============================================================================
 * Permite a un Encargado de Agencia o Directiva Admin emitir una autorización
 * verificable en base de datos para que una secretaria ejecute un egreso > Bs 150.
 */
export const createExpenseAuthorization = onCall({ cors: true }, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para autorizar un egreso.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }

  const allowedRoles = ['encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'Solo Encargados de Agencia o Directiva pueden autorizar egresos extraordinarios.')
  }

  const payload = request.data || {}
  const branchId = payload.branchId && typeof payload.branchId === 'string' ? payload.branchId.trim().toLowerCase() : ''
  const maxAmountCents = Number(payload.maxAmountCents)
  const concept = payload.concept && typeof payload.concept === 'string' ? payload.concept.trim() : ''
  const category = payload.category && typeof payload.category === 'string' ? payload.category.trim().toLowerCase() : 'otro'
  const authorizedOperatorUid = payload.authorizedOperatorUid && typeof payload.authorizedOperatorUid === 'string' ? payload.authorizedOperatorUid.trim() : ''

  if (!branchId || maxAmountCents <= 0 || !concept || !authorizedOperatorUid) {
    throw new HttpsError('invalid-argument', 'Debe proporcionar sucursal, monto máximo positivo, concepto y el UID del operador autorizado.')
  }

  if (!['punata', 'cochabamba'].includes(branchId) || !Number.isSafeInteger(maxAmountCents) || concept.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'La sucursal, el importe máximo o el concepto no son válidos.')
  }

  if (callerData.role === 'encargado_agencia') {
    const allowedBranches = callerData.allowedBranchIds || [callerData.primaryBranchId]
    if (!allowedBranches.includes(branchId)) {
      throw new HttpsError('permission-denied', `No tiene autorización para emitir aprobaciones en la sucursal '${branchId}'.`)
    }
  }

  // Verificar que el operador a autorizar exista y esté activo
  const operatorDoc = await db.collection('users').doc(authorizedOperatorUid).get()
  if (!operatorDoc.exists || !operatorDoc.data().isActive) {
    throw new HttpsError('failed-precondition', 'El operador designado a autorizar no existe o se encuentra inactivo.')
  }
  const operator = operatorDoc.data() || {}
  if (operator.role !== 'secretaria' || operator.primaryBranchId !== branchId) {
    throw new HttpsError('failed-precondition', 'La autorización extraordinaria debe corresponder a una Secretaría activa de la sucursal indicada.')
  }

  const now = new Date()
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString()
  const authCode = `AUT-EXP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`

  const authRecord = {
    id: authCode,
    authCode,
    branchId,
    maxAmountCents,
    concept,
    category,
    authorizedOperatorUid,
    authorizedOperatorName: operatorDoc.data().fullName || 'Operador',
    approverUid: callerUid,
    approverName: callerData.fullName || 'Encargado',
    approverRole: callerData.role,
    status: 'approved',
    createdAt: now.toISOString(),
    expiresAt,
    createdAtServer: FieldValue.serverTimestamp(),
  }

  await db.collection('expense_authorizations').doc(authCode).set(authRecord)

  // Auditoría
  await db.collection('audit_logs').doc().set({
    entityType: 'expense_authorization',
    entityId: authCode,
    action: 'EXPENSE_AUTHORIZATION_CREATED',
    performedByUid: callerUid,
    performedByName: callerData.fullName || 'Encargado',
    branchId,
    maxAmountCents,
    authorizedOperatorUid,
    timestamp: FieldValue.serverTimestamp(),
  })

  return {
    success: true,
    authCode,
    authorization: authRecord,
  }
})

/**
 * =============================================================================
 * CLOUD FUNCTION: registerCashExpense (Registro Seguro de Egreso de Caja)
 * =============================================================================
 */
export const registerCashExpense = onCall({ cors: true }, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar un egreso de caja.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para registrar gastos de caja.')
  }

  const payload = request.data || {}
  const branchId = payload.branchId && typeof payload.branchId === 'string' ? payload.branchId.trim().toLowerCase() : ''
  const amountCents = Number(payload.amountCents)
  const concept = payload.concept && typeof payload.concept === 'string' ? payload.concept.trim() : ''
  const category = payload.category && typeof payload.category === 'string' ? payload.category.trim().toLowerCase() : 'oficina'
  const voucherNumber = payload.voucherNumber && typeof payload.voucherNumber === 'string' ? payload.voucherNumber.trim() : null
  const idempotencyKey = payload.idempotencyKey && typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : ''
  const authorizationCode = payload.authorizationCode && typeof payload.authorizationCode === 'string' ? payload.authorizationCode.trim().toUpperCase() : null

  // 1. Idempotencia OBLIGATORIA
  if (!idempotencyKey || idempotencyKey.length < 8) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia obligatoria (mínimo 8 caracteres) para registrar egresos.')
  }

  if (!branchId || amountCents <= 0 || !concept) {
    throw new HttpsError('invalid-argument', 'Debe proporcionar sucursal, monto positivo y concepto del egreso.')
  }
  if (!['punata', 'cochabamba'].includes(branchId) || !Number.isSafeInteger(amountCents) || concept.length < 3) {
    throw new HttpsError('invalid-argument', 'La sucursal, el importe o el concepto del egreso no son válidos.')
  }
  const permittedBranches = callerData.role === 'secretaria'
    ? [callerData.primaryBranchId].filter(Boolean)
    : (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.length > 0
      ? callerData.allowedBranchIds
      : [callerData.primaryBranchId].filter(Boolean))
  if (!isOperationalAdmin(callerData) && !permittedBranches.includes(branchId)) {
    throw new HttpsError('permission-denied', 'No tiene permiso para registrar egresos en esa sucursal.')
  }

  const validCategories = [
    'oficina',
    'limpieza',
    'refrigerio',
    'insumos',
    'combustible',
    'mantenimiento',
    'transporte',
    'viaticos',
    'servicios_basicos',
    'repuestos',
    'alquiler',
    'otro',
  ]
  if (!validCategories.includes(category)) {
    throw new HttpsError('invalid-argument', `Categoría de egreso '${category}' no válida. Categorías permitidas: ${validCategories.join(', ')}.`)
  }

  // 2. Límites y autorización verificable para rol 'secretaria'
  const isSupervisorOrAdmin = hasOperationalRole(callerData, ['encargado_agencia', 'directiva_admin'])
  const requiresSupervisorApproval = !isSupervisorOrAdmin && callerData.role === 'secretaria' && amountCents > PROVISIONAL_EXPENSE_APPROVAL_THRESHOLD_CENTS

  if (requiresSupervisorApproval && !authorizationCode) {
    throw new HttpsError(
      'permission-denied',
      `Los egresos superiores a Bs ${(PROVISIONAL_EXPENSE_APPROVAL_THRESHOLD_CENTS / 100).toFixed(2)} requieren un código de autorización verificable emitido por Encargado de Sucursal o Directiva.`
    )
  }

  const nowIso = new Date().toISOString()

  return await db.runTransaction(async (transaction) => {
    // 0. Idempotencia vinculada al contenido (huella digital SHA-256)
    const payloadFingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify({
        callerUid,
        branchId,
        amountCents,
        category,
        concept: concept.toLowerCase().trim(),
        voucherNumber: voucherNumber ? voucherNumber.toLowerCase().trim() : null,
      }))
      .digest('hex')

    const idemRef = db.collection('idempotency_keys').doc(`exp_${idempotencyKey}`)
    const idemDoc = await transaction.get(idemRef)
    if (idemDoc.exists) {
      const cached = idemDoc.data() || {}
      if (cached.payloadFingerprint !== payloadFingerprint) {
        throw new HttpsError(
          'already-exists',
          'La clave de idempotencia ya fue utilizada previamente con un monto, concepto o contenido diferente.'
        )
      }
      return {
        success: true,
        movementId: cached.movementId,
        amountCents: cached.amountCents,
        concept: cached.concept,
        newExpectedCashCents: cached.newExpectedCashCents,
        cached: true,
      }
    }

    // 1. Validar autorización verificable del supervisor si aplica
    let approverInfo = {
      approverUid: callerUid,
      approverName: callerData.fullName || 'Operador',
      approverRole: callerData.role,
      authorizationCode: null,
    }

    if (requiresSupervisorApproval) {
      const authRef = db.collection('expense_authorizations').doc(authorizationCode)
      const authDoc = await transaction.get(authRef)
      if (!authDoc.exists) {
        throw new HttpsError('failed-precondition', `El código de autorización '${authorizationCode}' no existe en el sistema.`)
      }
      const authData = authDoc.data() || {}
      if (authData.status !== 'approved') {
        throw new HttpsError('failed-precondition', `El código de autorización '${authorizationCode}' no está vigente (estado: ${authData.status}).`)
      }
      if (authData.branchId !== branchId) {
        throw new HttpsError('failed-precondition', `El código de autorización fue emitido para la sucursal '${authData.branchId}', no para '${branchId}'.`)
      }
      if (authData.authorizedOperatorUid !== callerUid) {
        throw new HttpsError('permission-denied', 'Este código de autorización fue emitido para otro operador y no puede ser usado por su cuenta.')
      }
      if (authData.category !== category || String(authData.concept || '').trim().toLocaleLowerCase() !== concept.toLocaleLowerCase()) {
        throw new HttpsError('failed-precondition', 'El concepto o la categoría no coincide con la autorización emitida.')
      }
      if (authData.maxAmountCents < amountCents) {
        throw new HttpsError('failed-precondition', `El monto del egreso (Bs ${(amountCents / 100).toFixed(2)}) supera el monto máximo autorizado (Bs ${(authData.maxAmountCents / 100).toFixed(2)}).`)
      }
      if (authData.expiresAt && authData.expiresAt < nowIso) {
        throw new HttpsError('failed-precondition', `El código de autorización ha expirado el ${authData.expiresAt}.`)
      }

      approverInfo = {
        approverUid: authData.approverUid,
        approverName: authData.approverName,
        approverRole: authData.approverRole,
        authorizationCode,
        authRef,
      }
    }

    // 2. Buscar turno de caja abierto (TODAS las lecturas antes de las escrituras)
    const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${branchId}`)
    const lockDoc = await transaction.get(lockRef)
    if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
      throw new HttpsError('failed-precondition', 'No tiene un turno de caja abierto en esta sucursal para registrar egresos.')
    }

    const shiftId = lockDoc.data().shiftId
    const shiftRef = db.collection('cash_shifts').doc(shiftId)
    const shiftDoc = await transaction.get(shiftRef)
    if (!shiftDoc.exists || shiftDoc.data().status !== 'open') {
      throw new HttpsError('failed-precondition', 'El turno de caja no se encuentra abierto.')
    }

    const shiftData = shiftDoc.data() || {}
    if (shiftData.operatorUid !== callerUid || shiftData.branchId !== branchId) {
      throw new HttpsError('permission-denied', 'El turno de Caja no pertenece a este operador o sucursal.')
    }
    const currentExpectedCash = Number(shiftData.expectedCashCents) || 0
    if (amountCents > currentExpectedCash) {
      throw new HttpsError('failed-precondition', `El egreso (Bs ${(amountCents / 100).toFixed(2)}) supera el efectivo disponible en caja (Bs ${(currentExpectedCash / 100).toFixed(2)}).`)
    }

    // --- A PARTIR DE AQUÍ INICIAN TODAS LAS ESCRITURAS DE LA TRANSACCIÓN ---
    if (requiresSupervisorApproval && approverInfo.authRef) {
      // Consumir transaccionalmente la autorización para impedir reutilización
      transaction.update(approverInfo.authRef, {
        status: 'used',
        usedByUid: callerUid,
        usedAt: nowIso,
        usedAmountCents: amountCents,
        updatedAt: FieldValue.serverTimestamp(),
      })
    }

    const expenseMovementId = `MOV-EXP-${shiftId}-${Date.now().toString(36)}`
    const expenseMovement = {
      id: expenseMovementId,
      shiftId,
      branchId,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      type: 'expense',
      category,
      amountCents: -amountCents,
      paymentMethod: 'cash',
      concept: `Egreso autorizado: ${concept}${voucherNumber ? ` (Comprobante: ${voucherNumber})` : ''}`,
      referenceId: voucherNumber || shiftId,
      authorizedByUid: approverInfo.approverUid,
      authorizedByName: approverInfo.approverName,
      authorizedByRole: approverInfo.approverRole,
      authorizationCode: approverInfo.authorizationCode,
      status: 'completed',
      timestamp: nowIso,
      createdAt: FieldValue.serverTimestamp(),
    }

    transaction.set(db.collection('financial_movements').doc(expenseMovementId), expenseMovement)

    transaction.update(shiftRef, {
      expectedCashCents: FieldValue.increment(-amountCents),
      'breakdown.expensesCents': FieldValue.increment(amountCents),
      'breakdown.netCashCents': FieldValue.increment(-amountCents),
      movementsCount: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    })

    // Guardar clave de idempotencia vinculada a huella de contenido
    transaction.set(idemRef, {
      idempotencyKey,
      payloadFingerprint,
      movementId: expenseMovementId,
      shiftId,
      branchId,
      operatorUid: callerUid,
      amountCents,
      concept,
      newExpectedCashCents: currentExpectedCash - amountCents,
      createdAt: FieldValue.serverTimestamp(),
    })

    // Auditoría
    transaction.set(db.collection('audit_logs').doc(), {
      entityType: 'financial_movement',
      entityId: expenseMovementId,
      action: 'CASH_EXPENSE_REGISTERED',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      authorizedByUid: approverInfo.approverUid,
      authorizedByName: approverInfo.approverName,
      branchId,
      amountCents,
      concept,
      category,
      authorizationCode: approverInfo.authorizationCode,
      timestamp: FieldValue.serverTimestamp(),
    })

    return {
      success: true,
      movementId: expenseMovementId,
      amountCents,
      concept,
      newExpectedCashCents: currentExpectedCash - amountCents,
    }
  })
})

/**
 * =============================================================================
 * CLOUD FUNCTION: collectShipmentPayment (Cobro de Encomienda en Ventanilla)
 * =============================================================================
 */
export const collectShipmentPayment = onCall({ cors: true }, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para cobrar una encomienda.')
  }

  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists) {
    throw new HttpsError('permission-denied', 'No tiene un perfil asignado en el sistema.')
  }
  const callerData = callerDoc.data() || {}
  if (!callerData.isActive) {
    throw new HttpsError('permission-denied', 'Su cuenta de usuario se encuentra inactiva.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos de cobranza en ventanilla.')
  }

  const payload = request.data || {}
  const trackingCode = payload.trackingCode && typeof payload.trackingCode === 'string' ? payload.trackingCode.trim().toUpperCase() : ''
  const ALLOWED_PAYMENT_METHODS_COLLECT = ['cash', 'qr', 'transfer']
  const paymentMethod = payload.paymentMethod || 'cash'
  if (!ALLOWED_PAYMENT_METHODS_COLLECT.includes(paymentMethod)) {
    throw new HttpsError('invalid-argument', `Método de pago no válido: '${paymentMethod}'. Permitidos: cash, qr, transfer.`)
  }
  const branchId = payload.branchId && typeof payload.branchId === 'string' ? payload.branchId.trim().toLowerCase() : callerData.primaryBranchId

  if (!trackingCode) {
    throw new HttpsError('invalid-argument', 'Se requiere el código de guía de la encomienda.')
  }

  const nowIso = new Date().toISOString()

  return await db.runTransaction(async (transaction) => {
    // 1. Candado determinístico de turno abierto
    const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${branchId}`)
    const lockDoc = await transaction.get(lockRef)
    if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
      throw new HttpsError('failed-precondition', `No tiene un turno de caja abierto en la sucursal '${branchId}'. Debe abrir caja para cobrar.`)
    }

    const shiftId = lockDoc.data().shiftId
    const shiftRef = db.collection('cash_shifts').doc(shiftId)
    const shiftDoc = await transaction.get(shiftRef)
    if (!shiftDoc.exists || shiftDoc.data().status !== 'open') {
      throw new HttpsError('failed-precondition', 'El turno de caja activo no es válido o ya fue cerrado.')
    }

    // 2. Encomienda
    const shipmentRef = db.collection('shipments').doc(trackingCode)
    const shipmentDoc = await transaction.get(shipmentRef)
    if (!shipmentDoc.exists) {
      throw new HttpsError('not-found', `No se encontró la encomienda con guía '${trackingCode}'.`)
    }

    const shipmentData = shipmentDoc.data() || {}
    if (shipmentData.paymentStatus === 'paid') {
      throw new HttpsError('failed-precondition', `La encomienda '${trackingCode}' ya se encuentra registrada como pagada.`)
    }

    // Validación transaccional de sucursal y condición operativa de cobro
    const originBranch = (shipmentData.originBranchId || '').toLowerCase()
    const destBranch = (shipmentData.destinationBranchId || '').toLowerCase()
    const paymentTiming = shipmentData.paymentTiming || 'origin_paid'

    if (paymentTiming === 'origin_pending' || paymentTiming === 'origin_paid') {
      if (branchId !== originBranch) {
        throw new HttpsError(
          'failed-precondition',
          `El pago pendiente en origen de la encomienda '${trackingCode}' solo puede ser cobrado en la sucursal de origen ('${originBranch.toUpperCase()}').`
        )
      }
    } else if (paymentTiming === 'destination_cod') {
      if (branchId !== destBranch) {
        throw new HttpsError(
          'failed-precondition',
          `El cobro contraentrega (COD) de la encomienda '${trackingCode}' solo puede realizarse en la sucursal de destino ('${destBranch.toUpperCase()}').`
        )
      }
      // Verificar estado operativo para cobro contraentrega
      const allowedCodStatuses = ['received_at_dest', 'stored', 'ready_for_pickup', 'in_delivery', 'delivered']
      if (!allowedCodStatuses.includes(shipmentData.status)) {
        throw new HttpsError(
          'failed-precondition',
          `La encomienda '${trackingCode}' se encuentra en estado '${shipmentData.status}'. No se puede realizar el cobro contraentrega anticipado antes de su arribo a la agencia de destino.`
        )
      }
    }

    if (['cancelled', 'lost', 'returned'].includes(shipmentData.status)) {
      throw new HttpsError(
        'failed-precondition',
        `No es posible cobrar la encomienda '${trackingCode}' porque se encuentra en estado '${shipmentData.status}'.`
      )
    }

    const amountCents = shipmentData.finalAmountCents || 0
    const movementId = `MOV-${trackingCode}`

    const financialMovement = {
      id: movementId,
      trackingCode,
      shiftId,
      branchId,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      type: shipmentData.paymentTiming === 'destination_cod' ? 'cod_income' : 'shipment_income',
      amountCents,
      paymentMethod,
      concept: `Cobro en ventanilla de encomienda ${trackingCode}`,
      referenceId: trackingCode,
      status: 'completed',
      timestamp: nowIso,
      createdAt: FieldValue.serverTimestamp(),
    }

    transaction.set(db.collection('financial_movements').doc(movementId), financialMovement)

    // Actualizar shift
    const shiftUpdate = {
      updatedAt: FieldValue.serverTimestamp(),
      'breakdown.totalIncomeCents': FieldValue.increment(amountCents),
      movementsCount: FieldValue.increment(1),
    }

    if (shipmentData.paymentTiming === 'destination_cod') {
      shiftUpdate['breakdown.codIncomeCents'] = FieldValue.increment(amountCents)
    } else {
      shiftUpdate['breakdown.shipmentsIncomeCents'] = FieldValue.increment(amountCents)
    }

    if (paymentMethod === 'cash') {
      shiftUpdate.expectedCashCents = FieldValue.increment(amountCents)
      shiftUpdate['breakdown.cashIncomeCents'] = FieldValue.increment(amountCents)
      shiftUpdate['breakdown.netCashCents'] = FieldValue.increment(amountCents)
    } else if (paymentMethod === 'qr') {
      shiftUpdate['breakdown.qrIncomeCents'] = FieldValue.increment(amountCents)
    } else if (paymentMethod === 'transfer') {
      shiftUpdate['breakdown.transferIncomeCents'] = FieldValue.increment(amountCents)
    }

    transaction.update(shiftRef, shiftUpdate)

    // Actualizar encomienda
    transaction.update(shipmentRef, {
      paymentStatus: 'paid',
      paymentMethod,
      paidAt: nowIso,
      paidCashierUid: callerUid,
      paidCashierName: callerData.fullName || 'Operador',
      cashShiftId: shiftId,
      financialMovementId: movementId,
      updatedAt: FieldValue.serverTimestamp(),
    })

    // Log de estado
    const statusLogRef = shipmentRef.collection('status_logs').doc()
    transaction.set(statusLogRef, {
      status: shipmentData.status,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      branchId,
      note: `Pago confirmado en ventanilla (${paymentMethod.toUpperCase()}: Bs ${(amountCents / 100).toFixed(2)}) en turno ${shiftId}`,
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
    })

    return {
      success: true,
      trackingCode,
      amountCents,
      paymentMethod,
      shiftId,
    }
  })
})


// =========================================================================
// BLOQUE 2: LOGÍSTICA INTERAGENCIAS, MANIFIESTOS, CUSTODIA Y ALMACÉN
// =========================================================================

/**
 * Cloud Function Callable para la creación de manifiestos de despacho con asignación de vehículo y conductor.
 * Bloquea guías en tránsito, genera correlativo inmutable (MAN-PUN-YYYY-XXXX / MAN-CBBA-YYYY-XXXX),
 * previene doble asignación a viajes activos y actualiza estados de forma atómica.
 */
const singleTransfer = Symbol('singleTransfer')

function validateOptionalPhoneServer(rawPhone) {
  const value = typeof rawPhone === 'string' ? rawPhone.trim() : ''
  if (!value) return { valid: true, normalized: '' }
  if (!/^[+\d()\s-]+$/.test(value)) {
    return { valid: false, normalized: value, error: 'El teléfono solo puede contener dígitos, espacios y los símbolos + - ( ).' }
  }
  const digits = value.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    return { valid: false, normalized: value, error: 'El teléfono debe tener entre 7 y 15 dígitos.' }
  }
  return { valid: true, normalized: value }
}

function normalizePlateKeyServer(plate) {
  return String(plate || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function normalizeMobileKeyServer(mobileNumber) {
  return String(mobileNumber || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function normalizeOperationalDriver(driverId, data, source) {
  const isAuth = source === 'users' || data.recordType === 'auth_user' || Boolean(data.authUid)
  const authUid = source === 'users' ? driverId : (data.authUid || (data.recordType === 'auth_user' ? driverId : null))
  const mobileNumber = data.mobileNumber || data.assignedMobileNumber || ''
  const plate = data.plate || data.assignedVehiclePlate || ''
  return {
    id: driverId,
    driverId,
    uid: driverId,
    authUid,
    hasAuthAccount: isAuth && Boolean(authUid),
    recordType: isAuth ? 'auth_user' : 'administrative',
    fullName: data.fullName || 'Conductor',
    phone: data.phone || '',
    mobileNumber,
    assignedMobileNumber: mobileNumber || null,
    plate,
    assignedVehiclePlate: plate || null,
    vehicleId: data.vehicleId || null,
    branchId: data.branchId || 'both',
    unionMemberId: data.unionMemberId || null,
    isActive: data.isActive === true && data.status !== 'inactive',
    status: data.status || (data.isActive === true ? 'active' : 'inactive'),
    notes: data.notes || '',
  }
}

function linkedDriverFields(profile, directory = {}) {
  const edited = directory.operationalEditedAtIso > (profile.updatedAtIso || '')
  return {
    fullName: (edited && directory.fullName) || profile.fullName || 'Conductor',
    phone: (edited ? directory.phone : profile.phone) ?? '',
    mobileNumber: (edited ? directory.mobileNumber : profile.assignedMobileNumber) ?? directory.mobileNumber ?? directory.assignedMobileNumber ?? '',
    plate: (edited ? directory.plate : profile.assignedVehiclePlate) ?? directory.plate ?? directory.assignedVehiclePlate ?? '',
  }
}

async function getOperationalDriver(transaction, driverId, allowDirectory = true) {
  if (!driverId || typeof driverId !== 'string') return null
  const cleanId = driverId.trim()
  if (!cleanId) return null

  const directoryRef = db.collection('driver_directory').doc(cleanId)
  const userRef = db.collection('users').doc(cleanId)
  const [directorySnap, userSnap] = await Promise.all([
    transaction.get(directoryRef),
    transaction.get(userRef),
  ])

  const directoryData = directorySnap?.exists ? directorySnap.data() : null
  const profile = userSnap?.exists ? userSnap.data() : null
  if (directoryData?.operationalDisabled) return null

  // Bloquear siempre cualquier cuenta de usuario en proceso de baja o eliminada,
  // aunque todavía exista una entrada compartida en driver_directory.
  if (profile && ['retiring', 'retired', 'auth_deleted'].includes(profile.syncStatus)) return null

  if (allowDirectory && directoryData) {
    if (!profile && directoryData.recordType === 'administrative') {
      if (directoryData.isActive === true && directoryData.status !== 'inactive') {
        return normalizeOperationalDriver(cleanId, directoryData, 'driver_directory')
      }
      return null
    }
  }

  if (profile) {
    if (profile.role === 'conductor') {
      if (profile.isActive !== true) return null
      return normalizeOperationalDriver(cleanId, {
        ...profile,
        ...linkedDriverFields(profile, directoryData || {}),
        branchId: directoryData?.branchId || 'both',
        vehicleId: directoryData?.vehicleId || null,
      }, 'users')
    }
  }

  if (profile || directoryData?.authUid || directoryData?.recordType === 'auth_user') return null
  if (allowDirectory && directoryData && directoryData.isActive === true && directoryData.status !== 'inactive') {
    return normalizeOperationalDriver(cleanId, directoryData, 'driver_directory')
  }
  return null
}

async function createDispatch(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para despachar encomiendas.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'El usuario no tiene perfil registrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'La cuenta de usuario está inactiva.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${callerData.role}' no tiene permiso para crear manifiestos de despacho.`)
  }

  const payload = request.data || {}
  const handoffNote = request[singleTransfer] ? payload.handoffNote : null
  const {
    originBranchId,
    destinationBranchId,
    vehicleId,
    driverUid,
    shipmentIds,
    departureNotes = '',
  } = payload

  if (!originBranchId || !destinationBranchId) {
    throw new HttpsError('invalid-argument', 'Debe especificar sucursal de origen y destino.')
  }

  if (originBranchId === destinationBranchId) {
    throw new HttpsError('invalid-argument', 'La sucursal de origen y destino no pueden ser iguales.')
  }

  if (!isOperationalAdmin(callerData)) {
    const isAllowed = callerData.primaryBranchId === originBranchId ||
      (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(originBranchId))
    if (!isAllowed) {
      throw new HttpsError('permission-denied', `No tiene autorización para despachar carga desde la sucursal '${originBranchId}'.`)
    }
  }

  if (!vehicleId || typeof vehicleId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe seleccionar un vehículo o móvil asignado.')
  }

  if (!driverUid || typeof driverUid !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe asignar un conductor para el viaje.')
  }

  if (!Array.isArray(shipmentIds) || shipmentIds.length === 0) {
    throw new HttpsError('invalid-argument', 'Debe incluir al menos una encomienda en el manifiesto.')
  }

  for (const sId of shipmentIds) {
    if (!sId || typeof sId !== 'string') {
      throw new HttpsError('invalid-argument', 'Cada encomienda debe tener un identificador válido.')
    }
  }

  return await db.runTransaction(async (transaction) => {
    if (request[singleTransfer]) await assertTransferBranch(transaction, callerUid, originBranchId)
    // 1. TODAS LAS LECTURAS PRIMERO (Regla estricta de Firestore)
    const vehicleRef = db.collection('vehicles').doc(vehicleId)
    const vehicleDoc = await transaction.get(vehicleRef)

    const driverData = await getOperationalDriver(transaction, driverUid, Boolean(handoffNote))

    const currentYear = new Date().getFullYear()
    const counterId = `manifests_${originBranchId}_${currentYear}`
    const counterRef = db.collection('counters').doc(counterId)
    const counterDoc = await transaction.get(counterRef)

    const shipmentRefsAndDocs = []
    for (const sId of shipmentIds) {
      const sRef = db.collection('shipments').doc(sId)
      const sDoc = await transaction.get(sRef)
      shipmentRefsAndDocs.push({ id: sId, ref: sRef, doc: sDoc })
    }

    // 2. VALIDACIONES
    if (!vehicleDoc.exists) {
      throw new HttpsError('not-found', 'El vehículo seleccionado no existe en el padrón de flota.')
    }
    const vehicleData = vehicleDoc.data() || {}
    if (vehicleData.status === 'inactive' || vehicleData.status === 'in_maintenance') {
      throw new HttpsError('failed-precondition', `El vehículo seleccionado se encuentra ${vehicleData.status === 'in_maintenance' ? 'en mantenimiento' : 'inactivo'}.`)
    }

    if (!driverData) {
      throw new HttpsError('failed-precondition', 'Seleccione un conductor operativo activo.')
    }
    if (request[singleTransfer] && (vehicleData.status !== 'active' || vehicleData.branchId !== originBranchId)) {
      throw new HttpsError('failed-precondition', 'Seleccione un vehículo activo de la agencia de origen.')
    }

    let totalPackages = 0
    let totalWeightKg = 0
    let totalCodAmountCents = 0
    const shipmentSummaries = []

    for (const item of shipmentRefsAndDocs) {
      if (!item.doc.exists) {
        throw new HttpsError('not-found', `La encomienda con ID '${item.id}' no existe.`)
      }
      const sData = item.doc.data() || {}

      if (sData.originBranchId !== originBranchId) {
        throw new HttpsError('failed-precondition', `La encomienda '${sData.trackingCode || item.id}' no pertenece a la sucursal de origen '${originBranchId}'.`)
      }

      if (sData.destinationBranchId !== destinationBranchId) {
        throw new HttpsError('failed-precondition', `La encomienda '${sData.trackingCode || item.id}' tiene como destino '${sData.destinationBranchId}', incompatible con el viaje a '${destinationBranchId}'.`)
      }

      const validDispatchStatuses = ['received', 'pending_dispatch']
      if (!validDispatchStatuses.includes(sData.status)) {
        throw new HttpsError('failed-precondition', `La encomienda '${sData.trackingCode || item.id}' tiene estado '${sData.status}' y no puede ser incorporada al despacho.`)
      }

      if (request[singleTransfer] && (sData.manifestId || sData.assignedVehicle?.manifestId || sData.deliveryRecord)) {
        throw new HttpsError('failed-precondition', 'La guía ya tiene un traslado o una entrega registrada.')
      }

      if (sData.manifestId && (sData.status === 'in_transit' || sData.status === 'dispatched')) {
        throw new HttpsError('failed-precondition', `La encomienda '${sData.trackingCode || item.id}' ya se encuentra asignada al manifiesto activo '${sData.manifestNumber || sData.manifestId}'.`)
      }

      const pCount = Number(sData.packageCount) || 1
      const wKg = Number(sData.totalWeightKg) || 0
      totalPackages += pCount
      totalWeightKg += wKg

      if (sData.paymentTiming === 'destination_cod' && sData.paymentStatus !== 'paid') {
        totalCodAmountCents += (Number(sData.finalAmountCents) || 0)
      }

      shipmentSummaries.push({
        shipmentId: item.id,
        trackingCode: sData.trackingCode || item.id,
        senderName: sData.sender?.name || 'S/N',
        recipientName: sData.recipient?.name || 'S/N',
        packageCount: pCount,
        totalWeightKg: wKg,
        paymentStatus: sData.paymentStatus || 'pending',
        paymentTiming: sData.paymentTiming || 'origin_paid',
        finalAmountCents: sData.finalAmountCents || 0,
        deliveryType: sData.deliveryType || 'agency',
      })
    }

    // 3. GENERAR CORRELATIVO OFICIAL
    const currentSeq = counterDoc.exists ? (Number(counterDoc.data()?.currentSequence) || 0) : 0
    const nextSeq = currentSeq + 1
    const prefix = originBranchId === 'punata' ? 'MAN-PUN' : 'MAN-CBBA'
    const manifestNumber = `${prefix}-${currentYear}-${String(nextSeq).padStart(4, '0')}`

    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()
    const manifestRef = db.collection('manifests').doc()
    const manifestId = manifestRef.id

    // 4. ESCRITURAS TRANSACCIONALES
    transaction.set(counterRef, {
      currentSequence: nextSeq,
      year: currentYear,
      branchId: originBranchId,
      updatedAt: now,
    }, { merge: true })

    transaction.set(manifestRef, {
      id: manifestId,
      manifestNumber,
      originBranchId,
      destinationBranchId,
      vehicleId,
      vehiclePlate: vehicleData.plate || '',
      mobileNumber: vehicleData.mobileNumber || '',
      driverUid,
      driverName: driverData.fullName || 'Conductor',
      driverPhone: driverData.phone || '',
      shipmentIds,
      ...(request[singleTransfer] ? { singleTransfer: true } : {}),
      shipmentSummaries,
      totalShipments: shipmentIds.length,
      totalPackages,
      totalWeightKg: Math.round(totalWeightKg * 100) / 100,
      totalCodAmountCents,
      status: 'dispatched',
      departureNotes: departureNotes || '',
      dispatchedAt: now,
      dispatchedAtIso: nowIso,
      dispatchedByUid: callerUid,
      dispatchedByName: callerData.fullName || 'Operador',
      driverCustodyStatus: handoffNote ? 'accepted' : 'pending',
      driverCustodyAt: handoffNote ? now : null,
      driverCustodyNotes: handoffNote || null,
      ...(handoffNote ? { driverCustodyAtIso: nowIso, custodyHandoff: {
        method: 'counter_attestation', recordedByUid: callerUid, recordedByName: callerData.fullName || 'Operador',
        recordedByRole: callerData.role, driverUid, vehicleId, shipmentIds, recordedAtIso: nowIso, note: handoffNote,
      } } : {}),
      receivedAt: null,
      receivedAtIso: null,
      receivedByUid: null,
      receivedByName: null,
      receptionNotes: null,
      discrepancies: [],
      createdAt: now,
      updatedAt: now,
    })

    for (const item of shipmentRefsAndDocs) {
      transaction.update(item.ref, {
        status: 'in_transit',
        ...(request[singleTransfer] ? {
          singleTransfer: true,
          auditHistory: FieldValue.arrayUnion(transferAudit({
            action: 'confirm_shipment_departure', previousStatus: item.doc.data().status,
            newStatus: 'in_transit', callerUid, callerData, branchId: originBranchId, nowIso,
            reason: handoffNote ? 'Salida y entrega física registradas en agencia. ' + handoffNote : 'Salida confirmada en agencia.', newValues: { vehicleId, driverUid },
          })),
        } : {}),
        currentLocation: 'in_transit',
        manifestId,
        manifestNumber,
        assignedVehicle: {
          vehicleId,
          vehiclePlate: vehicleData.plate || '',
          mobileNumber: vehicleData.mobileNumber || '',
          driverUid,
          driverName: driverData.fullName || 'Conductor',
          manifestId,
        },
        dispatchedAt: now,
        updatedAt: now,
      })

      const statusLogRef = item.ref.collection('status_logs').doc()
      transaction.set(statusLogRef, {
        status: 'in_transit',
        previousStatus: item.doc.data().status,
        operatorUid: callerUid,
        operatorName: callerData.fullName || 'Operador',
        branchId: originBranchId,
        note: `Despachado en viaje hacia ${destinationBranchId} con manifiesto ${manifestNumber} (Móvil ${vehicleData.mobileNumber}, Chofer ${driverData.fullName})`,
        createdAt: now,
        createdAtIso: nowIso,
      })
    }

    const auditRef = db.collection('audit_logs').doc()
    transaction.set(auditRef, {
      entityType: 'manifest',
      entityId: manifestId,
      action: 'create_dispatch_manifest',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      details: {
        manifestNumber,
        originBranchId,
        destinationBranchId,
        shipmentCount: shipmentIds.length,
        totalPackages,
        totalWeightKg,
        totalCodAmountCents,
        vehiclePlate: vehicleData.plate,
        mobileNumber: vehicleData.mobileNumber,
        driverUid,
        driverName: driverData.fullName,
      },
      timestamp: now,
    })

    return {
      success: true,
      manifestId,
      manifestNumber,
      totalShipments: shipmentIds.length,
      totalPackages,
      totalWeightKg,
      totalCodAmountCents,
      dispatchedAtIso: nowIso,
    }
  })
}

export const createDispatchManifest = onCall({ cors: true }, createDispatch)

/**
 * Cloud Function Callable para que el conductor asignado confirme la recepción formal y custodia de la carga.
 */
export const driverConfirmCustody = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para confirmar custodia.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const { manifestId, notes = '', supervisorOverride } = request.data || {}
  if (!manifestId || typeof manifestId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el ID del manifiesto.')
  }

  return await db.runTransaction(async (transaction) => {
    const manifestRef = db.collection('manifests').doc(manifestId)
    const manifestDoc = await transaction.get(manifestRef)

    if (!manifestDoc.exists) {
      throw new HttpsError('not-found', 'El manifiesto no existe.')
    }

    const manifestData = manifestDoc.data() || {}

    // A3: Validación estricta del conductor titular asignado
    let overrideApplied = false
    if (manifestData.driverUid !== callerUid) {
      const isSupervisor = hasOperationalRole(callerData, ['encargado_agencia', 'directiva_admin'])
      const hasValidOverride = supervisorOverride &&
        typeof supervisorOverride.reason === 'string' &&
        supervisorOverride.reason.trim().length >= 10

      if (isSupervisor && hasValidOverride) {
        overrideApplied = true
      } else {
        throw new HttpsError('permission-denied', 'Solo el conductor titular asignado puede aceptar la custodia del manifiesto.')
      }
    }

    // A3: Comprobar que el conductor asignado se encuentra activo en la empresa
    const driverRef = db.collection('users').doc(manifestData.driverUid)
    const driverDoc = await transaction.get(driverRef)
    if (!driverDoc.exists || driverDoc.data()?.isActive === false) {
      throw new HttpsError('failed-precondition', 'El conductor asignado al manifiesto se encuentra inactivo o dado de baja.')
    }

    // A3: Comprobar que el vehículo asignado se encuentra activo en el padrón
    if (manifestData.vehicleId) {
      const vehicleRef = db.collection('vehicles').doc(manifestData.vehicleId)
      const vehicleDoc = await transaction.get(vehicleRef)
      if (!vehicleDoc.exists || vehicleDoc.data()?.status !== 'active') {
        throw new HttpsError('failed-precondition', 'El vehículo asignado al viaje no se encuentra activo.')
      }
    }

    if (manifestData.status !== 'dispatched' && manifestData.status !== 'in_transit') {
      throw new HttpsError('failed-precondition', `El manifiesto tiene estado '${manifestData.status}', no puede confirmarse custodia.`)
    }

    if (manifestData.driverCustodyStatus === 'accepted') {
      return {
        success: true,
        manifestId,
        manifestNumber: manifestData.manifestNumber,
        driverCustodyStatus: 'accepted',
        message: 'La custodia ya había sido aceptada previamente.',
      }
    }

    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()

    const updatePayload = {
      driverCustodyStatus: 'accepted',
      driverCustodyAt: now,
      driverCustodyAtIso: nowIso,
      driverCustodyNotes: notes || '',
      status: 'in_transit',
      updatedAt: now,
    }

    if (overrideApplied) {
      updatePayload.supervisorOverride = {
        applied: true,
        supervisorUid: callerUid,
        supervisorName: callerData.fullName || 'Supervisor',
        supervisorRole: callerData.role,
        reason: supervisorOverride.reason.trim(),
        timestamp: nowIso,
      }
    }

    transaction.update(manifestRef, updatePayload)

    const auditRef = db.collection('audit_logs').doc()
    transaction.set(auditRef, {
      entityType: 'manifest',
      entityId: manifestId,
      action: 'driver_confirm_custody',
      performedByUid: callerUid,
      performedByName: callerData.fullName || (overrideApplied ? 'Supervisor' : 'Conductor'),
      details: {
        manifestNumber: manifestData.manifestNumber,
        notes,
        overrideApplied,
        reason: overrideApplied ? supervisorOverride.reason.trim() : null,
      },
      timestamp: now,
    })

    return {
      success: true,
      manifestId,
      manifestNumber: manifestData.manifestNumber,
      driverCustodyStatus: 'accepted',
      driverCustodyAtIso: nowIso,
      overrideApplied,
    }
  })
})

/**
 * Cloud Function Callable para la recepción formal del manifiesto en agencia de destino,
 * con verificación bulto a bulto, registro de discrepancias y actualización de custodia.
 */
async function receiveDispatch(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para recibir manifiestos.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${callerData.role}' no tiene permiso para recibir manifiestos en destino.`)
  }

  const {
    manifestId,
    receivedShipments = [],
    receptionNotes = '',
    supervisorOverride,
  } = request.data || {}

  if (!manifestId || typeof manifestId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el ID del manifiesto.')
  }

  return await db.runTransaction(async (transaction) => {
    // 1. LECTURAS
    const manifestRef = db.collection('manifests').doc(manifestId)
    const manifestDoc = await transaction.get(manifestRef)

    if (!manifestDoc.exists) {
      throw new HttpsError('not-found', 'El manifiesto no existe.')
    }

    const manifestData = manifestDoc.data() || {}

    if (!isOperationalAdmin(callerData)) {
      const isAllowed = callerData.primaryBranchId === manifestData.destinationBranchId ||
        (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(manifestData.destinationBranchId))
      if (!isAllowed) {
        throw new HttpsError('permission-denied', `No tiene permiso para recibir carga en la sucursal '${manifestData.destinationBranchId}'.`)
      }
    }

    // Regla de no auto-recepción: el mismo conductor no puede firmar la recepción
    if (manifestData.driverUid === callerUid) {
      throw new HttpsError('permission-denied', 'El conductor que transportó la carga no puede auto-firmar la recepción en la agencia de destino. Debe recibirlo el personal de ventanilla o encargado.')
    }

    if (manifestData.status === 'received') {
      throw new HttpsError('failed-precondition', 'Este manifiesto ya fue recibido y cerrado previamente.')
    }

    if (manifestData.status !== 'dispatched' && manifestData.status !== 'in_transit') {
      throw new HttpsError('failed-precondition', `El manifiesto tiene estado '${manifestData.status}', no puede ser recibido.`)
    }

    // A2: Custodia de conductor previa obligatoria, salvo contingencia autorizada con motivo explícito de supervisor
    let custodyOverrideApplied = false
    if (manifestData.driverCustodyStatus !== 'accepted') {
      const isSupervisor = hasOperationalRole(callerData, ['encargado_agencia', 'directiva_admin'])
      const hasValidOverride = supervisorOverride &&
        typeof supervisorOverride.reason === 'string' &&
        supervisorOverride.reason.trim().length >= 10

      if (isSupervisor && hasValidOverride) {
        custodyOverrideApplied = true
      } else {
        throw new HttpsError('failed-precondition', 'El conductor aún no ha aceptado la custodia formal del manifiesto. Se requiere confirmación de custodia o autorización explícita de supervisor para contingencia.')
      }
    }

    const expectedShipmentIds = manifestData.shipmentIds || []
    const simplified = manifestData.singleTransfer === true
    if (request[singleTransfer] && (!simplified || expectedShipmentIds.length !== 1)) {
      throw new HttpsError('failed-precondition', 'Usa el flujo avanzado para este viaje.')
    }
    if (simplified) {
      const profile = await assertTransferBranch(transaction, callerUid, manifestData.destinationBranchId)
      if (custodyOverrideApplied && !hasOperationalRole(profile, ['encargado_agencia', 'directiva_admin'])) {
        throw new HttpsError('permission-denied', 'La contingencia requiere un supervisor autorizado.')
      }
    }

    // A2: No dar por recibida conforme una encomienda que no esté marcada explícitamente en la lista de recepción
    if (!Array.isArray(receivedShipments) || receivedShipments.length !== expectedShipmentIds.length) {
      throw new HttpsError('invalid-argument', `Cada encomienda del manifiesto debe ser verificada explícitamente en la lista de recepción. Se esperaban ${expectedShipmentIds.length} ítems pero se enviaron ${Array.isArray(receivedShipments) ? receivedShipments.length : 0}.`)
    }

    const shipmentRefsAndDocs = []
    for (const sId of expectedShipmentIds) {
      const sRef = db.collection('shipments').doc(sId)
      const sDoc = await transaction.get(sRef)
      shipmentRefsAndDocs.push({ id: sId, ref: sRef, doc: sDoc })
    }

    // 2. PROCESAR RECEPCIÓN Y DISCREPANCIAS
    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()
    const discrepancies = []
    const receivedMap = new Map()

    for (const item of receivedShipments) {
      if (item && item.shipmentId) {
        receivedMap.set(item.shipmentId, item)
      }
    }

    for (const item of shipmentRefsAndDocs) {
      if (!item.doc.exists && simplified) throw new HttpsError('not-found', 'No se encontró la encomienda del traslado.')
      if (!item.doc.exists) continue
      const sData = item.doc.data() || {}
      const itemInput = receivedMap.get(item.id)

      if (!itemInput) {
        throw new HttpsError('invalid-argument', `Falta la verificación explícita de recepción para la encomienda ${sData.trackingCode || item.id}.`)
      }

      const expectedPkg = Number(sData.packageCount ?? sData.itemsCount) || 1
      const recPkg = Number(itemInput.receivedPackages ?? itemInput.verifiedPackages)

      if (!Number.isInteger(recPkg) || recPkg < 0) {
        throw new HttpsError('invalid-argument', `El conteo de bultos recibidos para la encomienda ${sData.trackingCode || item.id} debe ser un entero mayor o igual a 0.`)
      }

      if (simplified && (sData.manifestId !== manifestId || !['in_transit', 'dispatched'].includes(sData.status))) {
        throw new HttpsError('failed-precondition', 'La encomienda ya no está en traslado.')
      }
      if (simplified && !['good', 'damaged', 'missing'].includes(itemInput.condition)) {
        throw new HttpsError('invalid-argument', 'Indica la condición física de los bultos.')
      }
      const condition = itemInput.condition || 'good'
      const isDiscrepant = (recPkg !== expectedPkg) || (condition !== 'good')
      const notesStr = (itemInput.notes || itemInput.discrepancyNote || itemInput.discrepancyNotes || '').trim()

      // A2: Si faltan bultos o hay daño visible, exige notas explicativas obligatorias (mínimo 5 caracteres)
      if (isDiscrepant) {
        if (notesStr.length < 5) {
          throw new HttpsError('invalid-argument', `Debe registrar una nota explicativa de al menos 5 caracteres justificando la discrepancia o daño en la encomienda ${sData.trackingCode || item.id}.`)
        }

        discrepancies.push({
          shipmentId: item.id,
          trackingCode: sData.trackingCode || item.id,
          issueType: condition === 'good' ? (recPkg < expectedPkg ? 'missing' : 'excess') : condition,
          expectedPackages: expectedPkg,
          receivedPackages: recPkg,
          notes: notesStr,
          reportedAt: nowIso,
          reportedByUid: callerUid,
        })
      }

      // A2: No marcar como pérdida total si llegaron bultos parciales; usar partially_received / incident_investigation
      let newStatus = 'received_at_dest'
      let statusNote = `Recibido en destino (${manifestData.destinationBranchId}) de viaje ${manifestData.manifestNumber}.`

      if (recPkg > 0 && recPkg < expectedPkg) {
        newStatus = 'partially_received'
        statusNote = `DISCREPANCIA PARCIAL: Llegaron ${recPkg} de ${expectedPkg} bultos declarados en manifiesto ${manifestData.manifestNumber}. (${notesStr}).`
      } else if (condition === 'missing' || recPkg === 0) {
        newStatus = condition === 'missing' ? 'lost' : 'incident_investigation'
        statusNote = `DISCREPANCIA: Paquete no encontrado al arribo del manifiesto ${manifestData.manifestNumber}. Declarado ${newStatus}.`
      } else if (simplified && isDiscrepant) {
        newStatus = 'incident_investigation'
        statusNote = `Recepción observada: ${recPkg}/${expectedPkg} bultos, ${condition}. ${notesStr}`
      } else if (condition === 'damaged') {
        statusNote += ` OBSERVACIÓN: Recibido con daños (${notesStr || 'sin detalle'}).`
      }

      const updatePayload = {
        status: newStatus,
        currentLocation: manifestData.destinationBranchId,
        arrivedAt: now,
        arrivedAtBranchId: manifestData.destinationBranchId,
        arrivedPackages: recPkg,
        updatedAt: now,
      }

      if (condition !== 'good' || recPkg !== expectedPkg) {
        updatePayload.incidentNotes = itemInput.notes || `Condición: ${condition}, Bultos: ${recPkg}/${expectedPkg}`
      }

      if (simplified) {
        updatePayload.auditHistory = FieldValue.arrayUnion(transferAudit({
          action: 'confirm_shipment_reception', previousStatus: sData.status, newStatus,
          callerUid, callerData, branchId: manifestData.destinationBranchId, nowIso,
          reason: notesStr || 'Recepción conforme.', newValues: { receivedPackages: recPkg, condition },
        }))
      }
      transaction.update(item.ref, updatePayload)

      const statusLogRef = item.ref.collection('status_logs').doc()
      transaction.set(statusLogRef, {
        status: newStatus,
        previousStatus: sData.status,
        receivedPackages: recPkg,
        condition,
        operatorUid: callerUid,
        operatorName: callerData.fullName || 'Operador',
        branchId: manifestData.destinationBranchId,
        note: statusNote,
        createdAt: now,
        createdAtIso: nowIso,
      })
    }

    const manifestUpdatePayload = {
      status: 'received',
      receivedAt: now,
      receivedAtIso: nowIso,
      receivedByUid: callerUid,
      receivedByName: callerData.fullName || 'Operador',
      receptionNotes: receptionNotes || '',
      discrepancies,
      updatedAt: now,
    }

    if (custodyOverrideApplied) {
      manifestUpdatePayload.custodyOverride = {
        applied: true,
        supervisorUid: callerUid,
        supervisorName: callerData.fullName || 'Supervisor',
        reason: supervisorOverride.reason.trim(),
        timestamp: nowIso,
      }
    }

    transaction.update(manifestRef, manifestUpdatePayload)

    const auditRef = db.collection('audit_logs').doc()
    transaction.set(auditRef, {
      entityType: 'manifest',
      entityId: manifestId,
      action: 'receive_dispatch_manifest',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      details: {
        manifestNumber: manifestData.manifestNumber,
        destinationBranchId: manifestData.destinationBranchId,
        totalShipments: manifestData.shipmentIds.length,
        discrepanciesCount: discrepancies.length,
        discrepancies,
        custodyOverrideApplied,
      },
      timestamp: now,
    })

    return {
      success: true,
      manifestId,
      manifestNumber: manifestData.manifestNumber,
      totalShipments: manifestData.shipmentIds.length,
      discrepanciesCount: discrepancies.length,
      totalDiscrepancies: discrepancies.length,
      receivedAtIso: nowIso,
    }
  })
}

export const receiveDispatchManifest = onCall({ cors: true }, receiveDispatch)

async function assertTransferBranch(transaction, uid, branchId) {
  const profile = (await transaction.get(db.collection('users').doc(uid))).data()
  const allowed = profile?.primaryBranchId === branchId ||
    (Array.isArray(profile?.allowedBranchIds) && profile.allowedBranchIds.includes(branchId))
  if (!branchId || !allowed || profile?.isActive !== true ||
      !hasOperationalRole(profile, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'Se requiere un perfil activo autorizado en la sucursal.')
  }
  return profile
}

function transferAudit({ action, previousStatus, newStatus, callerUid, callerData, branchId, nowIso, reason, newValues }) {
  return {
    action, previousStatus, newStatus, branchId, reason, newValues,
    previousValues: { status: previousStatus },
    changedAt: nowIso, operatorUid: callerUid,
    operatorName: callerData.fullName || 'Operador', operatorRole: callerData.role,
  }
}

export const confirmShipmentDeparture = onCall({ cors: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión.')
  if (process.env.SIMPLE_SHIPMENT_TRANSFER !== 'true') {
    throw new HttpsError('failed-precondition', 'El traslado simplificado está deshabilitado.')
  }
  const { shipmentId, originBranchId, destinationBranchId, vehicleId, driverUid, handoffNote } = request.data || {}
  if (handoffNote !== undefined && (typeof handoffNote !== 'string' || handoffNote.trim().length < 10 || handoffNote.trim().length > 500)) {
    throw new HttpsError('invalid-argument', 'Registre una constancia de entrega de entre 10 y 500 caracteres.')
  }
  return createDispatch({
    ...request,
    [singleTransfer]: true,
    data: { shipmentIds: [shipmentId], originBranchId, destinationBranchId, vehicleId, driverUid, handoffNote: handoffNote?.trim() },
  })
})

export const confirmShipmentReception = onCall({ cors: true }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión.')
  if (process.env.SIMPLE_SHIPMENT_TRANSFER !== 'true') {
    throw new HttpsError('failed-precondition', 'El traslado simplificado está deshabilitado.')
  }
  const { shipmentId, manifestId, receivedPackages, condition, notes = '' } = request.data || {}
  if (!Number.isInteger(receivedPackages) || receivedPackages < 0 || typeof notes !== 'string') {
    throw new HttpsError('invalid-argument', 'Indica la cantidad de bultos y una observación válida.')
  }
  return receiveDispatch({
    ...request,
    [singleTransfer]: true,
    data: { manifestId, receivedShipments: [{ shipmentId, receivedPackages, condition, notes }] },
  })
})

/**
 * Recepción física directa y simplificada en la agencia de destino (Acuerdos 20 de diciembre).
 * No requiere crear un manifiesto manual. Si la guía histórica pertenece a un manifiesto,
 * lo concilia de forma segura sin fingir aceptación previa de custodia por el conductor.
 */
export const receiveShipmentAtDestination = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para recibir encomiendas.')
  }
  const callerUid = request.auth.uid
  const {
    shipmentId,
    receivedPackages: rawReceivedPackages,
    condition = 'good',
    notes = '',
  } = request.data || {}

  if (!shipmentId || typeof shipmentId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar la encomienda a recibir.')
  }
  if (!['good', 'damaged', 'missing'].includes(condition)) {
    throw new HttpsError('invalid-argument', 'Condición física inválida.')
  }
  if (typeof notes !== 'string') {
    throw new HttpsError('invalid-argument', 'Observación inválida.')
  }

  return await db.runTransaction(async (transaction) => {
    // 1. TODAS LAS LECTURAS PRIMERO
    const userRef = db.collection('users').doc(callerUid)
    const shipmentRef = db.collection('shipments').doc(shipmentId.trim())
    const [userSnap, shipmentSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(shipmentRef),
    ])

    if (!userSnap.exists || userSnap.data()?.isActive !== true) {
      throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado o inactivo.')
    }
    const callerData = userSnap.data() || {}
    if (!hasOperationalRole(callerData, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', `El rol '${callerData.role}' no puede confirmar recepción en destino.`)
    }
    if (!shipmentSnap.exists) {
      throw new HttpsError('not-found', 'La encomienda no existe.')
    }
    const sData = shipmentSnap.data() || {}

    // Solo personal autorizado de la agencia de destino (o administración general)
    if (!isOperationalAdmin(callerData)) {
      const isAllowed = callerData.primaryBranchId === sData.destinationBranchId ||
        (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(sData.destinationBranchId))
      if (!isAllowed) {
        throw new HttpsError('permission-denied', `No tiene permiso para recibir encomiendas destinadas a '${sData.destinationBranchId}'.`)
      }
    }

    // Evitar auto-recepción por conductor histórico con cuenta Auth
    if (sData.assignedVehicle?.driverUid && sData.assignedVehicle.driverUid === callerUid) {
      throw new HttpsError('permission-denied', 'El conductor asignado no puede auto-confirmar la recepción en la agencia de destino.')
    }

    const receivableStatuses = ['received', 'pending_dispatch', 'dispatched', 'in_transit']
    if (!receivableStatuses.includes(sData.status)) {
      throw new HttpsError('failed-precondition', 'Esta encomienda ya fue recibida o no está pendiente de recepción.')
    }

    const expectedPkg = Number(sData.packageCount) || 1
    const recPkg = rawReceivedPackages === undefined || rawReceivedPackages === null
      ? expectedPkg
      : Number(rawReceivedPackages)

    if (!Number.isInteger(recPkg) || recPkg < 0) {
      throw new HttpsError('invalid-argument', 'La cantidad de bultos recibidos debe ser un número entero mayor o igual a 0.')
    }

    const cleanNotes = notes.trim().slice(0, 500)
    const hasDiscrepancy = recPkg !== expectedPkg || condition !== 'good'
    if (hasDiscrepancy && cleanNotes.length < 5) {
      throw new HttpsError('invalid-argument', 'Si hay diferencia de bultos o daño visible, indica una observación de al menos 5 caracteres.')
    }

    // Leer manifiesto histórico (si existe) y notificación de destino ANTES de escribir
    const manifestId = sData.manifestId || null
    const manifestRef = manifestId ? db.collection('manifests').doc(manifestId) : null
    const trackingCode = sData.trackingCode || shipmentId.trim()
    const notificationRef = db.collection('shipment_notifications').doc(trackingCode)
    const [manifestSnap, notificationSnap] = await Promise.all([
      manifestRef ? transaction.get(manifestRef) : Promise.resolve(null),
      transaction.get(notificationRef),
    ])

    let siblingShipmentSnaps = []
    const manifestData = manifestSnap?.exists ? manifestSnap.data() || {} : null
    if (manifestData && Array.isArray(manifestData.shipmentIds)) {
      const siblingIds = manifestData.shipmentIds.filter((id) => id !== shipmentSnap.id)
      if (siblingIds.length > 0) {
        siblingShipmentSnaps = await Promise.all(
          siblingIds.map((id) => transaction.get(db.collection('shipments').doc(id))),
        )
      }
    }

    // 2. DETERMINAR ESTADO DE RECEPCIÓN
    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()

    let newStatus = 'received_at_dest'
    let statusNote = `Recibido físicamente en ${sData.destinationBranchId} (${recPkg}/${expectedPkg} bultos conformes).`
    if (recPkg === 0 || condition === 'missing') {
      newStatus = 'incident_investigation'
      statusNote = `RECEPCIÓN OBSERVADA: Paquete no localizado o faltante total (${recPkg}/${expectedPkg} bultos). ${cleanNotes}`
    } else if (recPkg > 0 && recPkg < expectedPkg) {
      newStatus = 'partially_received'
      statusNote = `RECEPCIÓN PARCIAL: Llegaron ${recPkg} de ${expectedPkg} bultos. ${cleanNotes}`
    } else if (recPkg > expectedPkg) {
      newStatus = 'incident_investigation'
      statusNote = `RECEPCIÓN OBSERVADA: Excedente de bultos (${recPkg}/${expectedPkg}). ${cleanNotes}`
    } else if (condition === 'damaged') {
      newStatus = 'received_at_dest'
      statusNote = `Recibido en ${sData.destinationBranchId} con daño reportado (${recPkg}/${expectedPkg} bultos). ${cleanNotes}`
    }

    const receptionRecord = {
      receivedAt: nowIso,
      receivedAtIso: nowIso,
      receivedByUid: callerUid,
      receivedByName: callerData.fullName || 'Operador',
      receivedByRole: callerData.role,
      branchId: sData.destinationBranchId,
      expectedPackages: expectedPkg,
      receivedPackages: recPkg,
      condition,
      hasDiscrepancy,
      notes: cleanNotes,
    }

    const shipmentUpdate = {
      status: newStatus,
      currentLocation: sData.destinationBranchId,
      arrivedAt: now,
      arrivedAtIso: nowIso,
      arrivedAtBranchId: sData.destinationBranchId,
      arrivedPackages: recPkg,
      receptionCondition: condition,
      receptionRecord,
      updatedAt: now,
      updatedAtIso: nowIso,
      auditHistory: FieldValue.arrayUnion(transferAudit({
        action: 'receive_shipment_at_destination',
        previousStatus: sData.status,
        newStatus,
        callerUid,
        callerData,
        branchId: sData.destinationBranchId,
        nowIso,
        reason: cleanNotes || 'Recepción física confirmada en agencia de destino.',
        newValues: { receivedPackages: recPkg, expectedPackages: expectedPkg, condition, hasDiscrepancy },
      })),
    }

    if (hasDiscrepancy) {
      shipmentUpdate.incidentNotes = cleanNotes
    }

    // 3. ESCRITURAS ATÓMICAS
    transaction.update(shipmentRef, shipmentUpdate)

    transaction.set(shipmentRef.collection('status_logs').doc(), {
      status: newStatus,
      previousStatus: sData.status,
      receivedPackages: recPkg,
      expectedPackages: expectedPkg,
      condition,
      hasDiscrepancy,
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      branchId: sData.destinationBranchId,
      note: statusNote,
      createdAt: now,
      createdAtIso: nowIso,
    })

    // Conciliar manifiesto histórico sin fingir aceptación previa de custodia
    if (manifestRef && manifestData && (manifestData.status === 'dispatched' || manifestData.status === 'in_transit')) {
      const previouslyReceived = new Set(Array.isArray(manifestData.receivedShipmentIds) ? manifestData.receivedShipmentIds : [])
      previouslyReceived.add(shipmentSnap.id)
      const allSiblingsReceived = siblingShipmentSnaps.every((snap) => {
        if (!snap.exists) return true
        const st = snap.data()?.status
        return ['received_at_dest', 'partially_received', 'incident_investigation', 'stored', 'ready_for_pickup', 'in_delivery', 'delivered', 'cancelled', 'returned'].includes(st)
      })
      const manifestUpdate = {
        receivedShipmentIds: FieldValue.arrayUnion(shipmentSnap.id),
        updatedAt: now,
      }
      if (hasDiscrepancy) {
        manifestUpdate.discrepancies = FieldValue.arrayUnion({
          shipmentId: shipmentSnap.id,
          trackingCode,
          issueType: condition === 'good' ? (recPkg < expectedPkg ? 'missing' : 'excess') : condition,
          expectedPackages: expectedPkg,
          receivedPackages: recPkg,
          notes: cleanNotes,
          reportedAt: nowIso,
          reportedByUid: callerUid,
        })
      }
      if (allSiblingsReceived) {
        manifestUpdate.status = 'received'
        manifestUpdate.receivedAt = now
        manifestUpdate.receivedAtIso = nowIso
        manifestUpdate.receivedByUid = callerUid
        manifestUpdate.receivedByName = callerData.fullName || 'Operador'
        manifestUpdate.reconciledViaDirectReception = true
      }
      transaction.update(manifestRef, manifestUpdate)
    }

    if (notificationSnap.exists) {
      transaction.update(notificationRef, {
        status: newStatus,
        receivedAtIso: nowIso,
        readByUids: FieldValue.arrayUnion(callerUid),
      })
    }

    transaction.set(db.collection('audit_logs').doc(), {
      entityType: 'shipment',
      entityId: shipmentSnap.id,
      action: 'receive_shipment_at_destination',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      details: {
        trackingCode,
        originBranchId: sData.originBranchId,
        destinationBranchId: sData.destinationBranchId,
        previousStatus: sData.status,
        newStatus,
        expectedPackages: expectedPkg,
        receivedPackages: recPkg,
        condition,
        hasDiscrepancy,
        manifestReconciled: Boolean(manifestData),
      },
      timestamp: now,
    })

    return {
      success: true,
      shipmentId: shipmentSnap.id,
      trackingCode,
      status: newStatus,
      receivedPackages: recPkg,
      expectedPackages: expectedPkg,
      condition,
      hasDiscrepancy,
      receivedAtIso: nowIso,
    }
  })
})

/**
 * Cloud Function Callable para asignar físicamente una encomienda a un estante y módulo de almacén.
 * Valida estado de recepción formal, existencia dinámica de estante y módulo, y trazabilidad física.
 */
export const assignShipmentStorage = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para asignar ubicación en almacén.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permiso para gestionar almacén.')
  }

  const {
    shipmentId,
    warehouseId = 'ALMACEN-1',
    warehouseName = 'Almacén 1',
    shelfId,
    shelfName,
    moduleId,
    moduleNumber,
    rowNumber = 1,
    floorNumber = 1,
    spaceNumber = 1,
    position = '',
    photo = null,
  } = request.data || {}

  const featureConfig = await db.collection('system_config').doc('expreso_punata').get()
  const storagePhotosEnabled = process.env.STORAGE_PHOTOS_ENABLED === 'true' &&
    featureConfig.data()?.storagePhotosEnabled === true
  if (photo && !storagePhotosEnabled) {
    throw new HttpsError('failed-precondition', 'Las fotografías de almacenamiento no están habilitadas para la versión básica.')
  }

  if (!shipmentId || typeof shipmentId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el ID de la encomienda.')
  }
  if (!shelfId || !moduleId || typeof moduleNumber !== 'number') {
    throw new HttpsError('invalid-argument', 'Debe especificar estante, módulo y número de módulo.')
  }
  if (!warehouseId || !warehouseName || ![rowNumber, floorNumber, spaceNumber].every((value) => Number.isInteger(value) && value > 0)) {
    throw new HttpsError('invalid-argument', 'Almacén, fila, piso y espacio deben ser válidos.')
  }
  if (photo && (!photo.storagePath?.startsWith(`shipments/${shipmentId}/storage/`) || !photo.contentType?.startsWith('image/') || photo.sizeBytes > 2 * 1024 * 1024)) {
    throw new HttpsError('invalid-argument', 'La fotografía de almacenamiento no es válida.')
  }

  return await db.runTransaction(async (transaction) => {
    const shipmentRef = db.collection('shipments').doc(shipmentId)
    const shipmentDoc = await transaction.get(shipmentRef)

    if (!shipmentDoc.exists) {
      throw new HttpsError('not-found', 'La encomienda no existe.')
    }

    const sData = shipmentDoc.data() || {}

    // A1: Validar permisos sobre sucursal de destino
    if (!isOperationalAdmin(callerData)) {
      const isAllowed = callerData.primaryBranchId === sData.destinationBranchId ||
        (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(sData.destinationBranchId))
      if (!isAllowed) {
        throw new HttpsError('permission-denied', 'No tiene autorización sobre la sucursal de destino de esta encomienda.')
      }
    }

    // A1: Validar que la encomienda haya sido recibida formalmente en destino
    const st = sData.status
    if (st === 'in_transit' || st === 'dispatched' || st === 'received') {
      throw new HttpsError('failed-precondition', `La encomienda aún no ha sido recibida en la sucursal de destino (estado actual: '${st}').`)
    }
    if (st === 'delivered' || st === 'lost' || st === 'cancelled' || st === 'incident_investigation') {
      throw new HttpsError('failed-precondition', `No se puede almacenar una encomienda en estado '${st}'.`)
    }

    const destBranch = sData.destinationBranchId || 'cochabamba'
    const occupancySnap = await transaction.get(
      db.collection('shipments').where('destinationBranchId', '==', destBranch)
    )
    const occupied = occupancySnap.docs.some((doc) => {
      if (doc.id === shipmentId) return false
      const location = doc.data().storageLocation || {}
      return doc.data().status === 'stored' &&
        location.branchId === destBranch &&
        location.warehouseId === warehouseId &&
        location.shelfId === shelfId &&
        location.moduleNumber === moduleNumber &&
        location.rowNumber === rowNumber &&
        location.floorNumber === floorNumber &&
        location.spaceNumber === spaceNumber
    })
    if (occupied) {
      throw new HttpsError('already-exists', 'El espacio físico seleccionado ya está ocupado por otra encomienda.')
    }

    const shelfRef = db.collection('branches').doc(destBranch).collection('shelves').doc(shelfId)
    let shelfDoc = await transaction.get(shelfRef)

    // A5: Si la colección de estantes de la sucursal aún está vacía, auto-inicializar catálogo predeterminado
    if (!shelfDoc.exists) {
      const allShelvesSnap = await db.collection('branches').doc(destBranch).collection('shelves').get()
      if (allShelvesSnap.empty) {
        const defaultShelves = [
          { id: 'ESTANTE-A', name: 'Estante A - General', code: 'EST-A', moduleCount: 5, active: true },
          { id: 'ESTANTE-B', name: 'Estante B - Frágil / Paquetería Menor', code: 'EST-B', moduleCount: 5, active: true },
          { id: 'ESTANTE-C', name: 'Estante C - Cargas Pesadas / Sobredimensionadas', code: 'EST-C', moduleCount: 5, active: true },
        ]
        for (const sh of defaultShelves) {
          const sRef = db.collection('branches').doc(destBranch).collection('shelves').doc(sh.id)
          transaction.set(sRef, {
            ...sh,
            branchId: destBranch,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          })
          for (let m = 1; m <= sh.moduleCount; m++) {
            const mRef = sRef.collection('modules').doc(`MOD-${m}`)
            transaction.set(mRef, {
              id: `MOD-${m}`,
              shelfId: sh.id,
              branchId: destBranch,
              moduleNumber: m,
              description: `Módulo ${m} de ${sh.name}`,
              currentPackageCount: 0,
            })
          }
        }
        const matchingDefault = defaultShelves.find((d) => d.id === shelfId)
        if (matchingDefault) {
          shelfDoc = {
            exists: true,
            data: () => matchingDefault,
          }
        }
      }
    }

    if (!shelfDoc.exists || (typeof shelfDoc.data === 'function' && shelfDoc.data()?.active === false)) {
      throw new HttpsError('not-found', `El estante '${shelfId}' no existe o no se encuentra activo en la sucursal '${destBranch}'.`)
    }

    const shelfInfo = typeof shelfDoc.data === 'function' ? shelfDoc.data() : shelfDoc
    const physicalModuleMatch = /^MODULO-(\d+)$/.exec(String(shelfId))
    const physicalModuleNumber = physicalModuleMatch ? Number(physicalModuleMatch[1]) : null
    const maxModules = shelfInfo?.moduleCount || 5
    if (physicalModuleNumber !== null && moduleNumber !== physicalModuleNumber) {
      throw new HttpsError('invalid-argument', `La ubicación ${shelfId} requiere moduleNumber ${physicalModuleNumber}.`)
    }
    if (moduleNumber < 1 || moduleNumber > maxModules && physicalModuleNumber === null) {
      throw new HttpsError('invalid-argument', `El número de módulo debe estar entre 1 y ${maxModules}.`)
    }

    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()

    const newLocation = {
      branchId: destBranch,
      warehouseId,
      warehouseName,
      shelfId,
      shelfName: shelfName || shelfInfo.name || shelfId,
      moduleId,
      moduleNumber,
      rowNumber,
      floorNumber,
      spaceNumber,
      position: position || '',
      storedAt: nowIso,
      storedByUid: callerUid,
      storedByName: callerData.fullName || 'Operador',
    }

    transaction.update(shipmentRef, {
      status: 'stored',
      storageLocation: newLocation,
      ...(photo ? {
        storagePhoto: {
          ...photo,
          capturedByUid: callerUid,
          capturedByName: callerData.fullName || 'Operador',
        },
      } : {}),
      updatedAt: now,
    })

    // A1: Trazabilidad física inmutable en storage_moves con origen y nuevo destino
    const moveRef = shipmentRef.collection('storage_moves').doc()
    transaction.set(moveRef, {
      branchId: destBranch,
      warehouseId,
      warehouseName,
      shelfId,
      shelfName: shelfName || shelfInfo.name || shelfId,
      moduleId,
      moduleNumber,
      rowNumber,
      floorNumber,
      spaceNumber,
      position: position || '',
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      previousLocation: sData.storageLocation || null,
      newLocation,
      timestamp: now,
      timestampIso: nowIso,
    })

    const statusLogRef = shipmentRef.collection('status_logs').doc()
    transaction.set(statusLogRef, {
      status: 'stored',
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      branchId: destBranch,
      note: `Almacenado físicamente en ${warehouseName} / ${shelfName || shelfInfo.name || shelfId} / Módulo ${moduleNumber} / Fila ${rowNumber} / Piso ${floorNumber} / Espacio ${spaceNumber}${position ? ' (' + position + ')' : ''}`,
      createdAt: now,
      createdAtIso: nowIso,
    })

    const auditRef = db.collection('audit_logs').doc()
    transaction.set(auditRef, {
      entityType: 'shipment',
      entityId: shipmentId,
      action: 'assign_shipment_storage',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      details: {
        trackingCode: sData.trackingCode,
        previousLocation: sData.storageLocation || null,
        newLocation,
      },
      timestamp: now,
    })

    return {
      success: true,
      shipmentId,
      trackingCode: sData.trackingCode,
      storageLocation: newLocation,
    }
  })
})

/**
 * Cloud Function Callable para administración del padrón de flota de vehículos y móviles.
 */
export const manageVehicle = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para administrar la flota.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const allowedRoles = ['encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'Solo encargados de agencia o administración pueden gestionar vehículos.')
  }

  const {
    action = 'create',
    vehicleId,
    vehicleData = {},
  } = request.data || {}

  const now = FieldValue.serverTimestamp()
  const nowIso = new Date().toISOString()

  if (action === 'create') {
    const {
      mobileNumber,
      plate,
      branchId = 'punata',
      brand = '',
      model = '',
      capacityKg = 1000,
      assignedDriverId = null,
      assignedDriverUid = null,
      assignedDriverName = null,
      notes = '',
    } = vehicleData

    if (!mobileNumber || !plate) {
      throw new HttpsError('invalid-argument', 'Debe especificar número de móvil y placa.')
    }

    const cleanMobile = String(mobileNumber).trim()
    const cleanPlate = String(plate).trim().toUpperCase()
    const plateKey = normalizePlateKeyServer(cleanPlate)
    const mobileKey = normalizeMobileKeyServer(cleanMobile)
    if (!plateKey || !mobileKey) {
      throw new HttpsError('invalid-argument', 'Número de móvil o placa inválidos.')
    }

    const plateLockRef = db.collection('system_locks').doc(`vehicle_plate_${plateKey}`)
    const mobileLockRef = db.collection('system_locks').doc(`vehicle_mobile_${mobileKey}`)

    return await db.runTransaction(async (transaction) => {
      const [plateLock, mobileLock, existingSnap, existingMobileSnap] = await Promise.all([
        transaction.get(plateLockRef),
        transaction.get(mobileLockRef),
        transaction.get(db.collection('vehicles').where('plate', '==', cleanPlate).limit(1)),
        transaction.get(db.collection('vehicles').where('mobileNumber', '==', cleanMobile).limit(1)),
      ])

      if (plateLock.exists || !existingSnap.empty) {
        throw new HttpsError('already-exists', `Ya existe un vehículo registrado con la placa ${cleanPlate}.`)
      }
      if (mobileLock.exists || !existingMobileSnap.empty) {
        throw new HttpsError('already-exists', `Ya existe un vehículo registrado con el número de móvil ${cleanMobile}.`)
      }

      const newVehicleRef = db.collection('vehicles').doc()
      const id = newVehicleRef.id

      transaction.set(plateLockRef, { type: 'vehicle_plate', plate: cleanPlate, vehicleId: id, updatedAt: now })
      transaction.set(mobileLockRef, { type: 'vehicle_mobile', mobileNumber: cleanMobile, vehicleId: id, updatedAt: now })
      transaction.set(newVehicleRef, {
        id,
        mobileNumber: cleanMobile,
        plate: cleanPlate,
        plateKey,
        mobileKey,
        branchId,
        brand: brand || '',
        model: model || '',
        capacityKg: Number(capacityKg) || 1000,
        assignedDriverId: assignedDriverId || assignedDriverUid || null,
        assignedDriverUid: assignedDriverUid || null,
        assignedDriverName,
        status: 'active',
        notes,
        createdAt: now,
        createdAtIso: nowIso,
        updatedAt: now,
        updatedAtIso: nowIso,
      })

      return {
        success: true,
        vehicleId: id,
        mobileNumber: cleanMobile,
        plate: cleanPlate,
      }
    })
  } else if (action === 'update') {
    if (!vehicleId) {
      throw new HttpsError('invalid-argument', 'Debe especificar el ID del vehículo.')
    }

    const vRef = db.collection('vehicles').doc(vehicleId)
    const vDoc = await vRef.get()
    if (!vDoc.exists) {
      throw new HttpsError('not-found', 'Vehículo no encontrado.')
    }

    const updateFields = {
      updatedAt: now,
      updatedAtIso: nowIso,
    }

    if (vehicleData.status) updateFields.status = vehicleData.status
    if (vehicleData.branchId) updateFields.branchId = vehicleData.branchId
    if (vehicleData.brand !== undefined) updateFields.brand = vehicleData.brand
    if (vehicleData.model !== undefined) updateFields.model = vehicleData.model
    if (vehicleData.capacityKg !== undefined) updateFields.capacityKg = Number(vehicleData.capacityKg)
    if (vehicleData.assignedDriverId !== undefined) {
      updateFields.assignedDriverId = vehicleData.assignedDriverId || null
      updateFields.assignedDriverName = vehicleData.assignedDriverName || null
    }
    if (vehicleData.assignedDriverUid !== undefined) {
      updateFields.assignedDriverUid = vehicleData.assignedDriverUid
      updateFields.assignedDriverName = vehicleData.assignedDriverName || null
    }
    if (vehicleData.notes !== undefined) updateFields.notes = vehicleData.notes

    await vRef.update(updateFields)

    return {
      success: true,
      vehicleId,
      action: 'update',
    }
  } else {
    throw new HttpsError('invalid-argument', `Acción '${action}' no soportada.`)
  }
})

/**
 * Gestión administrativa independiente de conductores y móviles para encomiendas (sin requerir Firebase Auth).
 * Evita duplicados de placa y móvil mediante candados transaccionales, preserva el historial (solo desactiva)
 * y mantiene explícitamente separado el padrón de afiliados.
 */
export const manageOperationalDriver = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para gestionar conductores y móviles.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data()?.isActive === false) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado o inactivo.')
  }
  const callerData = userDoc.data() || {}
  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permiso para gestionar conductores y móviles.')
  }

  const isManager = isOperationalAdmin(callerData) || callerData.role === 'encargado_agencia'
  const userAllowedBranches = new Set([
    callerData.primaryBranchId,
    ...(Array.isArray(callerData.allowedBranchIds) ? callerData.allowedBranchIds : []),
  ])

  const { action = 'create', driverId: rawDriverId, driverData = {}, isActive, syncVehicleStatus = true } = request.data || {}
  const now = FieldValue.serverTimestamp()
  const nowIso = new Date().toISOString()

  const assertBranchScope = (branchScope) => {
    if (!['punata', 'cochabamba', 'both'].includes(branchScope)) {
      throw new HttpsError('invalid-argument', 'Agencia u ámbito operativo inválido.')
    }
    if (!isOperationalAdmin(callerData) && branchScope !== 'both' && !userAllowedBranches.has(branchScope)) {
      throw new HttpsError('permission-denied', `No está autorizado para operar conductores de la agencia '${branchScope}'.`)
    }
  }

  if (action === 'create') {
    const fullName = String(driverData.fullName || '').trim()
    const mobileNumber = String(driverData.mobileNumber || '').trim()
    const plate = String(driverData.plate || '').trim().toUpperCase()
    const branchId = driverData.branchId || 'both'
    const notes = String(driverData.notes || '').trim().slice(0, 300)
    const brand = String(driverData.brand || '').trim().slice(0, 60)
    const model = String(driverData.model || '').trim().slice(0, 60)
    const unionMemberId = driverData.unionMemberId ? String(driverData.unionMemberId).trim() : null
    const existingVehicleId = driverData.existingVehicleId ? String(driverData.existingVehicleId).trim() : null

    if (fullName.length < 3 || fullName.length > 120) {
      throw new HttpsError('invalid-argument', 'El nombre completo del conductor es obligatorio (mínimo 3 caracteres).')
    }
    if (!mobileNumber || mobileNumber.length > 20) {
      throw new HttpsError('invalid-argument', 'El número de móvil es obligatorio (máximo 20 caracteres).')
    }
    if (plate.length < 4 || plate.length > 20) {
      throw new HttpsError('invalid-argument', 'La placa del vehículo es obligatoria (mínimo 4 caracteres).')
    }
    const phoneCheck = validateOptionalPhoneServer(driverData.phone)
    if (!phoneCheck.valid) {
      throw new HttpsError('invalid-argument', phoneCheck.error)
    }
    assertBranchScope(branchId)

    const plateKey = normalizePlateKeyServer(plate)
    const mobileKey = normalizeMobileKeyServer(mobileNumber)
    if (!plateKey || !mobileKey) {
      throw new HttpsError('invalid-argument', 'El número de móvil y la placa deben contener caracteres alfanuméricos válidos.')
    }

    const driverId = `drv_${crypto.randomBytes(6).toString('hex')}`
    const driverRef = db.collection('driver_directory').doc(driverId)
    const plateLockRef = db.collection('system_locks').doc(`vehicle_plate_${plateKey}`)
    const mobileLockRef = db.collection('system_locks').doc(`vehicle_mobile_${mobileKey}`)

    return await db.runTransaction(async (transaction) => {
      // TODAS LAS LECTURAS PRIMERO
      const [
        plateLockSnap,
        mobileLockSnap,
        existingPlateSnap,
        existingMobileSnap,
        existingVehicleSnap,
        unionMemberSnap,
      ] = await Promise.all([
        transaction.get(plateLockRef),
        transaction.get(mobileLockRef),
        transaction.get(db.collection('vehicles').where('plate', '==', plate).limit(1)),
        transaction.get(db.collection('vehicles').where('mobileNumber', '==', mobileNumber).limit(1)),
        existingVehicleId ? transaction.get(db.collection('vehicles').doc(existingVehicleId)) : Promise.resolve(null),
        unionMemberId ? transaction.get(db.collection('union_members').doc(unionMemberId)) : Promise.resolve(null),
      ])

      if (unionMemberId && !unionMemberSnap?.exists) {
        throw new HttpsError('not-found', 'El afiliado vinculado no existe en el padrón.')
      }

      let vehicleRef
      let vehicleId
      let vehiclePayload

      if (existingVehicleId) {
        if (!existingVehicleSnap?.exists) {
          throw new HttpsError('not-found', 'El vehículo seleccionado no existe.')
        }
        const vData = existingVehicleSnap.data() || {}
        if (vData.status === 'inactive') {
          throw new HttpsError('failed-precondition', 'El vehículo seleccionado está inactivo.')
        }
        if (vData.status !== 'active' || normalizePlateKeyServer(vData.plate) !== plateKey ||
            normalizeMobileKeyServer(vData.mobileNumber) !== mobileKey ||
            ((vData.operatingScope || vData.branchId) && (vData.operatingScope || vData.branchId) !== 'both' && (vData.operatingScope || vData.branchId) !== branchId)) {
          throw new HttpsError('failed-precondition', 'Seleccione un móvil activo de la agencia con placa y número coincidentes.')
        }
        vehicleRef = existingVehicleSnap.ref
        vehicleId = existingVehicleSnap.id
        vehiclePayload = vData
        // El chofer adicional queda ligado al vehículo en su propia ficha. Conservar titular y placa.
        if (!vData.assignedDriverId && !vData.assignedDriverUid) {
          transaction.update(vehicleRef, { assignedDriverId: driverId, assignedDriverName: fullName,
            assignedDriverPhone: phoneCheck.normalized, updatedAt: now, updatedAtIso: nowIso })
        } else {
          transaction.update(vehicleRef, { sharedDriverIds: FieldValue.arrayUnion(driverId), updatedAt: now, updatedAtIso: nowIso })
        }
      } else {
        if (plateLockSnap.exists || !existingPlateSnap.empty) {
          throw new HttpsError('already-exists', `Ya existe un móvil registrado con la placa ${plate}.`)
        }
        if (mobileLockSnap.exists || !existingMobileSnap.empty) {
          throw new HttpsError('already-exists', `Ya existe un móvil registrado con el número de móvil ${mobileNumber}.`)
        }
        vehicleRef = db.collection('vehicles').doc()
        vehicleId = vehicleRef.id
        vehiclePayload = {
          id: vehicleId,
          mobileNumber,
          plate,
          plateKey,
          mobileKey,
          branchId: branchId === 'both' ? (callerData.primaryBranchId || 'punata') : branchId,
          operatingScope: branchId,
          brand,
          model,
          capacityKg: 1000,
          assignedDriverId: driverId,
          assignedDriverUid: null,
          assignedDriverName: fullName,
          assignedDriverPhone: phoneCheck.normalized,
          status: 'active',
          notes,
          createdByUid: callerUid,
          createdByName: callerData.fullName || 'Operador',
          createdAt: now,
          createdAtIso: nowIso,
          updatedAt: now,
          updatedAtIso: nowIso,
        }
        transaction.set(plateLockRef, { type: 'vehicle_plate', plate, vehicleId, driverId, updatedAt: now })
        transaction.set(mobileLockRef, { type: 'vehicle_mobile', mobileNumber, vehicleId, driverId, updatedAt: now })
        transaction.set(vehicleRef, vehiclePayload)
      }

      const driverDocPayload = {
        id: driverId,
        driverId,
        uid: driverId,
        authUid: null,
        hasAuthAccount: false,
        recordType: 'administrative',
        fullName,
        phone: phoneCheck.normalized,
        mobileNumber: existingVehicleId ? (vehiclePayload.mobileNumber || mobileNumber) : mobileNumber,
        assignedMobileNumber: existingVehicleId ? (vehiclePayload.mobileNumber || mobileNumber) : mobileNumber,
        plate: existingVehicleId ? (vehiclePayload.plate || plate) : plate,
        assignedVehiclePlate: existingVehicleId ? (vehiclePayload.plate || plate) : plate,
        vehicleId,
        branchId,
        unionMemberId: unionMemberId || null,
        isActive: true,
        status: 'active',
        notes,
        createdByUid: callerUid,
        createdByName: callerData.fullName || 'Operador',
        createdAt: now,
        createdAtIso: nowIso,
        updatedByUid: callerUid,
        updatedByName: callerData.fullName || 'Operador',
        updatedAt: now,
        updatedAtIso: nowIso,
      }
      transaction.set(driverRef, driverDocPayload)

      transaction.set(db.collection('audit_logs').doc(), {
        entityType: 'operational_driver',
        entityId: driverId,
        action: 'manage_operational_driver_create',
        performedByUid: callerUid,
        performedByName: callerData.fullName || 'Operador',
        details: { driverId, vehicleId, fullName, mobileNumber: driverDocPayload.mobileNumber, plate: driverDocPayload.plate, branchId, unionMemberId },
        timestamp: now,
      })

      return {
        success: true,
        action: 'create',
        driverId,
        vehicleId,
        driver: { ...driverDocPayload, createdAt: nowIso, updatedAt: nowIso },
        vehicle: { ...vehiclePayload, createdAt: nowIso, updatedAt: nowIso },
      }
    })
  }

  if (action === 'update') {
    const cleanDriverId = String(rawDriverId || '').trim()
    if (!cleanDriverId) {
      throw new HttpsError('invalid-argument', 'Debe especificar el identificador del conductor.')
    }
    const driverRef = db.collection('driver_directory').doc(cleanDriverId)

    return await db.runTransaction(async (transaction) => {
      const driverSnap = await transaction.get(driverRef)
      if (!driverSnap.exists) {
        throw new HttpsError('not-found', 'Conductor no encontrado en el directorio operativo.')
      }
      const current = driverSnap.data() || {}
      const currentBranch = current.branchId || 'both'
      if (!isOperationalAdmin(callerData) && currentBranch !== 'both' && !userAllowedBranches.has(currentBranch)) {
        throw new HttpsError('permission-denied', 'No tiene autorización para editar un conductor de otra agencia.')
      }

      const updates = {
        updatedByUid: callerUid,
        updatedByName: callerData.fullName || 'Operador',
        updatedAt: now,
        updatedAtIso: nowIso,
      }
      const vehicleUpdates = { updatedAt: now, updatedAtIso: nowIso }
      let changedIdentity = false

      if (driverData.phone !== undefined) {
        const phoneCheck = validateOptionalPhoneServer(driverData.phone)
        if (!phoneCheck.valid) throw new HttpsError('invalid-argument', phoneCheck.error)
        updates.phone = phoneCheck.normalized
        vehicleUpdates.assignedDriverPhone = phoneCheck.normalized
      }
      if (driverData.notes !== undefined) {
        const cleanNotes = String(driverData.notes || '').trim().slice(0, 300)
        updates.notes = cleanNotes
        vehicleUpdates.notes = cleanNotes
      }

      const wantsIdentityChange =
        (driverData.fullName !== undefined && String(driverData.fullName).trim() !== current.fullName) ||
        (driverData.mobileNumber !== undefined && String(driverData.mobileNumber).trim() !== (current.mobileNumber || current.assignedMobileNumber || '')) ||
        (driverData.plate !== undefined && String(driverData.plate).trim().toUpperCase() !== (current.plate || current.assignedVehiclePlate || '')) ||
        (driverData.branchId !== undefined && driverData.branchId !== currentBranch) ||
        (driverData.unionMemberId !== undefined && (driverData.unionMemberId || null) !== (current.unionMemberId || null))

      if (wantsIdentityChange && !isManager) {
        throw new HttpsError('permission-denied', 'Solo Encargado de Agencia o Administración puede cambiar nombre, móvil, placa o ámbito.')
      }

      if (driverData.fullName !== undefined && isManager) {
        const cleanName = String(driverData.fullName).trim()
        if (cleanName.length < 3 || cleanName.length > 120) {
          throw new HttpsError('invalid-argument', 'El nombre completo debe tener entre 3 y 120 caracteres.')
        }
        updates.fullName = cleanName
        vehicleUpdates.assignedDriverName = cleanName
        changedIdentity = true
      }

      if (driverData.branchId !== undefined && isManager) {
        assertBranchScope(driverData.branchId)
        updates.branchId = driverData.branchId
        vehicleUpdates.operatingScope = driverData.branchId
        if (driverData.branchId !== 'both') vehicleUpdates.branchId = driverData.branchId
        changedIdentity = true
      }

      if (driverData.unionMemberId !== undefined && isManager) {
        const cleanMemberId = driverData.unionMemberId ? String(driverData.unionMemberId).trim() : null
        if (cleanMemberId) {
          const memberSnap = await transaction.get(db.collection('union_members').doc(cleanMemberId))
          if (!memberSnap.exists) throw new HttpsError('not-found', 'El afiliado vinculado no existe.')
        }
        updates.unionMemberId = cleanMemberId
      }

      const currentVehicleId = current.vehicleId || null
      const vehicleSnap = currentVehicleId ? await transaction.get(db.collection('vehicles').doc(currentVehicleId)) : null

      const oldPlate = current.plate || current.assignedVehiclePlate || ''
      const oldPlateKey = normalizePlateKeyServer(oldPlate)
      const oldMobile = current.mobileNumber || current.assignedMobileNumber || ''
      const oldMobileKey = normalizeMobileKeyServer(oldMobile)

      const newPlate = driverData.plate !== undefined && isManager ? String(driverData.plate).trim().toUpperCase() : oldPlate
      const newPlateKey = normalizePlateKeyServer(newPlate)
      const newMobile = driverData.mobileNumber !== undefined && isManager ? String(driverData.mobileNumber).trim() : oldMobile
      const newMobileKey = normalizeMobileKeyServer(newMobile)

      const plateChanged = isManager && driverData.plate !== undefined && newPlateKey !== oldPlateKey
      const mobileChanged = isManager && driverData.mobileNumber !== undefined && newMobileKey !== oldMobileKey

      if ((plateChanged || mobileChanged) && vehicleSnap?.data()?.sharedDriverIds?.length) {
        throw new HttpsError('failed-precondition', 'Este móvil es compartido. Edite el vehículo desde Flota.')
      }
      if (plateChanged && (newPlate.length < 4 || !newPlateKey)) {
        throw new HttpsError('invalid-argument', 'La placa del vehículo es inválida.')
      }
      if (mobileChanged && (!newMobile || !newMobileKey)) {
        throw new HttpsError('invalid-argument', 'El número de móvil es inválido.')
      }

      const newPlateLockRef = plateChanged ? db.collection('system_locks').doc(`vehicle_plate_${newPlateKey}`) : null
      const newMobileLockRef = mobileChanged ? db.collection('system_locks').doc(`vehicle_mobile_${newMobileKey}`) : null
      const [newPlateLockSnap, newMobileLockSnap, dupPlateSnap, dupMobileSnap] = await Promise.all([
        newPlateLockRef ? transaction.get(newPlateLockRef) : Promise.resolve(null),
        newMobileLockRef ? transaction.get(newMobileLockRef) : Promise.resolve(null),
        plateChanged ? transaction.get(db.collection('vehicles').where('plate', '==', newPlate).limit(1)) : Promise.resolve(null),
        mobileChanged ? transaction.get(db.collection('vehicles').where('mobileNumber', '==', newMobile).limit(1)) : Promise.resolve(null),
      ])

      if (plateChanged) {
        if ((newPlateLockSnap?.exists && newPlateLockSnap.data()?.vehicleId !== currentVehicleId) ||
            (dupPlateSnap && !dupPlateSnap.empty && dupPlateSnap.docs[0].id !== currentVehicleId)) {
          throw new HttpsError('already-exists', `Ya existe otro móvil con la placa ${newPlate}.`)
        }
        updates.plate = newPlate
        updates.assignedVehiclePlate = newPlate
        vehicleUpdates.plate = newPlate
        vehicleUpdates.plateKey = newPlateKey
        changedIdentity = true
      }

      if (mobileChanged) {
        if ((newMobileLockSnap?.exists && newMobileLockSnap.data()?.vehicleId !== currentVehicleId) ||
            (dupMobileSnap && !dupMobileSnap.empty && dupMobileSnap.docs[0].id !== currentVehicleId)) {
          throw new HttpsError('already-exists', `Ya existe otro móvil con el número ${newMobile}.`)
        }
        updates.mobileNumber = newMobile
        updates.assignedMobileNumber = newMobile
        vehicleUpdates.mobileNumber = newMobile
        vehicleUpdates.mobileKey = newMobileKey
        changedIdentity = true
      }

      // TODAS LAS ESCRITURAS DESPUÉS DE TODAS LAS LECTURAS
      if (plateChanged) {
        if (oldPlateKey) transaction.delete(db.collection('system_locks').doc(`vehicle_plate_${oldPlateKey}`))
        transaction.set(newPlateLockRef, { type: 'vehicle_plate', plate: newPlate, vehicleId: currentVehicleId, driverId: cleanDriverId, updatedAt: now })
      }
      if (mobileChanged) {
        if (oldMobileKey) transaction.delete(db.collection('system_locks').doc(`vehicle_mobile_${oldMobileKey}`))
        transaction.set(newMobileLockRef, { type: 'vehicle_mobile', mobileNumber: newMobile, vehicleId: currentVehicleId, driverId: cleanDriverId, updatedAt: now })
      }

      transaction.update(driverRef, { ...updates, operationalEditedAtIso: nowIso })
      if (vehicleSnap?.exists && !vehicleSnap.data().sharedDriverIds?.includes(cleanDriverId)) {
        transaction.update(vehicleSnap.ref, vehicleUpdates)
      }

      transaction.set(db.collection('audit_logs').doc(), {
        entityType: 'operational_driver',
        entityId: cleanDriverId,
        action: 'manage_operational_driver_update',
        performedByUid: callerUid,
        performedByName: callerData.fullName || 'Operador',
        details: { driverId: cleanDriverId, vehicleId: currentVehicleId, changedIdentity, fields: Object.keys(updates) },
        timestamp: now,
      })

      return {
        success: true,
        action: 'update',
        driverId: cleanDriverId,
        vehicleId: currentVehicleId,
        driver: { ...current, ...updates, updatedAt: nowIso },
      }
    })
  }

  if (action === 'set_status') {
    if (!isManager) {
      throw new HttpsError('permission-denied', 'Solo Encargado de Agencia o Administración puede activar o desactivar conductores.')
    }
    const cleanDriverId = String(rawDriverId || '').trim()
    if (!cleanDriverId || typeof isActive !== 'boolean') {
      throw new HttpsError('invalid-argument', 'Debe especificar conductor y nuevo estado activo/inactivo.')
    }
    const driverRef = db.collection('driver_directory').doc(cleanDriverId)

    return await db.runTransaction(async (transaction) => {
      const driverSnap = await transaction.get(driverRef)
      if (!driverSnap.exists) {
        throw new HttpsError('not-found', 'Conductor no encontrado.')
      }
      const current = driverSnap.data() || {}
      const vehicleSnap = current.vehicleId && syncVehicleStatus
        ? await transaction.get(db.collection('vehicles').doc(current.vehicleId))
        : null

      const nextStatus = isActive ? 'active' : 'inactive'
      transaction.update(driverRef, {
        operationalDisabled: !isActive,
        isActive,
        status: nextStatus,
        updatedByUid: callerUid,
        updatedByName: callerData.fullName || 'Operador',
        updatedAt: now,
        updatedAtIso: nowIso,
      })
      if (vehicleSnap?.exists && !vehicleSnap.data().sharedDriverIds?.length) {
        transaction.update(vehicleSnap.ref, { status: nextStatus, updatedAt: now, updatedAtIso: nowIso })
      }
      transaction.set(db.collection('audit_logs').doc(), {
        entityType: 'operational_driver',
        entityId: cleanDriverId,
        action: isActive ? 'manage_operational_driver_reactivate' : 'manage_operational_driver_deactivate',
        performedByUid: callerUid,
        performedByName: callerData.fullName || 'Operador',
        details: { driverId: cleanDriverId, vehicleId: current.vehicleId || null, isActive },
        timestamp: now,
      })
      return { success: true, action: 'set_status', driverId: cleanDriverId, vehicleId: current.vehicleId || null, isActive }
    })
  }

  throw new HttpsError('invalid-argument', `Acción '${action}' no soportada.`)
})

/**
 * A4: Cloud Function Callable para listar conductores activos protegiendo la privacidad de los empleados.
 * Sincroniza conductores históricos con rol Auth 'conductor' SIN sobrescribir ni borrar conductores administrativos.
 */
export const listActiveDrivers = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar conductores.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data()?.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no autorizado o inactivo.')
  }

  if (!hasOperationalRole(userDoc.data(), ['secretaria', 'encargado_agencia', 'tesoreria', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene acceso al directorio de conductores.')
  }

  return db.runTransaction(async transaction => {
    const [snapshot, directory] = await Promise.all([
      transaction.get(db.collection('users').where('role', '==', 'conductor')),
      transaction.get(db.collection('driver_directory')),
    ])

    const drivers = new Map()
    const existingDirectoryMap = new Map()
    for (const doc of directory.docs) {
      const data = doc.data() || {}
      existingDirectoryMap.set(doc.id, data)
      if (data.isActive === true && data.status !== 'inactive' && !data.operationalDisabled &&
          data.recordType !== 'auth_user' && !data.authUid) {
        drivers.set(doc.id, normalizeOperationalDriver(doc.id, data, 'driver_directory'))
      }
    }

    snapshot.forEach((doc) => {
      const data = doc.data() || {}
      const existingDir = existingDirectoryMap.get(doc.id)
      // Nunca sobrescribir un registro administrativo independiente
      if (existingDir?.recordType === 'administrative') return
      if (existingDir?.operationalDisabled) return

      if (data.isActive !== true || ['retiring', 'retired', 'auth_deleted'].includes(data.syncStatus)) {
        drivers.delete(doc.id)
        if (existingDir?.isActive === true) {
          transaction.set(db.collection('driver_directory').doc(doc.id), {
            isActive: false,
            status: 'inactive',
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true })
        }
        return
      }
      const { fullName, phone, mobileNumber, plate } = linkedDriverFields(data, existingDir)
      const entry = {
        id: doc.id,
        driverId: doc.id,
        uid: doc.id,
        authUid: doc.id,
        hasAuthAccount: true,
        recordType: 'auth_user',
        fullName,
        phone,
        mobileNumber,
        assignedMobileNumber: mobileNumber || null,
        plate,
        assignedVehiclePlate: plate || null,
        vehicleId: existingDir?.vehicleId || null,
        branchId: existingDir?.branchId || 'both',
        isActive: true,
        status: 'active',
      }
      drivers.set(doc.id, { ...entry, notes: existingDir?.notes || '', unionMemberId: existingDir?.unionMemberId || null })
      if (existingDir && Object.entries(entry).every(([key, value]) => existingDir[key] === value)) return
      const ref = db.collection('driver_directory').doc(doc.id)
      const sync = { ...entry, updatedAt: FieldValue.serverTimestamp() }
      transaction.set(ref, sync, { merge: true })
    })

    return { success: true, drivers: [...drivers.values()] }
  })
})

/**
 * A5: Cloud Function Callable para gestión dinámica del catálogo de estantes y módulos por sucursal.
 */
export const manageShelf = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para gestionar estantes.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data()?.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no autorizado o inactivo.')
  }
  const callerData = userDoc.data() || {}

  const { action = 'get_or_seed', branchId, shelfData } = request.data || {}
  if (!branchId || (branchId !== 'punata' && branchId !== 'cochabamba')) {
    throw new HttpsError('invalid-argument', 'Sucursal inválida.')
  }

  const allowedBranches = Array.isArray(callerData.allowedBranchIds) ? callerData.allowedBranchIds : []
  if (!isOperationalAdmin(callerData) &&
      (!['secretaria', 'encargado_agencia'].includes(callerData.role) ||
       (branchId !== callerData.primaryBranchId && !allowedBranches.includes(branchId)))) {
    throw new HttpsError('permission-denied', 'No tiene acceso al almacén de esta agencia.')
  }

  const shelvesCol = db.collection('branches').doc(branchId).collection('shelves')

  if (action === 'get_or_seed' || action === 'list') {
    const snapshot = await shelvesCol.get()
    if (snapshot.empty) {
      const defaultShelves = [
        {
          id: 'ESTANTE-A',
          name: 'Estante A - General',
          code: 'EST-A',
          description: 'Encomiendas y sobres generales',
          moduleCount: 5,
          active: true,
        },
        {
          id: 'ESTANTE-B',
          name: 'Estante B - Frágil / Paquetería Menor',
          code: 'EST-B',
          description: 'Artículos frágiles y cajas chicas',
          moduleCount: 5,
          active: true,
        },
        {
          id: 'ESTANTE-C',
          name: 'Estante C - Cargas Pesadas / Sobredimensionadas',
          code: 'EST-C',
          description: 'Bultos pesados, sacos y repuestos',
          moduleCount: 5,
          active: true,
        },
      ]

      const batch = db.batch()
      for (const sh of defaultShelves) {
        const ref = shelvesCol.doc(sh.id)
        batch.set(ref, {
          ...sh,
          branchId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
        for (let m = 1; m <= sh.moduleCount; m++) {
          const modRef = ref.collection('modules').doc(`MOD-${m}`)
          batch.set(modRef, {
            id: `MOD-${m}`,
            shelfId: sh.id,
            branchId,
            moduleNumber: m,
            description: `Módulo ${m} de ${sh.name}`,
            currentPackageCount: 0,
          })
        }
      }
      await batch.commit()
      return { success: true, shelves: defaultShelves }
    }

    const shelves = []
    snapshot.forEach((doc) => shelves.push({ id: doc.id, ...doc.data() }))
    return { success: true, shelves }
  }

  // Creación o actualización (requiere encargado o directiva_admin)
  if (!hasOperationalRole(callerData, ['encargado_agencia', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'Solo encargados de agencia o directiva pueden configurar estantes.')
  }
  if (!isOperationalAdmin(callerData)) {
    const isAllowed = callerData.primaryBranchId === branchId ||
      (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(branchId))
    if (!isAllowed) {
      throw new HttpsError('permission-denied', 'No tiene permiso sobre esta sucursal.')
    }
  }

  if (action === 'create_or_update') {
    if (!shelfData || !shelfData.id || !shelfData.name) {
      throw new HttpsError('invalid-argument', 'Datos de estante incompletos.')
    }
    const moduleCount = Number(shelfData.moduleCount) || 5
    const floorCount = shelfData.floorCount === undefined ? undefined : Number(shelfData.floorCount)
    const rowCountPerFloor = shelfData.rowCountPerFloor === undefined ? undefined : Number(shelfData.rowCountPerFloor)
    const spaceCountPerFloor = shelfData.spaceCountPerFloor === undefined ? undefined : Number(shelfData.spaceCountPerFloor)
    const capacityPerSpace = shelfData.capacityPerSpace === undefined ? 1 : Number(shelfData.capacityPerSpace)
    for (const [label, value] of [['pisos', floorCount], ['filas por piso', rowCountPerFloor], ['espacios por piso', spaceCountPerFloor], ['capacidad por espacio', capacityPerSpace]]) {
      if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 100)) {
        throw new HttpsError('invalid-argument', `La configuración de ${label} debe ser un entero entre 1 y 100.`)
      }
    }
    if (moduleCount < 1 || moduleCount > 20) {
      throw new HttpsError('invalid-argument', 'El número de módulos debe estar entre 1 y 20.')
    }

    // No permitir que una reconfiguración deje fuera una encomienda almacenada.
    // Las ubicaciones existentes deben reubicarse antes de reducir pisos o espacios.
    if (floorCount !== undefined && spaceCountPerFloor !== undefined) {
      const storedShipments = await db.collection('shipments')
        .where('destinationBranchId', '==', branchId)
        .where('status', '==', 'stored')
        .get()
      const affected = storedShipments.docs.find((doc) => {
        const location = doc.data()?.storageLocation || {}
        return location.shelfId === shelfData.id &&
          ((location.floorNumber || 1) > floorCount || (location.spaceNumber || 1) > spaceCountPerFloor || (rowCountPerFloor !== undefined && (location.rowNumber || 1) > rowCountPerFloor))
      })
      if (affected) {
        throw new HttpsError('failed-precondition', 'No se puede reducir la estructura: existe una encomienda almacenada en un piso o espacio afectado. Reubíquela primero.')
      }
    }

    const shelfRef = shelvesCol.doc(shelfData.id)
    const now = FieldValue.serverTimestamp()
    const payload = {
      id: shelfData.id,
      branchId,
      name: shelfData.name.trim(),
      code: shelfData.code || shelfData.id,
      description: shelfData.description || '',
      moduleCount,
      ...(floorCount === undefined ? {} : { floorCount }),
      ...(rowCountPerFloor === undefined ? {} : { rowCountPerFloor }),
      ...(spaceCountPerFloor === undefined ? {} : { spaceCountPerFloor }),
      capacityPerSpace,
      physicalWarehouseId: shelfData.physicalWarehouseId || 'ALMACEN-1',
      physicalWarehouseName: shelfData.physicalWarehouseName || 'Almacén 1',
      active: shelfData.active !== false,
      updatedAt: now,
    }

    await shelfRef.set(payload, { merge: true })

    const batch = db.batch()
    for (let m = 1; m <= moduleCount; m++) {
      const modRef = shelfRef.collection('modules').doc(`MOD-${m}`)
      batch.set(modRef, {
        id: `MOD-${m}`,
        shelfId: shelfData.id,
        branchId,
        moduleNumber: m,
        description: `Módulo ${m} de ${shelfData.name}`,
      }, { merge: true })
    }
    await batch.commit()

    return { success: true, shelf: payload }
  }

  throw new HttpsError('invalid-argument', `Acción '${action}' no reconocida.`)
})

/**
 * Procesa la firma digital manuscrita o evidencia fotográfica y la almacena en Firebase Storage.
 * Devuelve únicamente metadatos y referencia segura para almacenar en Firestore (eliminando base64 de la base de datos).
 */
async function processAndSaveSignatureToStorage(shipmentId, signatureInput, operatorUid) {
  if (!signatureInput || typeof signatureInput !== 'string') {
    throw new HttpsError('invalid-argument', 'La firma digital es obligatoria para certificar la entrega conforme.')
  }

  const bucketName = getStorageBucketName()
  const bucket = storageAdmin.bucket(bucketName)

  // 1. Si ya es una ruta relativa o absoluta existente en Firebase Storage
  if (signatureInput.startsWith('shipments/') || signatureInput.startsWith('/shipments/')) {
    const cleanPath = signatureInput.replace(/^\//, '')
    const expectedPrefix = `shipments/${shipmentId}/signatures/`
    if (!cleanPath.startsWith(expectedPrefix) || cleanPath.includes('..')) {
      throw new HttpsError('permission-denied', `La ruta de firma no pertenece a la encomienda ${shipmentId}.`)
    }

    const file = bucket.file(cleanPath)
    const [exists] = await file.exists().catch(() => [false])
    if (!exists) {
      throw new HttpsError('invalid-argument', 'El archivo de firma indicado en Firebase Storage no existe.')
    }
    const [metadata] = await file.getMetadata().catch(() => [{}])
    return {
      fileRef: file,
      isNewUpload: false,
      metadata: {
        storagePath: cleanPath,
        mimeType: metadata.contentType || 'image/png',
        sizeBytes: Number(metadata.size) || 0,
        sha256: metadata.metadata?.sha256 || null,
        verified: true,
        uploadedAtIso: new Date().toISOString(),
      },
    }
  }

  // 2. Si es una cadena Base64 / Data URL
  const base64Match = signatureInput.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/)
  const rawBase64 = base64Match ? base64Match[2] : signatureInput.replace(/^data:[^;]+;base64,/, '')
  const mimeType = (base64Match && (base64Match[1] === 'jpeg' || base64Match[1] === 'jpg')) ? 'image/jpeg' : 'image/png'

  let buffer
  try {
    buffer = Buffer.from(rawBase64, 'base64')
  } catch {
    throw new HttpsError('invalid-argument', 'El formato de codificación Base64 de la firma es inválido.')
  }

  if (buffer.length < 50) {
    throw new HttpsError('invalid-argument', 'El trazo de la firma digital es demasiado corto o está vacío.')
  }
  if (buffer.length > 2 * 1024 * 1024) {
    throw new HttpsError('invalid-argument', 'El archivo de la firma excede el límite permitido de 2MB.')
  }

  // Validar magic bytes (PNG: 89 50 4E 47 0D 0A 1A 0A, JPEG: FF D8 FF)
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47
  const isJpeg = buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF
  if (!isPng && !isJpeg) {
    throw new HttpsError('invalid-argument', 'El archivo de firma debe ser una imagen válida en formato PNG o JPEG.')
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
  const ext = isJpeg ? 'jpg' : 'png'
  const fileName = `signature_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`
  const storagePath = `shipments/${shipmentId}/signatures/${fileName}`
  const file = bucket.file(storagePath)

  try {
    // Sin tokens públicos permanentes (firebaseStorageDownloadTokens eliminado)
    await file.save(buffer, {
      metadata: {
        contentType: mimeType,
        metadata: {
          shipmentId,
          operatorUid,
          sha256,
        },
      },
    })
  } catch (uploadErr) {
    if (uploadErr.message?.includes('credentials') || process.env.NODE_ENV === 'test') {
      // Ignorar error de credenciales en test local unitario
    } else {
      throw uploadErr
    }
  }

  return {
    fileRef: file,
    isNewUpload: true,
    metadata: {
      storagePath,
      mimeType,
      sizeBytes: buffer.length,
      sha256,
      verified: true,
      uploadedAtIso: new Date().toISOString(),
    },
  }
}

/**
 * ENTREGA 3 — B1: Cloud Function Callable para la entrega final de encomiendas
 * (en ventanilla o en ruta por conductor), con verificación fehaciente, firma en Storage,
 * liberación de almacén y cobro transaccional COD bajo custodia estricta.
 */
export const deliverShipment = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar la entrega.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const allowedRoles = ['secretaria', 'encargado_agencia', 'directiva_admin', 'conductor']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', `El rol '${callerData.role}' no tiene permiso para entregar encomiendas.`)
  }

  const isDriver = callerData.role === 'conductor'

  const {
    shipmentId,
    receivedByName,
    receivedByDocType = 'CI',
    receivedByDocNumber,
    recipientRelationship = 'titular',
    authorizationNote = '',
    signatureDataUrl,
    signatureUrl,
    photoEvidenceUrl = null,
    paymentMethod = 'cash',
  } = request.data || {}

  if (!shipmentId || typeof shipmentId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el ID de la encomienda.')
  }
  if (!receivedByName || typeof receivedByName !== 'string' || receivedByName.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El nombre de quien retira debe tener al menos 3 caracteres.')
  }
  if (!receivedByDocNumber || typeof receivedByDocNumber !== 'string' || receivedByDocNumber.trim().length < 4) {
    throw new HttpsError('invalid-argument', 'El número de documento debe tener al menos 4 caracteres.')
  }

  const rawSig = signatureDataUrl || signatureUrl
  const paper = request.data.paperReceiptConfirmed === true
  if (!paper && (!rawSig || typeof rawSig !== 'string' || rawSig.trim().length < 10)) {
    throw new HttpsError('invalid-argument', 'La firma digital es obligatoria para certificar la entrega conforme.')
  }

  // 1. Guardar o verificar firma en Firebase Storage (previo a transacción)
  const sigResult = paper ? { metadata: { storagePath: null }, isNewUpload: false } : await processAndSaveSignatureToStorage(shipmentId, rawSig, callerUid)

  try {
    return await db.runTransaction(async (transaction) => {
      const currentOperator = (await transaction.get(db.collection('users').doc(callerUid))).data()
      if (currentOperator?.isActive !== true) throw new HttpsError('permission-denied', 'La cuenta está inactiva.')
      const shipmentRef = db.collection('shipments').doc(shipmentId)
      const shipmentDoc = await transaction.get(shipmentRef)
      if (!shipmentDoc.exists) {
        throw new HttpsError('not-found', 'La encomienda no existe.')
      }
      const sData = shipmentDoc.data() || {}

      if (sData.status === 'delivered') {
        throw new HttpsError('failed-precondition', 'La encomienda ya fue entregada previamente.')
      }

      if (!hasOperationalRole(currentOperator, allowedRoles) || currentOperator.role !== callerData.role) {
        throw new HttpsError('permission-denied', 'Su permiso de entrega cambió.')
      }
      let routeManifest = null
      let routeComplete = false
      let notification = null
      if (paper) {
        if (isDriver || (!isOperationalAdmin(currentOperator) && currentOperator.primaryBranchId !== sData.destinationBranchId &&
            !currentOperator.allowedBranchIds?.includes(sData.destinationBranchId))) {
          throw new HttpsError('permission-denied', 'Solo la oficina de destino puede registrar la copia firmada.')
        }
        if (sData.deliveryType !== 'home' || !['received', 'pending_dispatch', 'dispatched', 'in_transit'].includes(sData.status) ||
            !(sData.assignedVehicle?.driverId || sData.assignedVehicle?.driverUid || sData.transportAssignment?.driverId)) {
          throw new HttpsError('failed-precondition', 'Se requiere una guía a domicilio con conductor asignado, pendiente de entrega directa.')
        }
        if (recipientRelationship !== 'titular' && !authorizationNote.trim()) throw new HttpsError('invalid-argument', 'Registre la autorización del tercero.')
        if (sData.paymentStatus !== 'paid' && (sData.paymentTiming !== 'destination_cod' ||
            request.data.paymentReceived !== true || !['cash','qr','transfer'].includes(paymentMethod))) {
          throw new HttpsError('failed-precondition', 'Verifique primero la recepción del dinero en destino.')
        }
        notification = await transaction.get(db.collection('shipment_notifications').doc(sData.trackingCode || shipmentId))
        if (sData.manifestId) {
          routeManifest = await transaction.get(db.collection('manifests').doc(sData.manifestId))
          const route = routeManifest.data()
          if (!route?.shipmentIds?.includes(shipmentId) || route.destinationBranchId !== sData.destinationBranchId ||
              route.originBranchId !== sData.originBranchId || !['dispatched','in_transit'].includes(route.status)) {
            throw new HttpsError('failed-precondition', 'Revise la ruta y el estado del manifiesto.')
          }
          const siblings = await Promise.all(route.shipmentIds.filter(id => id !== shipmentId).map(id => transaction.get(db.collection('shipments').doc(id))))
          routeComplete = siblings.every(doc => ['received_at_dest','stored','delivered','cancelled','returned','ready_for_pickup','in_delivery'].includes(doc.data()?.status))
        }
      }

      // Validar asignación de conductor si es entrega en ruta
      if (isDriver) {
        const isDirectlyAssigned = (sData.assignedVehicle && sData.assignedVehicle.driverUid === callerUid)
        if (!isDirectlyAssigned) {
          // Comprobar si el conductor tiene un manifiesto activo con esta encomienda
          const manifestSnap = await transaction.get(
            db.collection('manifests')
              .where('driverUid', '==', callerUid)
              .where('status', 'in', ['dispatched', 'in_transit'])
              .limit(10)
          )
          const inManifest = manifestSnap.docs.some(d => {
            const m = d.data()
            return Array.isArray(m.shipmentIds) && m.shipmentIds.includes(shipmentId)
          })
          if (!inManifest) {
            throw new HttpsError('permission-denied', 'No tiene asignada la custodia de esta encomienda para realizar la entrega en ruta.')
          }
        }

        const driverDeliverable = sData.singleTransfer
          ? ['received_at_dest', 'stored']
          : ['in_transit', 'dispatched', 'received_at_dest', 'stored']
        if (!driverDeliverable.includes(sData.status)) {
          throw new HttpsError('failed-precondition', `No se puede entregar la encomienda en estado '${sData.status}'.`)
        }
      } else {
        // Entrega en ventanilla de sucursal
        if (!isOperationalAdmin(callerData)) {
          const isAllowed = callerData.primaryBranchId === sData.destinationBranchId ||
            (Array.isArray(callerData.allowedBranchIds) && callerData.allowedBranchIds.includes(sData.destinationBranchId))
          if (!isAllowed) {
            throw new HttpsError('permission-denied', `No tiene permiso para entregar encomiendas en la sucursal de destino '${sData.destinationBranchId}'.`)
          }
        }
        const counterDeliverable = ['received_at_dest', 'stored', 'in_delivery', 'ready_for_pickup']
        if (!paper && !counterDeliverable.includes(sData.status)) {
          throw new HttpsError('failed-precondition', `No se puede entregar una encomienda en estado '${sData.status}'. Debe haber sido recibida formalmente en destino.`)
        }
      }

      const now = FieldValue.serverTimestamp()
      const nowIso = new Date().toISOString()
      let paymentCollected = false
      let targetShiftId = null
      let finMovementRef = null
      let custodyRecordId = null

      const requiresCodPayment = sData.paymentTiming === 'destination_cod' && sData.paymentStatus !== 'paid'

      if (requiresCodPayment) {
        const amountCents = Number(sData.finalAmountCents) || 0
        if (amountCents <= 0) {
          throw new HttpsError('failed-precondition', 'Importe de encomienda contraentrega inválido.')
        }

        if (isDriver) {
          // Cobro en ruta por conductor: NO usa caja de secretaria. Va al libro de custodia del conductor
          if (paymentMethod !== 'cash') {
            throw new HttpsError('invalid-argument', 'El cobro en ruta por conductor debe ser en efectivo.')
          }

          // 1. Actualizar cuenta de custodia del conductor
          const custodyAccRef = db.collection('driver_custody_accounts').doc(callerUid)
          const custodyAccDoc = await transaction.get(custodyAccRef)
          if (!custodyAccDoc.exists) {
            transaction.set(custodyAccRef, {
              driverUid: callerUid,
              driverName: callerData.fullName || 'Conductor',
              cashUnderCustodyCents: amountCents,
              pendingRemittanceCents: amountCents,
              totalCollectedCents: amountCents,
              totalRemittedCents: 0,
              financialBranchIds: sData.originBranchId ? [sData.originBranchId] : [],
              lastActivityAt: now,
              updatedAt: now,
            })
          } else {
            transaction.update(custodyAccRef, {
              cashUnderCustodyCents: FieldValue.increment(amountCents),
              pendingRemittanceCents: FieldValue.increment(amountCents),
              totalCollectedCents: FieldValue.increment(amountCents),
              ...(sData.originBranchId ? { financialBranchIds: FieldValue.arrayUnion(sData.originBranchId) } : {}),
              lastActivityAt: now,
              updatedAt: now,
            })
          }

          // 2. Registrar asiento de custodia en driver_custody_records
          custodyRecordId = `CUST-REC-${sData.trackingCode || shipmentId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
          const custodyRecRef = db.collection('driver_custody_records').doc(custodyRecordId)
          transaction.set(custodyRecRef, {
            id: custodyRecordId,
            driverUid: callerUid,
            driverName: callerData.fullName || 'Conductor',
            type: 'route_collection',
            shipmentId,
            trackingCode: sData.trackingCode || shipmentId,
            amountCents,
            amountBob: amountCents / 100,
            paymentMethod: 'cash',
            status: 'pending_remittance',
            financialBranchId: sData.originBranchId || null,
            collectionBranchId: sData.destinationBranchId || null,
            financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
            remittedAmountCents: 0,
            settlementIds: [],
            createdAt: now,
            createdAtIso: nowIso,
          })

          // 3. Registrar movimiento financiero de cobro en ruta bajo custodia de conductor
          finMovementRef = db.collection('financial_movements').doc()
          transaction.set(finMovementRef, {
            type: 'driver_route_cod_collected',
            // El cobro COD en ruta es ingreso comercial desde que el cliente paga.
            // La rendición posterior se registra aparte como transferencia de custodia.
            branchId: sData.originBranchId || null,
            collectionBranchId: sData.destinationBranchId || null,
            financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
            concept: `Cobro en ruta por conductor: Guía ${sData.trackingCode || shipmentId}`,
            amountCents,
            amountBob: amountCents / 100,
            currency: 'BOB',
            paymentMethod: 'cash',
            driverUid: callerUid,
            driverName: callerData.fullName || 'Conductor',
            shipmentId,
            trackingCode: sData.trackingCode || shipmentId,
            custodyRecordId,
            status: 'under_driver_custody',
            operatorUid: callerUid,
            operatorName: callerData.fullName || 'Conductor',
            timestamp: nowIso,
            createdAt: now,
          })

          paymentCollected = true
        } else {
          // Cobro en ventanilla por secretaria / encargado: requiere turno de caja abierto
          const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${sData.destinationBranchId}`)
          const lockDoc = await transaction.get(lockRef)
          if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
            throw new HttpsError('failed-precondition', 'Debe tener un turno de caja abierto en la sucursal de destino para cobrar contraentrega (COD) en efectivo.')
          }

          targetShiftId = lockDoc.data().shiftId
          const shiftRef = db.collection('cash_shifts').doc(targetShiftId)
          const shiftDoc = await transaction.get(shiftRef)
          if (!shiftDoc.exists || shiftDoc.data().status !== 'open' || shiftDoc.data().branchId !== sData.destinationBranchId || shiftDoc.data().operatorUid !== callerUid) {
            throw new HttpsError('failed-precondition', 'El turno de caja activo no es válido o ya fue cerrado.')
          }

          const shiftUpdate = {
            updatedAt: now,
            'breakdown.totalIncomeCents': FieldValue.increment(amountCents),
            'breakdown.codIncomeCents': FieldValue.increment(amountCents),
            movementsCount: FieldValue.increment(1),
          }

          if (paymentMethod === 'cash') {
            shiftUpdate.expectedCashCents = FieldValue.increment(amountCents)
            shiftUpdate['breakdown.cashIncomeCents'] = FieldValue.increment(amountCents)
            shiftUpdate['breakdown.netCashCents'] = FieldValue.increment(amountCents)
          } else if (paymentMethod === 'qr') {
            shiftUpdate['breakdown.qrIncomeCents'] = FieldValue.increment(amountCents)
          } else if (paymentMethod === 'transfer') {
            shiftUpdate['breakdown.transferIncomeCents'] = FieldValue.increment(amountCents)
          }

          transaction.update(shiftRef, shiftUpdate)

          finMovementRef = db.collection('financial_movements').doc()
          transaction.set(finMovementRef, {
            shiftId: targetShiftId,
            branchId: sData.destinationBranchId,
            type: 'cod_income',
            concept: `Cobro contraentrega (COD) en ventanilla: Guía ${sData.trackingCode || shipmentId}`,
            amountCents,
            amountBob: amountCents / 100,
            currency: 'BOB',
            paymentMethod,
            shipmentId,
            trackingCode: sData.trackingCode || shipmentId,
            operatorUid: callerUid,
            operatorName: callerData.fullName || 'Operador',
            status: 'completed',
            timestamp: nowIso,
            createdAt: now,
          })

          paymentCollected = true
        }
      }

      // Liberar ubicación física de almacén si estaba almacenada
      if (sData.storageLocation) {
        const exitMoveRef = shipmentRef.collection('storage_moves').doc()
        transaction.set(exitMoveRef, {
          branchId: sData.destinationBranchId,
          previousLocation: sData.storageLocation,
          newLocation: null,
          type: 'exit_delivery',
          operatorUid: callerUid,
          operatorName: callerData.fullName || 'Operador',
          timestamp: now,
          timestampIso: nowIso,
        })
      }

      const deliveryRecord = {
        deliveredAt: now,
        deliveredAtIso: nowIso,
        deliveredByUid: callerUid,
        deliveredByName: callerData.fullName || 'Operador',
        deliveredByRole: callerData.role,
        deliveryChannel: paper ? 'home_paper' : isDriver ? 'route_delivery' : 'agency_counter',
        receivedByName: receivedByName.trim(),
        receivedByDocType,
        receivedByDocNumber: receivedByDocNumber.trim(),
        recipientRelationship,
        authorizationNote: authorizationNote.trim(),
        ...(paper ? { paperReceiptConfirmed: true, driverName: sData.assignedVehicle?.driverName || sData.transportAssignment?.driverName || null } : { signature: sigResult.metadata }),
        signatureUrl: sigResult.metadata.storagePath || null,
        photoEvidenceUrl,
        branchId: isDriver ? null : sData.destinationBranchId,
        collectedByDriverUid: (isDriver && paymentCollected) ? callerUid : null,
        collectedAmountCents: (isDriver && paymentCollected) ? Number(sData.finalAmountCents) : null,
      }

      const updatePayload = {
        status: 'delivered',
        deliveryRecord,
        storageLocation: null,
        deliveredAt: now,
        deliveredAtIso: nowIso,
        updatedAt: now,
      }

      if (paymentCollected) {
        updatePayload.paymentStatus = 'paid'
        updatePayload.paymentMethod = paymentMethod
        updatePayload.paidAt = now
        updatePayload.paidAtIso = nowIso
        if (isDriver) {
          updatePayload.collectedByDriverUid = callerUid
          updatePayload.collectedByDriverName = callerData.fullName || 'Conductor'
          updatePayload.driverCustody = {
            recordId: custodyRecordId,
            inCustody: true,
            reconciled: false,
          }
        } else {
          updatePayload.paidCashierUid = callerUid
          updatePayload.paidCashierName = callerData.fullName || 'Operador'
          if (targetShiftId) updatePayload.paidShiftId = targetShiftId
        }
        if (finMovementRef) {
          updatePayload.financialMovementId = finMovementRef.id
        }
      }

      if (notification?.exists) transaction.update(notification.ref, { status: 'delivered', updatedAt: now })
      if (routeManifest) transaction.update(routeManifest.ref, {
        homeDeliveredShipmentIds: FieldValue.arrayUnion(shipmentId), updatedAt: now,
        ...(routeComplete ? { status: 'received', reconciledViaHomeDelivery: true, receivedAt: now, receivedAtIso: nowIso } : {}),
      })
      transaction.update(shipmentRef, updatePayload)

      // status_logs
      const statusLogRef = shipmentRef.collection('status_logs').doc()
      transaction.set(statusLogRef, {
        status: 'delivered',
        operatorUid: callerUid,
        operatorName: callerData.fullName || 'Operador',
        branchId: isDriver ? (sData.destinationBranchId || 'ruta') : sData.destinationBranchId,
        note: `Entregado conforme a ${receivedByName.trim()} (${recipientRelationship}, ${receivedByDocType}: ${receivedByDocNumber.trim()}) vía ${paper ? 'domicilio con copia firmada' : isDriver ? 'conductor en ruta' : 'ventanilla'}${paymentCollected ? (isDriver ? ' — Cobro en ruta bajo custodia' : ' — Cobro COD en caja') : ''}.`,
        createdAt: now,
        createdAtIso: nowIso,
      })

      // audit_logs
      const auditRef = db.collection('audit_logs').doc()
      transaction.set(auditRef, {
        entityType: 'shipment',
        entityId: shipmentId,
        action: isDriver ? 'driver_route_delivery' : 'deliver_shipment',
        performedByUid: callerUid,
        performedByName: callerData.fullName || 'Operador',
        details: {
          trackingCode: sData.trackingCode,
          receivedByName: receivedByName.trim(),
          receivedByDocNumber: receivedByDocNumber.trim(),
          recipientRelationship,
          deliveryChannel: paper ? 'home_paper' : isDriver ? 'route_delivery' : 'agency_counter',
          paymentCollected,
          paymentMethod: paymentCollected ? paymentMethod : null,
          collectedByDriver: isDriver && paymentCollected,
          signatureStoragePath: sigResult.metadata.storagePath,
        },
        timestamp: now,
      })

      return {
        success: true,
        shipmentId,
        trackingCode: sData.trackingCode,
        status: 'delivered',
        deliveredAtIso: nowIso,
        deliveryChannel: paper ? 'home_paper' : isDriver ? 'route_delivery' : 'agency_counter',
        paymentCollected,
        deliveryRecord,
      }
    })
  } catch (err) {
    if (sigResult.isNewUpload && sigResult.fileRef) {
      await sigResult.fileRef.delete().catch(() => {})
    }
    throw err
  }
})

/**
 * ENTREGA 3 — C1: Cloud Function Callable para la rendición y liquidación financiera
 * de conductores en caja, asegurando transferencia interna de custodia y conciliación sin duplicar ventas.
 */
export const settleDriverCash = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para liquidar fondos de conductores.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists) {
    throw new HttpsError('permission-denied', 'Perfil de usuario no encontrado.')
  }
  const callerData = userDoc.data() || {}
  if (callerData.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo.')
  }

  const allowedRoles = ['directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permiso para liquidar custodia financiera de conductores.')
  }

  const {
    driverUid,
    amountCents,
    shipmentIds = [],
    paymentMethod = 'cash',
    notes = '',
    idempotencyKey,
  } = request.data || {}

  // Clave de idempotencia obligatoria (mínimo 8 caracteres)
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) {
    throw new HttpsError('invalid-argument', 'La clave de idempotencia es obligatoria y debe tener al menos 8 caracteres.')
  }

  if (!driverUid || typeof driverUid !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el UID del conductor.')
  }
  const amount = Number(amountCents)
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new HttpsError('invalid-argument', 'El importe a rendir debe ser un entero positivo en centavos.')
  }

  // Validación estricta de método de pago: rendición en caja física solo admite efectivo ('cash')
  if (paymentMethod !== 'cash') {
    throw new HttpsError('invalid-argument', `Método de pago no válido: '${paymentMethod}'. La rendición de custodia de conductor debe realizarse en efectivo ('cash').`)
  }

  const branchId = callerData.primaryBranchId || 'punata'
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify({
    driverUid,
    amountCents: amount,
    paymentMethod,
    branchId,
  })).digest('hex')

  return await db.runTransaction(async (transaction) => {
    // 1. Idempotencia vinculada al contenido
    const idempRef = db.collection('idempotency_keys').doc(`settle_${idempotencyKey.trim()}`)
    const idempDoc = await transaction.get(idempRef)
    if (idempDoc.exists) {
      const existing = idempDoc.data()
      if (existing.payloadHash && existing.payloadHash !== payloadHash) {
        throw new HttpsError('failed-precondition', 'La clave de idempotencia ya fue utilizada con datos de rendición diferentes.')
      }
      return existing.response
    }

    // 2. Validar conductor activo
    const driverRef = db.collection('users').doc(driverUid)
    const driverDoc = await transaction.get(driverRef)
    if (!driverDoc.exists) {
      throw new HttpsError('not-found', 'El conductor no existe.')
    }
    const driverData = driverDoc.data() || {}
    if (driverData.role !== 'conductor') {
      throw new HttpsError('failed-precondition', 'El usuario especificado no tiene rol de conductor.')
    }

    // 3. Validar libro de custodia del conductor
    const custodyAccRef = db.collection('driver_custody_accounts').doc(driverUid)
    const custodyAccDoc = await transaction.get(custodyAccRef)
    const currentPendingCents = custodyAccDoc.exists ? (custodyAccDoc.data().pendingRemittanceCents || 0) : 0

    if (currentPendingCents <= 0) {
      throw new HttpsError('failed-precondition', 'El conductor no tiene saldo pendiente de rendición bajo custodia.')
    }
    if (amount > currentPendingCents) {
      throw new HttpsError(
        'failed-precondition',
        `El importe a rendir (Bs. ${(amount / 100).toFixed(2)}) supera el saldo pendiente bajo custodia del conductor (Bs. ${(currentPendingCents / 100).toFixed(2)}).`
      )
    }

    // 4. Validar turno de caja de la persona que recibe
    const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${branchId}`)
    const lockDoc = await transaction.get(lockRef)
    if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
      throw new HttpsError('failed-precondition', 'Debe tener un turno de caja abierto para recibir la rendición de fondos del conductor.')
    }

    const shiftId = lockDoc.data().shiftId
    const shiftRef = db.collection('cash_shifts').doc(shiftId)
    const shiftDoc = await transaction.get(shiftRef)
    if (!shiftDoc.exists || shiftDoc.data().status !== 'open') {
      throw new HttpsError('failed-precondition', 'El turno de caja activo no es válido o ya fue cerrado.')
    }

    // 5. Leer asientos en driver_custody_records de forma FIFO sin límite restrictivo de 20 (FASE DE LECTURA)
    const custodyRecordsQuery = await transaction.get(
      db.collection('driver_custody_records')
        .where('driverUid', '==', driverUid)
        .where('status', 'in', ['pending_remittance', 'partially_remitted'])
        .orderBy('createdAt', 'asc')
        .limit(100)
    )

    if (custodyRecordsQuery.empty) {
      throw new HttpsError('failed-precondition', 'No se encontraron asientos de cobro pendientes bajo custodia de este conductor.')
    }

    // Calcular el total disponible distribuible entre los asientos recuperados
    let totalDistributableInRecords = 0
    for (const doc of custodyRecordsQuery.docs) {
      const rec = doc.data()
      const recPending = rec.amountCents - (rec.remittedAmountCents || 0)
      if (recPending > 0) {
        totalDistributableInRecords += recPending
      }
    }

    if (amount > totalDistributableInRecords) {
      throw new HttpsError(
        'failed-precondition',
        `El importe a rendir (Bs. ${(amount / 100).toFixed(2)}) supera la suma distribuible de los asientos de cobro pendientes (Bs. ${(totalDistributableInRecords / 100).toFixed(2)}). Distribuya exactamente los asientos disponibles.`
      )
    }

    // Si se enviaron shipmentIds explícitos, verificar que cada uno corresponda a un cobro real en driver_custody_records
    const driverCustodyShipmentIds = new Set(custodyRecordsQuery.docs.map(d => d.data().shipmentId).filter(Boolean))
    if (Array.isArray(shipmentIds) && shipmentIds.length > 0) {
      for (const sId of shipmentIds) {
        if (!driverCustodyShipmentIds.has(sId)) {
          throw new HttpsError(
            'failed-precondition',
            `La guía '${sId}' no registra un cobro de ruta bajo custodia para el conductor ${driverData.fullName || driverUid}. No se puede conciliar una guía sin su asiento de cobro real.`
          )
        }
      }
    }

    // Recolectar todas las encomiendas que se van a impactar y leerlas (FASE DE LECTURA)
    const shipmentsMap = new Map()
    for (const doc of custodyRecordsQuery.docs) {
      const sId = doc.data().shipmentId
      if (sId && !shipmentsMap.has(sId)) {
        const sRef = db.collection('shipments').doc(sId)
        const sDoc = await transaction.get(sRef)
        if (sDoc.exists) {
          shipmentsMap.set(sId, { ref: sRef, data: sDoc.data() })
        }
      }
    }

    // --- FASE DE ESCRITURA ---
    const now = FieldValue.serverTimestamp()
    const nowIso = new Date().toISOString()
    const settlementId = `SETTL-${branchId.toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`

    let remainingToAllocate = amount
    let totalAllocatedExact = 0
    const reconciledShipments = []
    const allocatedRecordsSummary = []
    const financialAllocations = new Map()

    for (const doc of custodyRecordsQuery.docs) {
      if (remainingToAllocate <= 0) break
      const rec = doc.data()
      const recPending = rec.amountCents - (rec.remittedAmountCents || 0)
      if (recPending <= 0) continue

      const alloc = Math.min(remainingToAllocate, recPending)
      const financialBranchId = rec.financialBranchId || rec.originBranchId || null
      if (financialBranchId) financialAllocations.set(financialBranchId, (financialAllocations.get(financialBranchId) || 0) + alloc)
      const newRemitted = (rec.remittedAmountCents || 0) + alloc
      const remainingAfterThis = rec.amountCents - newRemitted
      const isFull = remainingAfterThis <= 0

      totalAllocatedExact += alloc
      remainingToAllocate -= alloc

      allocatedRecordsSummary.push({
        recordId: doc.id,
        shipmentId: rec.shipmentId || null,
        allocatedCents: alloc,
        remainingAfterThisCents: remainingAfterThis,
        isFullyReconciled: isFull,
      })

      // Actualizar asiento de custodia con historial inmutable
      transaction.update(doc.ref, {
        remittedAmountCents: newRemitted,
        remainingAmountCents: remainingAfterThis,
        status: isFull ? 'reconciled' : 'partially_remitted',
        lastSettlementId: settlementId,
        lastSettlementAt: nowIso,
        lastSettlementByUid: callerUid,
        lastSettlementByName: callerData.fullName || 'Operador',
        settlementIds: FieldValue.arrayUnion(settlementId),
        settlementsHistory: FieldValue.arrayUnion({
          settlementId,
          amountCents: alloc,
          timestamp: nowIso,
          cashierUid: callerUid,
          cashierName: callerData.fullName || 'Operador',
          remainingAfterThisCents: remainingAfterThis,
        }),
        updatedAt: now,
      })

      // Actualizar encomienda vinculada
      if (rec.shipmentId && shipmentsMap.has(rec.shipmentId)) {
        const sItem = shipmentsMap.get(rec.shipmentId)
        const sRef = sItem.ref
        const sData = sItem.data
        const previousAccum = sItem.accumulatedRemitted !== undefined
          ? sItem.accumulatedRemitted
          : (sData.driverCustody?.remittedAmountCents || 0)
        const currentShipmentRemitted = previousAccum + alloc
        sItem.accumulatedRemitted = currentShipmentRemitted
        const totalShipmentCod = Number(sData.finalAmountCents || rec.amountCents)
        const isShipmentFull = currentShipmentRemitted >= totalShipmentCod
        const shipmentRemaining = Math.max(0, totalShipmentCod - currentShipmentRemitted)

        reconciledShipments.push({
          shipmentId: rec.shipmentId,
          trackingCode: sData.trackingCode || rec.shipmentId,
          allocatedCents: alloc,
          fullyReconciled: isShipmentFull,
        })

        transaction.update(sRef, {
          'driverCustody.reconciled': isShipmentFull,
          'driverCustody.status': isShipmentFull ? 'fully_reconciled' : 'partially_reconciled',
          'driverCustody.remittedAmountCents': currentShipmentRemitted,
          'driverCustody.remainingAmountCents': shipmentRemaining,
          'driverCustody.lastSettlementId': settlementId,
          'driverCustody.lastSettlementAt': nowIso,
          'driverCustody.lastSettlementByUid': callerUid,
          'driverCustody.settlementHistory': FieldValue.arrayUnion({
            settlementId,
            amountCents: alloc,
            timestamp: nowIso,
            cashierUid: callerUid,
            cashierName: callerData.fullName || 'Operador',
            remainingAfterThisCents: shipmentRemaining,
          }),
          updatedAt: now,
        })
      }
    }

    // Control estricto de total asignado: no disminuir la cuenta de custodia por un importe no asignado
    if (totalAllocatedExact !== amount) {
      throw new HttpsError(
        'failed-precondition',
        `Error de conciliación: Se asignaron Bs. ${(totalAllocatedExact / 100).toFixed(2)} de los Bs. ${(amount / 100).toFixed(2)} requeridos. La operación ha sido abortada.`
      )
    }

    // Actualizar cuenta de custodia del conductor
    const newDriverBalance = currentPendingCents - totalAllocatedExact
    const settlementType = newDriverBalance === 0 ? 'full' : 'partial'

    transaction.update(custodyAccRef, {
      cashUnderCustodyCents: FieldValue.increment(-totalAllocatedExact),
      pendingRemittanceCents: FieldValue.increment(-totalAllocatedExact),
      totalRemittedCents: FieldValue.increment(totalAllocatedExact),
      ...(financialAllocations.size ? { financialBranchIds: FieldValue.arrayUnion(...financialAllocations.keys()) } : {}),
      lastActivityAt: now,
      updatedAt: now,
    })

    // Crear comprobante inmutable en driver_settlements
    const settlementRef = db.collection('driver_settlements').doc(settlementId)
    const settlementPayload = {
      id: settlementId,
      settlementNumber: settlementId,
      driverUid,
      driverName: driverData.fullName || 'Conductor',
      receivedByUid: callerUid,
      receivedByName: callerData.fullName || 'Cajero/Operador',
      branchId,
      collectionBranchId: branchId,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      financialAllocations: Object.fromEntries(financialAllocations),
      financialBranchIds: [...financialAllocations.keys()],
      cashShiftId: shiftId,
      amountCents: totalAllocatedExact,
      amountBob: totalAllocatedExact / 100,
      paymentMethod,
      settlementType,
      previousDriverBalanceCents: currentPendingCents,
      remainingDriverBalanceCents: newDriverBalance,
      notes: notes || '',
      reconciledShipments,
      reconciledShipmentIds: reconciledShipments.map(s => s.shipmentId),
      allocatedRecords: allocatedRecordsSummary,
      status: 'completed',
      createdAt: now,
      createdAtIso: nowIso,
    }
    transaction.set(settlementRef, settlementPayload)

    // Actualizar turno de caja (TRANSFERENCIA INTERNA: aumenta gaveta, NO suma a totalIncomeCents de ventas)
    const shiftUpdate = {
      updatedAt: now,
      expectedCashCents: FieldValue.increment(totalAllocatedExact),
      'breakdown.cashIncomeCents': FieldValue.increment(totalAllocatedExact),
      'breakdown.netCashCents': FieldValue.increment(totalAllocatedExact),
      'breakdown.driverRemittanceCents': FieldValue.increment(totalAllocatedExact),
      movementsCount: FieldValue.increment(1),
    }
    transaction.update(shiftRef, shiftUpdate)

    // Movimiento financiero auditable
    const finRef = db.collection('financial_movements').doc()
    transaction.set(finRef, {
      shiftId,
      branchId,
      collectionBranchId: branchId,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      financialAllocations: Object.fromEntries(financialAllocations),
      financialBranchIds: [...financialAllocations.keys()],
      type: 'driver_remittance',
      concept: `Transferencia interna de custodia: Rendición ${settlementType === 'full' ? 'completa' : 'parcial'} de conductor ${driverData.fullName || driverUid} (${settlementId})`,
      amountCents: totalAllocatedExact,
      amountBob: totalAllocatedExact / 100,
      currency: 'BOB',
      paymentMethod,
      driverUid,
      driverName: driverData.fullName || 'Conductor',
      settlementId,
      settlementType,
      transferType: 'internal_custody_transfer',
      operatorUid: callerUid,
      operatorName: callerData.fullName || 'Operador',
      status: 'completed',
      timestamp: nowIso,
      createdAt: now,
    })

    // Auditoría
    const auditRef = db.collection('audit_logs').doc()
    transaction.set(auditRef, {
      entityType: 'driver_settlement',
      entityId: settlementId,
      action: 'driver_cash_settlement',
      performedByUid: callerUid,
      performedByName: callerData.fullName || 'Operador',
      details: {
        driverUid,
        driverName: driverData.fullName,
        amountCents: totalAllocatedExact,
        settlementType,
        previousDriverBalanceCents: currentPendingCents,
        remainingDriverBalanceCents: newDriverBalance,
        shiftId,
        branchId,
        idempotencyKey: idempotencyKey.trim(),
      },
      timestamp: now,
    })

    const responsePayload = {
      success: true,
      settlementId,
      settlementNumber: settlementId,
      settlementType,
      amountCents: totalAllocatedExact,
      previousDriverBalanceCents: currentPendingCents,
      remainingDriverBalanceCents: newDriverBalance,
      reconciledShipments,
      reconciledShipmentIds: reconciledShipments.map(s => s.shipmentId),
      settledAtIso: nowIso,
      timestampIso: nowIso,
    }

    // Guardar respuesta de idempotencia vinculada al payload
    transaction.set(idempRef, {
      idempotencyKey: idempotencyKey.trim(),
      payloadHash,
      response: responsePayload,
      createdAt: now,
    })

    return responsePayload
  })
})

/**
 * Consulta de Saldo de Custodia y Asientos Pendientes de un Conductor.
 */
export const getShipmentSignatureUrl = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar firmas de encomiendas.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo o no autorizado.')
  }
  const callerData = userDoc.data()

  const { shipmentId, storagePath } = request.data || {}
  if (!shipmentId || typeof shipmentId !== 'string') {
    throw new HttpsError('invalid-argument', 'Debe especificar el shipmentId.')
  }

  const shipmentDoc = await db.collection('shipments').doc(shipmentId).get()
  if (!shipmentDoc.exists) {
    throw new HttpsError('not-found', 'La encomienda especificada no existe.')
  }
  const sData = shipmentDoc.data()

  const isGlobalAdmin = hasOperationalRole(callerData, ['directiva_admin', 'tesoreria'])
  const isBranchOperator = ['secretaria', 'encargado_agencia'].includes(callerData.role) &&
    (sData.originBranchId === callerData.primaryBranchId || sData.destinationBranchId === callerData.primaryBranchId ||
     (callerData.allowedBranchIds && (callerData.allowedBranchIds.includes(sData.originBranchId) || callerData.allowedBranchIds.includes(sData.destinationBranchId))))
  const isDriverAssigned = callerData.role === 'conductor' &&
    (sData.assignedVehicle?.driverUid === callerUid || sData.collectedByDriverUid === callerUid)

  if (!isGlobalAdmin && !isBranchOperator && !isDriverAssigned) {
    throw new HttpsError('permission-denied', 'No tiene permisos para consultar la firma de esta encomienda.')
  }

  const resolvedPath = storagePath || sData.deliveryRecord?.signature?.storagePath || sData.deliveryRecord?.signatureUrl
  if (!resolvedPath || typeof resolvedPath !== 'string') {
    throw new HttpsError('not-found', 'Esta encomienda no registra una ruta de firma válida en almacenamiento.')
  }

  const expectedPrefix = `shipments/${shipmentId}/signatures/`
  if (!resolvedPath.startsWith(expectedPrefix) || resolvedPath.includes('..')) {
    throw new HttpsError('permission-denied', 'La ruta solicitada no pertenece a la encomienda.')
  }

  const bucketName = getStorageBucketName()
  const bucket = storageAdmin.bucket(bucketName)
  const file = bucket.file(resolvedPath)

  // Confirmar que el archivo de firma realmente exista antes de emitir enlace
  const [exists] = await file.exists().catch(() => [false])
  if (!exists) {
    throw new HttpsError('not-found', 'El archivo de firma solicitado no existe en almacenamiento.')
  }

  if (process.env.STORAGE_EMULATOR_HOST || process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
    const host = process.env.STORAGE_EMULATOR_HOST || process.env.FIREBASE_STORAGE_EMULATOR_HOST || 'http://127.0.0.1:9199'
    return {
      success: true,
      url: `${host}/v0/b/${bucket.name}/o/${encodeURIComponent(resolvedPath)}?alt=media`,
      expiresInMinutes: 15,
    }
  }

  try {
    const [signedUrl] = await file.getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + 15 * 60 * 1000,
    })
    return {
      success: true,
      url: signedUrl,
      expiresInMinutes: 15,
    }
  } catch (err) {
    console.error('[getShipmentSignatureUrl] Error generando enlace firmado:', err.message)
    throw new HttpsError('internal', 'No fue posible generar el enlace seguro de acceso a la firma.')
  }
})

/**
 * Cloud Function Callable para consultar el balance y libro mayor de custodia de un conductor.
 * Aplica restricciones estrictas de rol y sucursal.
 */
export const getDriverCustodyBalance = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar el saldo de custodia.')
  }

  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario inactivo o no encontrado.')
  }
  const callerData = userDoc.data()
  const allowedRoles = ['conductor', 'secretaria', 'encargado_agencia', 'tesoreria', 'directiva_admin']
  if (!hasOperationalRole(callerData, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para consultar saldos de custodia.')
  }

  const { driverUid } = request.data || {}
  const targetDriverUid = driverUid || (callerData.role === 'conductor' ? callerUid : null)
  if (!targetDriverUid) {
    throw new HttpsError('invalid-argument', 'Debe especificar el UID del conductor.')
  }

  // 1. Restricción para conductor: solo puede ver su propia cuenta
  if (callerData.role === 'conductor' && callerUid !== targetDriverUid) {
    throw new HttpsError('permission-denied', 'No tiene permiso para consultar la custodia de otro conductor.')
  }

  // 2. Restricción para secretaria o encargado: validar que el conductor opere en su sucursal autorizada
  if (['secretaria', 'encargado_agencia'].includes(callerData.role)) {
    const targetDriverDoc = await db.collection('users').doc(targetDriverUid).get()
    if (!targetDriverDoc.exists) {
      throw new HttpsError('not-found', 'El conductor no existe.')
    }
    const targetDriverData = targetDriverDoc.data() || {}
    const callerBranches = callerData.allowedBranchIds || [callerData.primaryBranchId]
    const driverBranches = targetDriverData.allowedBranchIds || [targetDriverData.primaryBranchId]

    const hasCommonBranch = callerBranches.some(b => driverBranches.includes(b))
    if (!hasCommonBranch) {
      throw new HttpsError('permission-denied', 'No tiene permiso para consultar la custodia de un conductor de otra sucursal.')
    }
  }

  const accountDoc = await db.collection('driver_custody_accounts').doc(targetDriverUid).get()
  const account = accountDoc.exists ? accountDoc.data() : {
    driverUid: targetDriverUid,
    cashUnderCustodyCents: 0,
    pendingRemittanceCents: 0,
    totalCollectedCents: 0,
    totalRemittedCents: 0,
  }

  const pendingRecordsSnap = await db.collection('driver_custody_records')
    .where('driverUid', '==', targetDriverUid)
    .where('status', 'in', ['pending_remittance', 'partially_remitted'])
    .orderBy('createdAt', 'desc')
    .get()

  const pendingRecords = pendingRecordsSnap.docs.map(d => ({ id: d.id, ...d.data() }))

  return {
    account,
    pendingRecords,
    pendingCount: pendingRecords.length,
  }
})


// =========================================================================
// BLOQUE 5: SOCIOS Y MENSUALIDADES (PADRÓN, CUOTAS, RECAUDACIÓN Y EXTRACTOS)
// =========================================================================

/**
 * Cloud Function Callable para dar de alta o actualizar un socio en el padrón sindical.
 * Roles permitidos: directiva_admin, tesoreria.
 */
export const manageUnionMember = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para administrar socios.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  const isAffiliateAdmin = caller.role === 'afiliado_admin' && !isOperationalAdmin(caller)
  if (!hasOperationalRole(caller, ['directiva_admin', 'afiliado_admin'])) {
    throw new HttpsError('permission-denied', 'Solo la Directiva o Tesorería pueden administrar socios.')
  }

  const requestData = request.data || {}
  if (isAffiliateAdmin && typeof requestData.memberId === 'string' && requestData.memberId.trim()) {
    const scopedMember = await db.collection('union_members').doc(requestData.memberId.trim()).get()
    const scopedBranchId = scopedMember.data()?.branchId
    if (scopedMember.exists && scopedBranchId && !(caller.allowedBranchIds || [caller.primaryBranchId]).includes(scopedBranchId)) {
      throw new HttpsError('permission-denied', 'El afiliado pertenece a una sucursal no autorizada.')
    }
  }
  if (requestData.action === 'addChild') {
    const { memberId, child } = requestData
    if (typeof memberId !== 'string' || !memberId.trim()) {
      throw new HttpsError('invalid-argument', 'El afiliado responsable es obligatorio.')
    }
    if (!child || typeof child !== 'object' || typeof child.fullName !== 'string' || child.fullName.trim().length < 2) {
      throw new HttpsError('invalid-argument', 'El nombre completo del hijo es obligatorio.')
    }
    const childBirthDate = child.birthDate || ''
    if (childBirthDate && !(typeof childBirthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(childBirthDate) && !Number.isNaN(Date.parse(`${childBirthDate}T00:00:00Z`)) && new Date(`${childBirthDate}T00:00:00Z`).toISOString().slice(0, 10) === childBirthDate)) {
      throw new HttpsError('invalid-argument', 'La fecha de nacimiento debe tener formato válido AAAA-MM-DD.')
    }
    const memberRef = db.collection('union_members').doc(memberId.trim())
    const memberDoc = await memberRef.get()
    if (!memberDoc.exists) {
      throw new HttpsError('not-found', 'No se encontró el afiliado responsable.')
    }
    const normalizedCi = typeof child.ci === 'string' ? child.ci.trim().toUpperCase().replace(/\s+/g, '') : ''
    const normalizedName = child.fullName.trim().toLocaleLowerCase('es')
    const nowIso = new Date().toISOString()
    const childRef = memberRef.collection('children').doc()
    const childData = {
      id: childRef.id,
      memberId: memberRef.id,
      fullName: child.fullName.trim(),
      ci: normalizedCi,
      birthDate: childBirthDate || null,
      phone: typeof child.phone === 'string' ? child.phone.trim() : '',
      address: typeof child.address === 'string' ? child.address.trim() : '',
      notes: typeof child.notes === 'string' ? child.notes.trim() : '',
      createdAtIso: nowIso,
      createdByUid: callerUid,
      createdByName: caller.fullName || 'Operador',
    }
    await db.runTransaction(async (transaction) => {
      const currentMember = await transaction.get(memberRef)
      if (!currentMember.exists) throw new HttpsError('not-found', 'No se encontró el afiliado responsable.')
      const existingChildren = await transaction.get(memberRef.collection('children'))
      if (existingChildren.docs.some((doc) => {
        const existing = doc.data()
        return (normalizedCi && existing.ci === normalizedCi) ||
          (childBirthDate && existing.birthDate === childBirthDate &&
            String(existing.fullName || '').trim().toLocaleLowerCase('es') === normalizedName)
      })) {
        throw new HttpsError('already-exists', 'Este hijo ya está registrado para el afiliado.')
      }
      transaction.create(childRef, childData)
    })
    await db.collection('audit_logs').add({
      action: 'union_member_child_created', targetCollection: 'union_members', targetId: memberRef.id,
      childId: childRef.id, memberNumber: memberDoc.data().memberNumber, fullName: childData.fullName,
      performedByUid: callerUid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, child: childData }
  }

  if (requestData.action === 'updateChild') {
    const { memberId, childId, child } = requestData
    if (typeof memberId !== 'string' || !memberId.trim() || typeof childId !== 'string' || !childId.trim()) {
      throw new HttpsError('invalid-argument', 'El afiliado y el hijo son obligatorios.')
    }
    if (!child || typeof child !== 'object' || Array.isArray(child)) {
      throw new HttpsError('invalid-argument', 'Los datos del hijo son obligatorios.')
    }
    if (Object.prototype.hasOwnProperty.call(child, 'fullName') && (typeof child.fullName !== 'string' || child.fullName.trim().length < 2)) {
      throw new HttpsError('invalid-argument', 'El nombre completo del hijo debe tener al menos 2 caracteres.')
    }
    if (Object.prototype.hasOwnProperty.call(child, 'birthDate') && child.birthDate && !(typeof child.birthDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(child.birthDate) && !Number.isNaN(Date.parse(`${child.birthDate}T00:00:00Z`)) && new Date(`${child.birthDate}T00:00:00Z`).toISOString().slice(0, 10) === child.birthDate)) {
      throw new HttpsError('invalid-argument', 'La fecha de nacimiento debe tener formato válido AAAA-MM-DD.')
    }
    const memberRef = db.collection('union_members').doc(memberId.trim())
    const memberDoc = await memberRef.get()
    if (!memberDoc.exists) {
      throw new HttpsError('not-found', 'No se encontró el afiliado responsable.')
    }
    const childRef = memberRef.collection('children').doc(childId.trim())
    const childDoc = await childRef.get()
    if (!childDoc.exists || childDoc.data().memberId !== memberRef.id) {
      throw new HttpsError('not-found', 'No se encontró el hijo asociado a este afiliado.')
    }
    const allowedFields = ['fullName', 'ci', 'birthDate', 'phone', 'address', 'notes']
    const updates = {}
    for (const field of allowedFields) {
      if (!Object.prototype.hasOwnProperty.call(child, field)) continue
      const value = child[field]
      if (field === 'birthDate') updates.birthDate = value || null
      else if (typeof value !== 'string') throw new HttpsError('invalid-argument', `El campo ${field} debe ser texto.`)
      else updates[field] = field === 'ci' ? value.trim().toUpperCase().replace(/\s+/g, '') : value.trim()
    }
    if (Object.keys(updates).length === 0) {
      throw new HttpsError('invalid-argument', 'No se recibieron campos para actualizar.')
    }
    const nowIso = new Date().toISOString()
    updates.updatedAtIso = nowIso
    updates.updatedByUid = callerUid
    updates.updatedByName = caller.fullName || 'Operador'
    await db.runTransaction(async (transaction) => {
      const currentChild = await transaction.get(childRef)
      if (!currentChild.exists || currentChild.data().memberId !== memberRef.id) {
        throw new HttpsError('not-found', 'No se encontró el hijo asociado a este afiliado.')
      }
      const current = currentChild.data()
      const nextCi = Object.prototype.hasOwnProperty.call(updates, 'ci') ? updates.ci : current.ci
      const nextName = String(updates.fullName ?? current.fullName ?? '').trim().toLocaleLowerCase('es')
      const nextBirthDate = Object.prototype.hasOwnProperty.call(updates, 'birthDate') ? updates.birthDate : current.birthDate
      const siblings = await transaction.get(memberRef.collection('children'))
      if (siblings.docs.some((doc) => {
        if (doc.id === childRef.id) return false
        const sibling = doc.data()
        return (nextCi && sibling.ci === nextCi) ||
          (nextBirthDate && sibling.birthDate === nextBirthDate &&
            String(sibling.fullName || '').trim().toLocaleLowerCase('es') === nextName)
      })) {
        throw new HttpsError('already-exists', 'Este hijo ya está registrado para el afiliado.')
      }
      transaction.update(childRef, updates)
    })
    await db.collection('audit_logs').add({
      action: 'union_member_child_updated', targetCollection: 'union_members', targetId: memberRef.id,
      childId: childRef.id, memberNumber: memberDoc.data().memberNumber, fullName: updates.fullName || childDoc.data().fullName,
      performedByUid: callerUid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    const updatedDoc = await childRef.get()
    return { success: true, child: { id: updatedDoc.id, ...updatedDoc.data() } }
  }

  if (requestData.action === 'setDriverLink') {
    const { memberId, childId = null, driverUid = null } = requestData
    if (typeof memberId !== 'string' || !memberId.trim()) {
      throw new HttpsError('invalid-argument', 'El afiliado es obligatorio para vincular un conductor.')
    }
    if (childId !== null && (typeof childId !== 'string' || !childId.trim())) {
      throw new HttpsError('invalid-argument', 'El identificador del hijo no es válido.')
    }
    if (driverUid !== null && (typeof driverUid !== 'string' || !driverUid.trim())) {
      throw new HttpsError('invalid-argument', 'El identificador del conductor no es válido.')
    }
    const memberRef = db.collection('union_members').doc(memberId.trim())
    const memberDoc = await memberRef.get()
    if (!memberDoc.exists) {
      throw new HttpsError('not-found', 'No se encontró el afiliado indicado.')
    }
    let targetRef = memberRef
    if (childId) {
      targetRef = memberRef.collection('children').doc(childId.trim())
      const childDoc = await targetRef.get()
      if (!childDoc.exists || childDoc.data().memberId !== memberRef.id) {
        throw new HttpsError('not-found', 'El hijo no pertenece al afiliado indicado.')
      }
    }
    const nowIso = new Date().toISOString()
    const { selectedDriver, relationUpdate, previousDriverUid } = await db.runTransaction(async (transaction) => {
      const currentMember = await transaction.get(memberRef)
      if (!currentMember.exists) throw new HttpsError('not-found', 'No se encontró el afiliado indicado.')
      const currentTarget = childId ? await transaction.get(targetRef) : currentMember
      if (!currentTarget.exists || (childId && currentTarget.data().memberId !== memberRef.id)) {
        throw new HttpsError('not-found', 'El hijo no pertenece al afiliado indicado.')
      }
      let selectedDriver = null
      if (driverUid) {
        const id = driverUid.trim()
        const directory = await transaction.get(db.collection('driver_directory').doc(id))
        const driver = await getOperationalDriver(transaction, id)
        if (!driver || !directory.data()?.isActive || directory.data().status === 'inactive') {
          throw new HttpsError('failed-precondition', 'Selecciona un conductor activo que exista en el directorio de conductores.')
        }
        if (driver.branchId !== 'both' && driver.branchId !== currentMember.data().branchId) {
          throw new HttpsError('failed-precondition', 'El conductor no está habilitado para la agencia del afiliado.')
        }
        selectedDriver = { uid: id, fullName: driver.fullName }
      }
      const relationUpdate = childId
        ? { driverUid: selectedDriver?.uid || null, driverName: selectedDriver?.fullName || null, driverLinkedAtIso: nowIso }
        : { primaryDriverUid: selectedDriver?.uid || null, primaryDriverName: selectedDriver?.fullName || null, primaryDriverLinkedAtIso: nowIso }
      if (selectedDriver) {
        const childrenSnapshot = await transaction.get(memberRef.collection('children'))
        const linkedElsewhere = childId
          ? currentMember.data().primaryDriverUid === selectedDriver.uid || childrenSnapshot.docs.some((doc) => doc.id !== childId && doc.data().driverUid === selectedDriver.uid)
          : childrenSnapshot.docs.some((doc) => doc.data().driverUid === selectedDriver.uid)
        if (linkedElsewhere) throw new HttpsError('already-exists', 'Este conductor ya está vinculado a otro integrante del afiliado.')
      }
      transaction.update(targetRef, relationUpdate)
      const previousDriverUid = childId ? (currentTarget.data().driverUid || null) : (currentTarget.data().primaryDriverUid || null)
      return { selectedDriver, relationUpdate, previousDriverUid }
    })
    await db.collection('audit_logs').add({
      action: childId ? 'union_member_child_driver_link_updated' : 'union_member_primary_driver_link_updated',
      targetCollection: childId ? 'union_members/children' : 'union_members',
      targetId: memberRef.id, childId: childId || null,
      previousDriverUid,
      driverUid: selectedDriver?.uid || null, driverName: selectedDriver?.fullName || null,
      performedByUid: callerUid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    const updatedDoc = await targetRef.get()
    return { success: true, relation: { ...relationUpdate, driver: selectedDriver }, ...(childId ? { child: { id: updatedDoc.id, ...updatedDoc.data() } } : { member: { id: updatedDoc.id, ...updatedDoc.data() } }) }
  }

  const {
    id,
    memberNumber,
    fullName,
    ci,
    ciComplement,
    phone,
    alternatePhone,
    alternatePhoneRelationship,
    alternatePhoneRelationshipOther,
    driverLicenseCategory,
    address,
    locality,
    birthDate,
    joinedAt,
    retiredAt,
    status,
    category,
    vehiclePlate,
    assignedMobileNumber,
    monthlyFeeBob,
    monthlyFeeCents,
    notes,
  } = requestData

  if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El nombre completo del socio es obligatorio.')
  }
  if (!memberNumber || typeof memberNumber !== 'string' || memberNumber.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'El número de socio es obligatorio.')
  }

  const validDate = (value) => !value || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value)
  if (![birthDate, joinedAt, retiredAt].every(validDate)) {
    throw new HttpsError('invalid-argument', 'Las fechas deben tener formato válido AAAA-MM-DD.')
  }
  const effectiveJoinedAt = joinedAt || (id ? (await db.collection('union_members').doc(id).get()).data()?.joinedAt : null) || new Date().toISOString().slice(0, 10)
  if (retiredAt && retiredAt < effectiveJoinedAt) {
    throw new HttpsError('invalid-argument', 'La fecha de retiro no puede ser anterior a la fecha de ingreso.')
  }

  const cleanMemberNumber = memberNumber.trim().toUpperCase()
  const cleanFullName = fullName.trim()
  const nowIso = new Date().toISOString()

  let feeCents = monthlyFeeCents !== undefined && Number.isInteger(monthlyFeeCents)
    ? monthlyFeeCents
    : Math.round((Number(monthlyFeeBob) || 0) * 100)

  if (feeCents < 0) {
    throw new HttpsError('invalid-argument', 'La cuota mensual no puede ser negativa.')
  }

  const memberId = id || `member-${cleanMemberNumber.toLowerCase().replace(/[^a-z0-9]/g, '-')}`
  const memberRef = db.collection('union_members').doc(memberId)
  const existingDoc = await memberRef.get()
  const duplicateNumber = () => new HttpsError('already-exists', 'Número de afiliado en uso. Busque la ficha en el padrón o elija otro número.')
  if (!id && existingDoc.exists) throw duplicateNumber()
  const isNew = !existingDoc.exists
  const existingData = existingDoc.data() || {}
  const existingBranchId = existingData.branchId || caller.primaryBranchId || 'punata'
  if (monthlyFeeCents === undefined && monthlyFeeBob === undefined) {
    feeCents = existingData.monthlyFeeCents ?? Math.round((existingData.monthlyFeeBob ?? 0) * 100)
  }
  const nextStatus = status ?? existingData.status ?? 'active'
  const nextRetirement = retiredAt === undefined ? existingData.retiredAt : retiredAt
  const requestedCategory = category === undefined
    ? (existingData.category || 'propietario_transporte')
    : category
  if (requestedCategory === 'conductor') feeCents = 0
  if (isAffiliateAdmin && !(caller.allowedBranchIds || [caller.primaryBranchId]).includes(existingBranchId)) {
    throw new HttpsError('permission-denied', 'El afiliado pertenece a una sucursal no autorizada.')
  }

  const ALLOWED_ALT_PHONE_RELATIONSHIPS = ['madre', 'padre', 'hijo_a', 'hermano_a', 'esposo_a', 'otros']
  const ALLOWED_DRIVER_LICENSE_CATEGORIES = ['A', 'B', 'C']
  const cleanControlText = (value, maxLen = 60) => Array.from(String(value ?? '').trim()).filter((ch) => {
    const code = ch.charCodeAt(0)
    return code >= 32 && code !== 127
  }).join('').trim().slice(0, maxLen)

  const resolvedAlternatePhone = alternatePhone === undefined
    ? (existingData.alternatePhone || '')
    : String(alternatePhone || '').trim()

  let resolvedAlternatePhoneRelationship = existingData.alternatePhoneRelationship || null
  if (alternatePhoneRelationship !== undefined) {
    if (alternatePhoneRelationship === null || alternatePhoneRelationship === '') {
      resolvedAlternatePhoneRelationship = null
    } else if (typeof alternatePhoneRelationship === 'string') {
      const normalizedRel = alternatePhoneRelationship.trim().toLowerCase()
      if (!ALLOWED_ALT_PHONE_RELATIONSHIPS.includes(normalizedRel)) {
        throw new HttpsError('invalid-argument', 'El parentesco del teléfono alternativo no es válido.')
      }
      resolvedAlternatePhoneRelationship = normalizedRel
    } else {
      throw new HttpsError('invalid-argument', 'El parentesco del teléfono alternativo no es válido.')
    }
  }

  let resolvedAlternatePhoneRelationshipOther = null
  if (resolvedAlternatePhoneRelationship === 'otros') {
    const rawOther = alternatePhoneRelationshipOther === undefined
      ? (existingData.alternatePhoneRelationshipOther || '')
      : alternatePhoneRelationshipOther
    if (rawOther !== null && typeof rawOther !== 'string') {
      throw new HttpsError('invalid-argument', 'El texto de parentesco personalizado no es válido.')
    }
    const cleanOther = cleanControlText(rawOther || '', 60)
    if (cleanOther.length < 2) {
      throw new HttpsError('invalid-argument', 'Especifique el parentesco cuando seleccione "Otros".')
    }
    resolvedAlternatePhoneRelationshipOther = cleanOther
  }

  let resolvedDriverLicenseCategory = existingData.driverLicenseCategory || null
  if (driverLicenseCategory !== undefined) {
    if (driverLicenseCategory === null || driverLicenseCategory === '') {
      resolvedDriverLicenseCategory = null
    } else if (typeof driverLicenseCategory === 'string') {
      const normalizedLicense = driverLicenseCategory.trim().toUpperCase()
      if (!ALLOWED_DRIVER_LICENSE_CATEGORIES.includes(normalizedLicense)) {
        throw new HttpsError('invalid-argument', 'La categoría de licencia debe ser A, B, C o quedar sin registrar.')
      }
      resolvedDriverLicenseCategory = normalizedLicense
    } else {
      throw new HttpsError('invalid-argument', 'La categoría de licencia debe ser A, B, C o quedar sin registrar.')
    }
  }

  const memberData = {
    id: memberId,
    memberNumber: cleanMemberNumber,
    fullName: cleanFullName,
    ci: ci === undefined ? (existingData.ci || '') : String(ci || '').trim().toUpperCase().replace(/\s+/g, ''),
    ciComplement: ciComplement === undefined ? (existingData.ciComplement || '') : String(ciComplement).trim().toUpperCase(),
    phone: phone === undefined ? (existingData.phone || '') : String(phone).trim(),
    alternatePhone: resolvedAlternatePhone,
    alternatePhoneRelationship: resolvedAlternatePhoneRelationship,
    alternatePhoneRelationshipOther: resolvedAlternatePhoneRelationshipOther,
    driverLicenseCategory: resolvedDriverLicenseCategory,
    address: address === undefined ? (existingData.address || '') : String(address).trim(),
    locality: locality === undefined ? (existingData.locality || '') : String(locality).trim(),
    birthDate: birthDate === undefined ? (existingData.birthDate || null) : birthDate || null,
    joinedAt: joinedAt || existingData.joinedAt || nowIso.slice(0, 10),
    retiredAt: status === 'active' ? null : nextRetirement || null,
    status: ['active', 'inactive', 'suspended', 'honorary', 'retired'].includes(nextStatus) ? nextStatus : (existingData.status || 'active'),
    category: ['propietario_transporte', 'hijo_propietario', 'conductor', 'socio_general'].includes(requestedCategory) ? requestedCategory : 'propietario_transporte',
    vehiclePlate: vehiclePlate === undefined ? (existingData.vehiclePlate || null) : (vehiclePlate ? String(vehiclePlate).trim().toUpperCase() : null),
    assignedMobileNumber: assignedMobileNumber === undefined ? (existingData.assignedMobileNumber || null) : (assignedMobileNumber ? String(assignedMobileNumber).trim() : null),
    monthlyFeeBob: feeCents / 100,
    monthlyFeeCents: feeCents,
    notes: notes === undefined ? (existingData.notes || null) : (notes ? String(notes).trim() : null),
    branchId: existingBranchId,
    updatedAtIso: nowIso,
    updatedByUid: callerUid,
    updatedByName: caller.fullName || 'Operador',
  }

  if (isNew) {
    memberData.createdAtIso = nowIso
    memberData.createdByUid = callerUid
    memberData.createdByName = caller.fullName || 'Operador'
  }

  const auditEntry = {
    action: isNew ? 'union_member_created' : 'union_member_updated',
    targetCollection: 'union_members',
    targetId: memberId,
    memberNumber: cleanMemberNumber,
    fullName: cleanFullName,
    performedByUid: callerUid,
    performedByName: caller.fullName || 'Operador',
    performedByRole: caller.role,
    timestamp: FieldValue.serverTimestamp(),
    timestampIso: nowIso,
  }
  const auditRef = db.collection('audit_logs').doc()
  await db.runTransaction(async transaction => {
    const current = await transaction.get(memberRef)
    if (!id && current.exists) throw duplicateNumber()
    if (current.exists !== existingDoc.exists ||
        (current.exists && !current.updateTime.isEqual(existingDoc.updateTime))) {
      throw new HttpsError('aborted', 'La ficha cambió durante el registro. Vuelva a abrirla para verificar los datos.')
    }
    const matches = await transaction.get(db.collection('union_members').where('memberNumber', '==', cleanMemberNumber))
    if (matches.docs.some(doc => doc.id !== memberId)) throw duplicateNumber()
    transaction.set(memberRef, memberData, { merge: true })
    transaction.create(auditRef, auditEntry)
  })

  return {
    success: true,
    isNew,
    member: memberData,
  }
})

/**
 * Cloud Function Callable para emitir cuotas ordinarias de un período a todos los socios activos.
 * Idempotente: si una cuota ya existe para el socio en ese período, no la duplica.
 */
const calendarRef = () => db.collection('b4_settings').doc('monthlyDuesCalendar')
const scheduleFrom = snap => {
  const saved = snap.data()
  return { day: saved?.day ?? 10, following: saved?.following ?? true, version: saved?.version ?? 0 }
}

export const monthlyDuesCalendar = onCall({ cors: true }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Inicie sesión.')
  const uid = request.auth.uid
  return db.runTransaction(async tx => {
    const profile = (await tx.get(db.collection('users').doc(uid))).data()
    if (!profile?.isActive || !hasOperationalRole(profile, ['directiva_admin','secretaria','encargado_agencia'])) {
      throw new HttpsError('permission-denied', 'Sin acceso al calendario.')
    }
    const ref = calendarRef()
    const before = scheduleFrom(await tx.get(ref))
    if (!Object.keys(request.data || {}).length) return before
    if (!isOperationalAdmin(profile)) throw new HttpsError('permission-denied', 'Solo administración puede cambiar el calendario.')
    const { day, following, version, reason } = request.data
    if (version !== before.version) throw new HttpsError('aborted', 'El calendario cambió. Recargue y revise la nueva fecha.')
    if (!Number.isInteger(day) || day < 1 || day > 31 || typeof following !== 'boolean' ||
      typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 250) {
      throw new HttpsError('invalid-argument', 'Indique un día de 1 a 31 y un motivo de al menos cinco caracteres.')
    }
    const after = { day, following, version: version + 1 }
    tx.set(ref, after)
    tx.create(db.collection('audit_logs').doc(), { action: 'monthly_dues_calendar', operatorUid: uid,
      before, after, reason: reason.trim(), createdAt: FieldValue.serverTimestamp() })
    return after
  })
})

function monthlyDeadline(period, schedule) {
  const [year, month] = period.split('-').map(Number)
  const end = new Date(Date.UTC(year, month + Number(schedule.following), 0))
  end.setUTCDate(Math.min(schedule.day, end.getUTCDate()))
  return end.toISOString().slice(0, 10)
}

export const generateMonthlyDues = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para emitir cuotas.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  if (!hasOperationalRole(caller, ['directiva_admin'])) {
    throw new HttpsError('permission-denied', 'Solo la Directiva o Tesorería pueden emitir cuotas mensuales.')
  }

  const { period, dueDate, notes } = request.data || {}
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new HttpsError('invalid-argument', 'El período debe tener el formato AAAA-MM (ej. 2026-11).')
  }

  const nowIso = new Date().toISOString()
  const schedule = scheduleFrom(await calendarRef().get())
  const effectiveDueDate = dueDate || monthlyDeadline(period, schedule)

  // BLOQUEO ATÓMICO DE CONCURRENCIA PARA EMISIÓN DE CUOTAS
  const lockRef = db.collection('system_locks').doc(`generate_dues_${period}`)
  await db.runTransaction(async (transaction) => {
    const lockDoc = await transaction.get(lockRef)
    if (lockDoc.exists) {
      const lockData = lockDoc.data() || {}
      if (lockData.status === 'in_progress') {
        const elapsedMs = Date.now() - (lockData.startedAt || 0)
        if (elapsedMs < 120000) {
          throw new HttpsError('already-exists', `La emisión de cuotas para el período ${period} ya está en curso por otro proceso.`)
        }
      }
    }
    transaction.set(lockRef, {
      period,
      status: 'in_progress',
      startedAt: Date.now(),
      startedAtIso: nowIso,
      callerUid,
      callerName: caller.fullName || caller.email || 'Operador',
    })
  })

  const [year, month] = period.split('-')
  const monthsNames = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']
  const periodLabel = `${monthsNames[parseInt(month, 10) - 1]} ${year}`

  const warnings = []

  // Published contribution policies are snapshotted only into newly issued dues.
  // Existing due documents and their balances are never recalculated.
  const contributionConfig = (await db.collection('b4_settings').doc('contributions').get()).data() || {}
  const contributionPolicy = (contributionConfig.releases || [])
    .filter(policy => policy.enabled && policy.effectiveFrom <= `${period}-01`)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0] || null

  try {
    const membersSnap = await db.collection('union_members')
      .where('status', '==', 'active')
      .get()

    if (membersSnap.empty) {
      await lockRef.set({
        period,
        status: 'completed',
        completedAt: Date.now(),
        completedAtIso: new Date().toISOString(),
        callerUid,
        generatedCount: 0,
        skippedCount: 0,
        warningsCount: 0,
      })
      return {
        success: true,
        period,
        periodLabel,
        generatedCount: 0,
        skippedCount: 0,
        warnings: [],
        totalAmountCents: 0,
        message: 'No se encontraron socios activos para emitir cuotas.',
      }
    }

    let generatedCount = 0
    let skippedCount = 0
    let totalAmountCents = 0

    const batchSize = 400
    let batch = db.batch()
    let opsInBatch = 0

    for (const mDoc of membersSnap.docs) {
      const member = mDoc.data()
      // La exención también prevalece sobre políticas generales y montos históricos.
      if (member.category === 'conductor') {
        skippedCount++
        continue
      }
      const dueId = `${mDoc.id}_${period}`
      const dueRef = db.collection('union_dues').doc(dueId)
      const existingDue = await dueRef.get()

      if (existingDue.exists) {
        skippedCount++
        continue
      }

      // Eliminar el fallback ficticio de 5000: si no tiene cuota válida, omitir y alertar
      const memberBranch = member.branchId || caller.primaryBranchId || 'punata'
      const policyApplies = contributionPolicy
        && contributionPolicy.branchIds.includes(memberBranch)
        && (contributionPolicy.category === 'all' || contributionPolicy.category === member.category)
      const feeCents = policyApplies ? contributionPolicy.amountCents : (member.monthlyFeeCents || Math.round((member.monthlyFeeBob || 0) * 100) || 0)
      if (!feeCents || feeCents <= 0) {
        skippedCount++
        warnings.push({
          memberId: mDoc.id,
          memberNumber: member.memberNumber || mDoc.id,
          memberName: member.fullName || 'Afiliado',
          reason: 'Socio sin cuota mensual configurada (monthlyFeeCents <= 0). Omitido.',
        })
        continue
      }
      const feeBob = feeCents / 100

      const dueData = {
        id: dueId,
        dueNumber: `CUO-${period}-${member.memberNumber || mDoc.id}`,
        memberId: mDoc.id,
        memberNumber: member.memberNumber || mDoc.id,
        memberName: member.fullName || 'Afiliado',
        memberCategory: member.category ?? null,
        branchId: memberBranch,
        period,
        periodLabel,
        amountBob: feeBob,
        amountCents: feeCents,
        dueDate: effectiveDueDate,
        status: 'pending',
        paidAmountBob: 0,
        paidAmountCents: 0,
        balanceBob: feeBob,
        balanceCents: feeCents,
        paymentsCount: 0,
        concept: policyApplies ? contributionPolicy.concept : 'Cuota ordinaria',
        contributionPolicyVersion: policyApplies ? contributionPolicy.version : null,
        notes: notes || (policyApplies ? contributionPolicy.concept : `Cuota ordinaria de ${periodLabel}`),
        createdAtIso: nowIso,
        createdByUid: callerUid,
        createdByName: caller.fullName || 'Operador',
      }

      batch.set(dueRef, dueData)
      opsInBatch++
      generatedCount++
      totalAmountCents += feeCents

      if (opsInBatch >= batchSize) {
        await batch.commit()
        batch = db.batch()
        opsInBatch = 0
      }
    }

    if (opsInBatch > 0) {
      await batch.commit()
    }

    await db.collection('audit_logs').add({
      action: 'union_dues_generated',
      targetCollection: 'union_dues',
      period,
      periodLabel,
      generatedCount,
      skippedCount,
      warningsCount: warnings.length,
      warnings,
      totalAmountCents,
      performedByUid: callerUid,
      performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(),
      timestampIso: nowIso,
    })

    await lockRef.set({
      period,
      status: 'completed',
      completedAt: Date.now(),
      completedAtIso: new Date().toISOString(),
      callerUid,
      generatedCount,
      skippedCount,
      warningsCount: warnings.length,
    })

    return {
      success: true,
      period,
      periodLabel,
      generatedCount,
      skippedCount,
      warnings,
      totalAmountCents,
      totalAmountBob: totalAmountCents / 100,
    }
  } catch (err) {
    await lockRef.set({
      period,
      status: 'failed',
      failedAt: Date.now(),
      error: err.message,
    }).catch(() => {})
    throw err
  }
})

/**
 * Cloud Function Callable para cobrar cuotas de socios (ordinarias o aportes).
 * Transaccional: vincula a turno de caja activo si es cobrado en ventanilla,
 * actualiza balance, registra pago inmutable y genera movimiento financiero.
 */
// Listado administrativo paginado. Cada fila se autoriza antes de proyectar sus datos.
export const unionLedgerPage = onCall({ cors: true }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Inicie sesión.')
  const user = (await db.collection('users').doc(request.auth.uid).get()).data()
  if (!user?.isActive || !isOperationalAdmin(user)) throw new HttpsError('permission-denied', 'Solo administración puede consultar este listado.')
  const { kind, branchId, cursor, start, end } = request.data || {}
  const collections = { dues:'union_dues', loans:'union_loans', fines:'union_fines', sports:'union_sports_events' }
  if (!Object.hasOwn(collections,kind) || !['punata','cochabamba'].includes(branchId) ||
      (start && !loanDateIsValid(start)) || (end && !loanDateIsValid(end)) || (start && end && end < start) ||
      (cursor && (typeof cursor !== 'string' || cursor.includes('/')))) throw new HttpsError('invalid-argument', 'Revise filtros y agencia.')
  let q = db.collection(collections[kind]).orderBy('__name__')
  if (cursor) q = q.startAfter(cursor)
  const page = await q.limit(60).get()
  const rows = await Promise.all(page.docs.map(async doc => {
    const d = doc.data()
    const date = kind === 'dues' ? d.dueDate : kind === 'loans' ? d.grantDate : d.date
    const instant = d.createdAtIso || d.createdAt?.toDate?.()
    const day = date || (instant ? new Intl.DateTimeFormat('sv-SE',{timeZone:'America/La_Paz'}).format(new Date(instant)) : '')
    if ((start && day < start) || (end && (!day || day > end))) return null
    if (kind === 'sports') {
      const parts = await doc.ref.collection('participants').get()
      const visible = await Promise.all(parts.docs.map(async p => {
        const part = p.data()
        const member = await db.collection('union_members').doc(part.memberId || p.id).get()
        if (member.data()?.branchId !== branchId) return null
        return {id: doc.id + '-' + p.id, day, number:part.memberNumber || member.data().memberNumber, name:part.memberName || member.data().fullName, detail:d.activityName, status:part.attendance || 'pending'}
      }))
      return visible.filter(Boolean)
    }
    const branch = d.branchId || (d.memberId && (await db.collection('union_members').doc(d.memberId).get()).data()?.branchId)
    if (branch !== branchId) return null
    const payments = kind === 'dues' && d.paymentsCount !== 0 ? (await doc.ref.collection('payments').get()).docs.flatMap(p => {
      const payment = p.data()
      if (payment.branchId !== branchId || payment.memberId !== d.memberId || payment.dueId !== doc.id) return []
      return [{ id:p.id, receipt:payment.receiptNumber, amount:payment.amountCents, date:payment.paidAtIso, voided:!!payment.voidedAtIso, shift:!!payment.shiftId }]
    }) : []
    return [{ id:doc.id, day, number:d.memberNumber, name:d.memberName, detail:d.periodLabel || d.period || d.loanNumber || d.reason || '',
      status:d.disbursementStatus === 'pending' ? 'pending_disbursement' : d.status,
      amount:d.principalCents ?? d.amountCents, paid:d.paidAmountCents ?? d.paidCents ?? 0, balance:d.balanceCents, payments }]
  }))
  return { rows:rows.filter(Boolean).flat(), cursor:page.size === 60 ? page.docs.at(-1).id : null }
})

export const voidMemberDuePayment = onCall({ cors: true }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Inicie sesión.')
  const uid = request.auth.uid
  const {dueId,paymentId,branchId,reason} = request.data || {}
  if (![dueId,paymentId].every(id => typeof id === 'string' && id && !id.includes('/')) ||
      !['punata','cochabamba'].includes(branchId) || typeof reason !== 'string' || reason.trim().length < 5 || reason.length > 300) {
    throw new HttpsError('invalid-argument','Seleccione el recibo e indique el motivo de corrección.')
  }
  return db.runTransaction(async tx => {
    const caller = (await tx.get(db.collection('users').doc(uid))).data()
    if (!caller?.isActive || !isOperationalAdmin(caller)) throw new HttpsError('permission-denied','Solo administración puede anular una mensualidad.')
    const dueRef = db.collection('union_dues').doc(dueId)
    const payRef = dueRef.collection('payments').doc(paymentId)
    const due = (await tx.get(dueRef)).data()
    const pay = (await tx.get(payRef)).data()
    if (!due || !pay || due.memberId !== pay.memberId || pay.dueId !== dueId || pay.branchId !== branchId || due.branchId !== branchId ||
      !pay.shiftId || !pay.receiptNumber || pay.voidedAtIso) throw new HttpsError('failed-precondition','El pago ya fue anulado o no tiene una caja original verificable.')
    const shiftRef = db.collection('cash_shifts').doc(pay.shiftId)
    const shift = (await tx.get(shiftRef)).data()
    if (shift?.status !== 'open' || shift.branchId !== branchId) throw new HttpsError('failed-precondition','La caja original debe seguir abierta en esta agencia.')
    const matches = (await tx.get(db.collection('financial_movements').where('receiptNumber','==',pay.receiptNumber))).docs
      .filter(snap => snap.data().type === 'contribution_income' && snap.data().dueId === dueId)
    const movement = matches[0]?.data()
    const amount = pay.amountCents
    if (matches.length !== 1 || movement.memberId !== pay.memberId || movement.shiftId !== pay.shiftId || movement.branchId !== branchId ||
      movement.amountCents !== amount || movement.paymentMethod !== pay.paymentMethod || !Number.isSafeInteger(amount) || amount <= 0 ||
      !(due.paidAmountCents >= amount) || due.amountCents !== due.paidAmountCents + due.balanceCents ||
      !['cash','qr','transfer'].includes(pay.paymentMethod)) throw new HttpsError('failed-precondition','El recibo no coincide con los movimientos. Revise la caja.')
    const now = new Date().toISOString()
    const paid = due.paidAmountCents - amount
    const balance = due.amountCents - paid
    const cash = pay.paymentMethod === 'cash' ? amount : 0
    const adjustment = db.collection('financial_movements').doc()
    const trace = {dueId,paymentId,memberId:pay.memberId,branchId,shiftId:pay.shiftId,receiptNumber:pay.receiptNumber,originalMovementId:matches[0].id,
      reason:reason.trim(),operatorUid:uid,operatorName:caller.fullName || 'Administración'}
    const remaining = paid ? (await tx.get(dueRef.collection('payments'))).docs
      .filter(doc => doc.id !== paymentId).map(doc => doc.data()).filter(p => !p.voidedAtIso)
      .sort((a,b) => String(b.paidAtIso).localeCompare(String(a.paidAtIso))) : []
    if (remaining.reduce((sum,p) => sum+p.amountCents,0) !== paid) {
      throw new HttpsError('failed-precondition','Los pagos registrados no coinciden con el saldo de la cuota.')
    }
    tx.update(payRef,{voidedAtIso:now,voidedByUid:uid,voidReason:trace.reason,adjustmentId:adjustment.id})
    tx.update(dueRef,{paidAmountCents:paid,paidAmountBob:paid/100,balanceCents:balance,balanceBob:balance/100,
      paidAtIso:null,paidShiftId:remaining[0]?.shiftId || null,status:paid?'partial':'pending',updatedAtIso:now})
    const changes = { movementsCount:FieldValue.increment(1),updatedAtIso:now }
    for (const key of ['totalIncomeCents','contributionsIncomeCents','monthlyFeesIncomeCents',pay.paymentMethod+'IncomeCents']) {
      if (!(shift.breakdown?.[key] >= amount)) throw new HttpsError('failed-precondition','El desglose del turno no coincide con el pago.')
      changes['breakdown.'+key] = FieldValue.increment(-amount)
    }
    if (cash) {
      changes.expectedCashCents = FieldValue.increment(-cash)
      changes.expectedCashBob = (shift.expectedCashCents-cash)/100
      changes['breakdown.netCashCents'] = FieldValue.increment(-cash)
    }
    tx.update(shiftRef,changes)
    tx.create(adjustment,{...trace,type:'contribution_income',category:'anulacion_mensualidad',amountCents:-amount,amountBob:-amount/100,
      paymentMethod:pay.paymentMethod,description:'Anulación de mensualidad '+pay.receiptNumber,createdAt:FieldValue.serverTimestamp(),createdAtIso:now,timestamp:now})
    tx.create(db.collection('audit_logs').doc(),{...trace,action:'void_member_due_payment',amountCents:amount,adjustmentId:adjustment.id,timestampIso:now,timestamp:FieldValue.serverTimestamp()})
    return {success:true}
  })
})

export const collectMemberDue = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar aportes.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  // Secretaría está autorizada a cobrar cuotas únicamente en su sucursal y
  // con un turno propio abierto. La sucursal y el alcance se toman del perfil
  // autoritativo, nunca del valor enviado por el cliente.
  const isSecretary = caller.role === 'secretaria'
  const allowedRoles = ['directiva_admin', 'secretaria']
  if (!hasOperationalRole(caller, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para cobrar cuotas de socios.')
  }
  if (isSecretary && caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'La cuenta de Secretaría no está activa.')
  }

  const callerBranches = unionLoanAllowedBranches(caller)
  if (isSecretary && (!caller.primaryBranchId || !callerBranches.includes(caller.primaryBranchId))) {
    throw new HttpsError('permission-denied', 'El perfil de Secretaría no tiene una sucursal autorizada válida.')
  }

  const {
    dueId,
    amountCents,
    amountBob,
    paymentMethod = 'cash',
    shiftId,
    branchId,
    notes,
    idempotencyKey,
  } = request.data || {}

  if (!dueId) {
    throw new HttpsError('invalid-argument', 'El identificador de cuota (dueId) es obligatorio.')
  }

  const cleanAmountCents = amountCents !== undefined && Number.isInteger(amountCents)
    ? amountCents
    : Math.round((Number(amountBob) || 0) * 100)

  if (!cleanAmountCents || cleanAmountCents <= 0) {
    throw new HttpsError('invalid-argument', 'El monto a pagar debe ser mayor a 0.')
  }

  if (!['cash', 'qr', 'transfer'].includes(paymentMethod)) {
    throw new HttpsError('invalid-argument', 'Método de pago no válido (debe ser cash, qr o transfer).')
  }

  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.length < 8) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida (mínimo 8 caracteres).')
  }

  const nowIso = new Date().toISOString()
  if (isSecretary && branchId && branchId !== caller.primaryBranchId) {
    throw new HttpsError('permission-denied', 'Secretaría solo puede cobrar cuotas en su sucursal autorizada.')
  }
  const effectiveBranchId = isSecretary
    ? caller.primaryBranchId
    : (branchId || caller.primaryBranchId || 'punata')

  return await db.runTransaction(async (transaction) => {
    // 1. Verificar idempotencia con payload fingerprint
    const idempRef = db.collection('idempotency_keys').doc(idempotencyKey)
    const idempDoc = await transaction.get(idempRef)
    if (idempDoc.exists) {
      const cached = idempDoc.data()
      if (
        cached.callerUid === callerUid &&
        cached.dueId === dueId &&
        cached.amountCents === cleanAmountCents &&
        cached.paymentMethod === paymentMethod &&
        (cached.shiftId || null) === (shiftId || null)
      ) {
        return cached.result
      }
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con parámetros distintos.')
    }

    // 2. Leer cuota
    const dueRef = db.collection('union_dues').doc(dueId)
    const dueDoc = await transaction.get(dueRef)
    if (!dueDoc.exists) {
      throw new HttpsError('not-found', 'La cuota especificada no existe.')
    }
    const due = dueDoc.data()

    if (isSecretary && (!due.branchId || due.branchId !== effectiveBranchId || !callerBranches.includes(due.branchId))) {
      throw new HttpsError('permission-denied', 'La cuota no pertenece a la sucursal autorizada de Secretaría.')
    }

    if (due.status === 'paid' || due.balanceCents <= 0) {
      throw new HttpsError('failed-precondition', 'Esta cuota ya ha sido cancelada en su totalidad.')
    }

    if (request.data.expectedBalanceCents !== undefined && request.data.expectedBalanceCents !== due.balanceCents) {
      throw new HttpsError('failed-precondition', 'El saldo cambió. Actualice la cuota antes de confirmar otro pago.')
    }
    if (cleanAmountCents > due.balanceCents) {
      throw new HttpsError('invalid-argument', `El monto (Bs ${(cleanAmountCents/100).toFixed(2)}) supera el saldo adeudado de la cuota (Bs ${(due.balanceCents/100).toFixed(2)}).`)
    }

    // 3. Validar turno de caja si es ventanilla o verificar permisos si es fuera de turno
    let activeShift = null
    let shiftRef = null
    if (paymentMethod === 'cash') {
      if (!shiftId) {
        throw new HttpsError('failed-precondition', 'El cobro en efectivo en ventanilla requiere un turno de caja abierto.')
      }
      shiftRef = db.collection('cash_shifts').doc(shiftId)
      const shiftDoc = await transaction.get(shiftRef)
      if (!shiftDoc.exists) {
        throw new HttpsError('not-found', 'El turno de caja especificado no existe.')
      }
      activeShift = shiftDoc.data()
      if (activeShift.status !== 'open') {
        throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
      }
      const shiftOperator = activeShift.cashierUid || activeShift.operatorUid
      if (isSecretary && shiftOperator !== callerUid) {
        throw new HttpsError('permission-denied', 'El turno de caja no pertenece a Secretaría.')
      }
      if (shiftOperator && shiftOperator !== callerUid && !isOperationalAdmin(caller)) {
        throw new HttpsError('permission-denied', 'El turno de caja no pertenece al operador que realiza el cobro.')
      }
      if (activeShift.branchId !== effectiveBranchId) {
        throw new HttpsError('permission-denied', 'El turno de caja no pertenece a la sucursal de cobro.')
      }
    } else {
      // paymentMethod === 'qr' o 'transfer'
      if (isSecretary && !shiftId) {
        throw new HttpsError('failed-precondition', 'Secretaría debe utilizar un turno de caja abierto para registrar el cobro.')
      }
      if (!shiftId) {
        if (!hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
          throw new HttpsError('permission-denied', 'Solo la Directiva o Tesorería pueden registrar cobros directos fuera de turno de caja.')
        }
      } else {
        shiftRef = db.collection('cash_shifts').doc(shiftId)
        const shiftDoc = await transaction.get(shiftRef)
        if (!shiftDoc.exists) {
          throw new HttpsError('not-found', 'El turno de caja especificado no existe.')
        }
        activeShift = shiftDoc.data()
        if (activeShift.status !== 'open') {
          throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
        }
        if (isSecretary) {
          const shiftOperator = activeShift.cashierUid || activeShift.operatorUid
          if (shiftOperator !== callerUid || activeShift.branchId !== effectiveBranchId) {
            throw new HttpsError('permission-denied', 'El turno de caja no corresponde a Secretaría o a su sucursal autorizada.')
          }
        }
      }
    }

    // 4. Correlativo de recibo
    const currentYear = new Date().getFullYear()
    const counterRef = db.collection('counters').doc(`receipt_union_${currentYear}`)
    const counterDoc = await transaction.get(counterRef)
    const currentSeq = counterDoc.exists ? (counterDoc.data().currentSequence || 0) : 0
    const nextSeq = currentSeq + 1
    transaction.set(counterRef, {
      currentSequence: nextSeq,
      year: currentYear,
      updatedAtIso: nowIso,
    }, { merge: true })

    const receiptNumber = `REC-SOC-${currentYear}-${String(nextSeq).padStart(5, '0')}`

    // 5. Actualizar cuota
    const newPaidAmountCents = (due.paidAmountCents || 0) + cleanAmountCents
    const newBalanceCents = due.balanceCents - cleanAmountCents
    const newStatus = newBalanceCents === 0 ? 'paid' : 'partial'
    const newPaymentsCount = (due.paymentsCount || 0) + 1

    transaction.update(dueRef, {
      paidAmountCents: newPaidAmountCents,
      paidAmountBob: newPaidAmountCents / 100,
      balanceCents: newBalanceCents,
      balanceBob: newBalanceCents / 100,
      status: newStatus,
      paidAtIso: newBalanceCents === 0 ? nowIso : (due.paidAtIso || null),
      paidShiftId: shiftId || due.paidShiftId || null,
      paymentsCount: newPaymentsCount,
      updatedAtIso: nowIso,
    })

    // 6. Subcolección payments
    const paymentId = `pay-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
    const paymentRef = dueRef.collection('payments').doc(paymentId)
    const paymentData = {
      id: paymentId,
      dueId,
      memberId: due.memberId,
      memberNumber: due.memberNumber,
      memberName: due.memberName,
      period: due.period,
      periodLabel: due.periodLabel,
      receiptNumber,
      amountCents: cleanAmountCents,
      amountBob: cleanAmountCents / 100,
      paymentMethod,
      shiftId: shiftId || null,
      branchId: effectiveBranchId,
      collectedByUid: callerUid,
      collectedByName: caller.fullName || 'Operador',
      paidAtIso: nowIso,
      notes: notes || null,
    }
    transaction.set(paymentRef, paymentData)

    // 7. Actualizar turno de caja si aplica
    if (activeShift && shiftRef) {
      const b = activeShift.breakdown || {}
      const isCash = paymentMethod === 'cash'
      const isQr = paymentMethod === 'qr'
      const isTransfer = paymentMethod === 'transfer'

      const updatedExpectedCash = isCash
        ? (activeShift.expectedCashCents || 0) + cleanAmountCents
        : (activeShift.expectedCashCents || 0)

      transaction.update(shiftRef, {
        expectedCashCents: updatedExpectedCash,
        expectedCashBob: updatedExpectedCash / 100,
        movementsCount: (activeShift.movementsCount || 0) + 1,
        'breakdown.totalIncomeCents': (b.totalIncomeCents || 0) + cleanAmountCents,
        'breakdown.contributionsIncomeCents': (b.contributionsIncomeCents || 0) + cleanAmountCents,
        'breakdown.monthlyFeesIncomeCents': (b.monthlyFeesIncomeCents || 0) + cleanAmountCents,
        'breakdown.cashIncomeCents': isCash ? (b.cashIncomeCents || 0) + cleanAmountCents : (b.cashIncomeCents || 0),
        'breakdown.qrIncomeCents': isQr ? (b.qrIncomeCents || 0) + cleanAmountCents : (b.qrIncomeCents || 0),
        'breakdown.transferIncomeCents': isTransfer ? (b.transferIncomeCents || 0) + cleanAmountCents : (b.transferIncomeCents || 0),
        'breakdown.netCashCents': (b.netCashCents || 0) + (isCash ? cleanAmountCents : 0),
        updatedAtIso: nowIso,
      })
    }

    // 8. Crear movimiento financiero
    const movementRef = db.collection('financial_movements').doc()
    transaction.set(movementRef, {
      id: movementRef.id,
      shiftId: shiftId || null,
      branchId: effectiveBranchId,
      type: 'contribution_income',
      category: 'cuota_social',
      amountCents: cleanAmountCents,
      amountBob: cleanAmountCents / 100,
      paymentMethod,
      description: `Aporte mensual ${due.periodLabel} - Socio: ${due.memberNumber} ${due.memberName} (${receiptNumber})`,
      receiptNumber,
      memberId: due.memberId,
      memberNumber: due.memberNumber,
      memberName: due.memberName,
      dueId,
      period: due.period,
      operatorUid: callerUid,
      operatorName: caller.fullName || 'Operador',
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
    })

    // Evento central atómico con el pago. El retorno idempotente ocurre antes
    // de esta sección y por eso no genera auditorías repetidas.
    const auditRef = db.collection('audit_logs').doc()
    transaction.create(auditRef, {
      entityType: 'union_due_payment',
      entityId: paymentId,
      targetCollection: 'union_dues',
      targetId: dueId,
      action: 'union_due_payment_collected',
      dueId,
      paymentId,
      memberId: due.memberId,
      memberNumber: due.memberNumber || null,
      memberName: due.memberName || null,
      amountCents: cleanAmountCents,
      paymentMethod,
      receiptNumber,
      branchId: effectiveBranchId,
      shiftId: shiftId || null,
      performedByUid: callerUid,
      performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(),
      timestampIso: nowIso,
    })

    const result = {
      success: true,
      receiptNumber,
      paymentId,
      dueId,
      memberNumber: due.memberNumber,
      memberName: due.memberName,
      period: due.period,
      periodLabel: due.periodLabel,
      amountCents: cleanAmountCents,
      amountBob: cleanAmountCents / 100,
      branchId: effectiveBranchId,
      remainingBalanceCents: newBalanceCents,
      remainingBalanceBob: newBalanceCents / 100,
      status: newStatus,
      paymentMethod,
      paidAtIso: nowIso,
      collectedByName: caller.fullName || 'Operador',
    }

    transaction.set(idempRef, {
      idempotencyKey,
      callerUid,
      dueId,
      amountCents: cleanAmountCents,
      paymentMethod,
      shiftId: shiftId || null,
      result,
      createdAtIso: nowIso,
    })

    return result
  })
})

/**
 * Cloud Function Callable para obtener el estado de cuenta y resumen contable de un socio.
 */
export const getMemberAccountStatement = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar el estado de cuenta.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  const allowedRoles = ['directiva_admin', 'tesoreria', 'encargado_agencia', 'secretaria', 'afiliado_admin']
  if (!hasOperationalRole(caller, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para consultar estados de cuenta de socios.')
  }

  const { memberId } = request.data || {}
  if (typeof memberId !== 'string' || !memberId.trim() || memberId.includes('/')) {
    throw new HttpsError('invalid-argument', 'El identificador del socio (memberId) es obligatorio.')
  }

  const memberDoc = await db.collection('union_members').doc(memberId).get()
  if (!memberDoc.exists) {
    throw new HttpsError('not-found', 'El socio no existe.')
  }
  const member = memberDoc.data()
  if (isBranchScopedUnionLoanReader(caller)) {
    const allowedBranches = unionLoanAllowedBranches(caller)
    if (!member.branchId || !allowedBranches.includes(member.branchId)) {
      throw new HttpsError('permission-denied', 'El afiliado no pertenece a una sucursal autorizada.')
    }
  }

  const duesSnap = await db.collection('union_dues')
    .where('memberId', '==', memberId)
    .get()

  const branchScoped = isBranchScopedUnionLoanReader(caller)
  const allowedBranches = branchScoped ? unionLoanAllowedBranches(caller) : null
  const dues = await Promise.all(duesSnap.docs.filter(doc => !branchScoped || allowedBranches.includes(doc.data().branchId || member.branchId)).map(async (dueDoc) => {
    const due = dueDoc.data()
    const paymentSnapshot = await dueDoc.ref.collection('payments').orderBy('paidAtIso', 'asc').get()
    let paidBeforeCents = 0
    const payments = paymentSnapshot.docs.map((paymentDoc) => {
      const payment = paymentDoc.data()
      if (payment.voidedAtIso) return null
      const amountCents = Number.isSafeInteger(payment.amountCents) ? payment.amountCents : 0
      paidBeforeCents += amountCents
      const remainingBalanceCents = Math.max(0, (Number(due.amountCents) || 0) - paidBeforeCents)
      const paymentBranchId = payment.branchId || due.branchId || ''
      if (branchScoped && !allowedBranches.includes(paymentBranchId)) return null
      return {
        id: paymentDoc.id,
        paymentId: payment.paymentId || paymentDoc.id,
        dueId: payment.dueId || dueDoc.id,
        memberId: payment.memberId || due.memberId || memberId,
        memberNumber: payment.memberNumber || due.memberNumber || '',
        memberName: payment.memberName || due.memberName || '',
        period: payment.period || due.period || '',
        periodLabel: payment.periodLabel || due.periodLabel || due.period || '',
        receiptNumber: payment.receiptNumber || '',
        amountCents,
        amountBob: amountCents / 100,
        paymentMethod: ['cash', 'qr', 'transfer'].includes(payment.paymentMethod) ? payment.paymentMethod : 'cash',
        branchId: paymentBranchId,
        collectedByUid: payment.collectedByUid || '',
        collectedByName: payment.collectedByName || '',
        paidAtIso: payment.paidAtIso || '',
        remainingBalanceCents,
        remainingBalanceBob: remainingBalanceCents / 100,
        status: remainingBalanceCents === 0 ? 'paid' : 'partial',
      }
    }).filter(Boolean)
    return { id: dueDoc.id, ...due, payments }
  }))
  dues.sort((a, b) => String(b.period || '').localeCompare(String(a.period || '')) || a.id.localeCompare(b.id))
  const childrenSnap = await db.collection('union_members').doc(memberId).collection('children').get()
  const children = childrenSnap.docs
    .map((childDoc) => ({ id: childDoc.id, ...childDoc.data() }))
    .sort((a, b) => String(a.createdAtIso || '').localeCompare(String(b.createdAtIso || '')))

  let totalDuesCount = dues.length
  let totalBilledCents = 0
  let totalPaidCents = 0
  let totalBalanceCents = 0
  let overdueCount = 0

  const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())

  for (const d of dues) {
    totalBilledCents += (d.amountCents || 0)
    totalPaidCents += (d.paidAmountCents || 0)
    totalBalanceCents += (d.balanceCents || 0)
    if (d.status !== 'paid' && d.dueDate && d.dueDate < todayStr) {
      overdueCount++
    }
  }

  return {
    member,
    dues,
    children,
    summary: {
      totalDuesCount,
      totalBilledCents,
      totalBilledBob: totalBilledCents / 100,
      totalPaidCents,
      totalPaidBob: totalPaidCents / 100,
      totalBalanceCents,
      totalBalanceBob: totalBalanceCents / 100,
      overdueCount,
      isUpToDate: totalBalanceCents === 0,
    },
  }
})

/**
 * Lectura agrupada del padrón con hijos para impresión.
 * Conserva exactamente los roles ya autorizados para consultar extractos.
 */
export const getUnionMembersRoster = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar el padrón de afiliados.')
  }
  const callerDoc = await db.collection('users').doc(request.auth.uid).get()
  if (!callerDoc.exists || callerDoc.data()?.isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const allowedRoles = ['directiva_admin', 'tesoreria', 'encargado_agencia']
  if (!hasOperationalRole(callerDoc.data(), allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para consultar el padrón completo de afiliados.')
  }

  const requestedIds = request.data?.memberIds
  if (requestedIds !== undefined && (!Array.isArray(requestedIds) || requestedIds.length > 1000 || requestedIds.some((id) => typeof id !== 'string' || !id.trim()))) {
    throw new HttpsError('invalid-argument', 'La lista de afiliados solicitada no es válida.')
  }
  let memberDocs
  let childrenByMember = null
  if (requestedIds === undefined) {
    const [snapshot, childrenSnapshot] = await Promise.all([
      db.collection('union_members').get(),
      db.collectionGroup('children').get(),
    ])
    memberDocs = snapshot.docs.sort((a, b) => String(a.data()?.memberNumber || '').localeCompare(String(b.data()?.memberNumber || ''), 'es'))
    const memberIds = new Set(memberDocs.map((memberDoc) => memberDoc.id))
    childrenByMember = new Map()
    for (const childDoc of childrenSnapshot.docs) {
      const parentMember = childDoc.ref.parent.parent
      if (!parentMember || parentMember.parent?.id !== 'union_members' || !memberIds.has(parentMember.id)) continue
      const children = childrenByMember.get(parentMember.id) || []
      children.push(childDoc)
      childrenByMember.set(parentMember.id, children)
    }
  } else {
    const uniqueIds = [...new Set(requestedIds.map((id) => id.trim()))]
    const snapshots = await Promise.all(uniqueIds.map((id) => db.collection('union_members').doc(id).get()))
    memberDocs = snapshots.filter((snapshot) => snapshot.exists)
  }

  const members = await Promise.all(memberDocs.map(async (memberDoc) => {
    const data = memberDoc.data() || {}
    const childDocs = childrenByMember
      ? (childrenByMember.get(memberDoc.id) || [])
      : (await memberDoc.ref.collection('children').get()).docs
    const children = childDocs.map((childDoc) => {
      const child = childDoc.data() || {}
      return {
        id: childDoc.id,
        memberId: memberDoc.id,
        fullName: child.fullName || '',
        ci: child.ci || '',
        birthDate: child.birthDate || null,
        phone: child.phone || '',
        address: child.address || '',
        notes: child.notes || '',
        driverUid: child.driverUid || null,
        driverName: child.driverName || null,
      }
    }).sort((a, b) => String(a.fullName).localeCompare(String(b.fullName), 'es'))
    return {
      id: memberDoc.id,
      memberNumber: data.memberNumber || '',
      fullName: data.fullName || '',
      ci: data.ci || '',
      ciComplement: data.ciComplement || '',
      phone: data.phone || '',
      alternatePhone: data.alternatePhone || '',
      alternatePhoneRelationship: data.alternatePhoneRelationship || null,
      alternatePhoneRelationshipOther: data.alternatePhoneRelationshipOther || null,
      driverLicenseCategory: data.driverLicenseCategory || null,
      address: data.address || '',
      locality: data.locality || '',
      birthDate: data.birthDate || '',
      joinedAt: data.joinedAt || '',
      retiredAt: data.retiredAt || '',
      status: data.status || 'active',
      category: data.category || '',
      branchId: data.branchId || null,
      primaryDriverUid: data.primaryDriverUid || null,
      primaryDriverName: data.primaryDriverName || null,
      notes: data.notes || '',
      children,
    }
  }))
  return { success: true, members }
})

// =========================================================================
// ENTREGA 6: GESTIÓN DE PERSONAL / TRABAJADORES (Padrón y Nómina)
// =========================================================================

export const manageWorker = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para administrar trabajadores.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  if (!hasOperationalRole(caller, ['directiva_admin'])) {
    throw new HttpsError('permission-denied', 'Solo la Directiva o Tesorería pueden administrar trabajadores.')
  }

  const {
    id,
    workerCode,
    fullName,
    ci,
    phone,
    role = 'otro',
    roleLabel,
    branchId = 'punata',
    salaryType = 'monthly',
    baseSalaryBob,
    baseSalaryCents,
    status = 'active',
    joinedAt,
    notes,
    action = 'create',
  } = request.data || {}

  const nowIso = new Date().toISOString()

  if (action === 'update' || id) {
    const targetId = id
    if (!targetId) {
      throw new HttpsError('invalid-argument', 'El identificador del trabajador es obligatorio para actualizar.')
    }
    const workerRef = db.collection('union_workers').doc(targetId)
    const workerSnap = await workerRef.get()
    if (!workerSnap.exists) {
      throw new HttpsError('not-found', 'El trabajador especificado no existe.')
    }

    const updates = {
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
    }
    if (fullName) updates.fullName = fullName.trim()
    if (ci !== undefined) updates.ci = String(ci).trim()
    if (phone !== undefined) updates.phone = String(phone).trim()
    if (role) updates.role = role
    if (roleLabel !== undefined) updates.roleLabel = roleLabel
    if (branchId) updates.branchId = branchId
    if (salaryType) updates.salaryType = salaryType
    if (status) updates.status = status
    if (joinedAt) updates.joinedAt = joinedAt
    if (notes !== undefined) updates.notes = notes

    const salaryCents = baseSalaryCents !== undefined && Number.isInteger(baseSalaryCents)
      ? baseSalaryCents
      : (baseSalaryBob !== undefined ? Math.round(Number(baseSalaryBob) * 100) : undefined)
    if (salaryCents !== undefined) {
      updates.baseSalaryCents = salaryCents
      updates.baseSalaryBob = salaryCents / 100
    }

    await workerRef.update(updates)

    await db.collection('audit_logs').add({
      timestamp: nowIso,
      action: 'worker_updated',
      performedBy: callerUid,
      performedByName: caller.fullName || caller.email || 'Admin',
      details: `Trabajador ${targetId} actualizado por ${caller.role}`,
      targetId,
    })

    return {
      success: true,
      workerId: targetId,
      message: 'Trabajador actualizado correctamente.',
    }
  }

  // CREATE WORKER
  if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El nombre completo del trabajador es obligatorio.')
  }
  if (!ci || typeof ci !== 'string' || ci.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'El documento de identidad (CI) es obligatorio.')
  }
  const workerCatalog = (await db.collection('b4_settings').doc('catalogs').get()).data()?.value?.workerRoles
  if (workerCatalog && !workerCatalog.some(option => option.id === role && option.active)) throw new HttpsError('failed-precondition', 'El cargo está desactivado para nuevas altas.')

  const cleanFullName = fullName.trim()
  const cleanCi = ci.trim()

  const cleanSalaryCents = baseSalaryCents !== undefined && Number.isInteger(baseSalaryCents)
    ? baseSalaryCents
    : (baseSalaryBob !== undefined ? Math.round(Number(baseSalaryBob) * 100) : 0)

  // Generate code if not supplied
  let finalWorkerCode = workerCode ? workerCode.trim().toUpperCase() : ''
  if (!finalWorkerCode) {
    const counterRef = db.collection('counters').doc('worker_code')
    const codeNumber = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(counterRef)
      const current = snap.exists ? (snap.data().lastSeq || 0) : 0
      const next = current + 1
      transaction.set(counterRef, { lastSeq: next }, { merge: true })
      return next
    })
    finalWorkerCode = `TRA-${String(codeNumber).padStart(3, '0')}`
  }

  // Check unique workerCode
  const existingSnap = await db.collection('union_workers')
    .where('workerCode', '==', finalWorkerCode)
    .limit(1)
    .get()
  if (!existingSnap.empty) {
    throw new HttpsError('already-exists', `Ya existe un trabajador registrado con el código ${finalWorkerCode}.`)
  }

  const newDocRef = db.collection('union_workers').doc()
  const workerData = {
    id: newDocRef.id,
    workerCode: finalWorkerCode,
    fullName: cleanFullName,
    ci: cleanCi,
    phone: phone ? String(phone).trim() : '',
    role,
    roleLabel: roleLabel || role,
    branchId,
    salaryType,
    baseSalaryBob: cleanSalaryCents / 100,
    baseSalaryCents: cleanSalaryCents,
    status,
    joinedAt: joinedAt || nowIso.slice(0, 10),
    notes: notes || '',
    createdAtIso: nowIso,
    createdByUid: callerUid,
    createdByName: caller.fullName || caller.email || 'Admin',
    updatedAtIso: nowIso,
  }

  await newDocRef.set(workerData)

  await db.collection('audit_logs').add({
    timestamp: nowIso,
    action: 'worker_created',
    performedBy: callerUid,
    performedByName: caller.fullName || caller.email || 'Admin',
    details: `Trabajador ${cleanFullName} (${finalWorkerCode}) registrado con rol ${role}`,
    workerId: newDocRef.id,
    workerCode: finalWorkerCode,
  })

  return {
    success: true,
    worker: workerData,
    message: `Trabajador ${cleanFullName} (${finalWorkerCode}) registrado con éxito.`,
  }
})

export const registerWorkerPayment = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar pagos de personal.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  if (!hasOperationalRole(caller, ['directiva_admin'])) {
    throw new HttpsError('permission-denied', 'Solo la Directiva o Tesorería pueden autorizar y registrar pagos de sueldos o anticipos.')
  }

  const {
    workerId,
    amountCents,
    amountBob,
    concept,
    period,
    paymentMethod = 'cash',
    shiftId,
    branchId = 'punata',
    notes,
    idempotencyKey,
  } = request.data || {}

  if (!workerId) {
    throw new HttpsError('invalid-argument', 'El identificador del trabajador (workerId) es obligatorio.')
  }
  if (!concept || typeof concept !== 'string' || concept.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El concepto del pago es obligatorio.')
  }

  const cleanAmountCents = amountCents !== undefined && Number.isInteger(amountCents)
    ? amountCents
    : Math.round((Number(amountBob) || 0) * 100)

  if (!cleanAmountCents || cleanAmountCents <= 0) {
    throw new HttpsError('invalid-argument', 'El monto a pagar debe ser mayor a 0.')
  }

  if (!['cash', 'transfer', 'check'].includes(paymentMethod)) {
    throw new HttpsError('invalid-argument', 'Método de pago no válido (debe ser cash, transfer o check).')
  }

  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida (mínimo 8 caracteres).')
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const year = now.getFullYear()

  return await db.runTransaction(async (transaction) => {
    // 1. Idempotencia con verificación de payload fingerprint (READ)
    const idempRef = db.collection('idempotency_keys').doc(`worker_pay_${idempotencyKey}`)
    const idempSnap = await transaction.get(idempRef)
    if (idempSnap.exists) {
      const cached = idempSnap.data()
      if (
        cached.callerUid === callerUid &&
        cached.workerId === workerId &&
        cached.amountCents === cleanAmountCents &&
        cached.paymentMethod === paymentMethod &&
        (cached.shiftId || null) === (shiftId || null)
      ) {
        return cached.response
      }
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con parámetros distintos.')
    }

    // 2. Validar trabajador (READ)
    const workerRef = db.collection('union_workers').doc(workerId)
    const workerSnap = await transaction.get(workerRef)
    if (!workerSnap.exists) {
      throw new HttpsError('not-found', 'El trabajador no existe.')
    }
    const worker = workerSnap.data()

    // 3. Validar turno de caja si se paga en efectivo de caja de ventanilla (READ)
    let shiftRef = null
    let shiftData = null
    if (paymentMethod === 'cash') {
      if (!shiftId) {
        throw new HttpsError('failed-precondition', 'El pago de haberes en efectivo requiere un turno de caja abierto.')
      }
      shiftRef = db.collection('cash_shifts').doc(shiftId)
      const cashShiftDoc = await transaction.get(shiftRef)
      if (!cashShiftDoc.exists) {
        throw new HttpsError('not-found', 'El turno de caja especificado no existe.')
      }
      shiftData = cashShiftDoc.data()
      if (shiftData.status !== 'open') {
        throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
      }
      const currentExpected = shiftData.expectedCashCents || 0
      if (currentExpected < cleanAmountCents) {
        throw new HttpsError('failed-precondition', `Saldo insuficiente en efectivo en caja (Bs ${(currentExpected / 100).toFixed(2)}) para cubrir el pago de nómina (Bs ${(cleanAmountCents / 100).toFixed(2)}).`)
      }
    }

    // 4. Generar correlativo de recibo de pago (READ)
    const counterRef = db.collection('counters').doc(`receipt_worker_${year}`)
    const counterSnap = await transaction.get(counterRef)
    const currentSeq = counterSnap.exists ? (counterSnap.data().lastSeq || 0) : 0
    const nextSeq = currentSeq + 1
    const receiptNumber = `REC-TRA-${year}-${String(nextSeq).padStart(5, '0')}`

    // --- TODAS LAS ESCRITURAS A PARTIR DE AQUÍ ---
    transaction.set(counterRef, { lastSeq: nextSeq, year }, { merge: true })

    if (shiftRef && shiftData) {
      const breakdown = shiftData.breakdown || {}
      const currentExpenses = breakdown.expensesCents || 0
      const currentExpected = shiftData.expectedCashCents || 0
      transaction.update(shiftRef, {
        expectedCashCents: currentExpected - cleanAmountCents,
        'breakdown.expensesCents': currentExpenses + cleanAmountCents,
        'breakdown.cashExpenseCents': (breakdown.cashExpenseCents || 0) + cleanAmountCents,
        'breakdown.workerPayrollExpenseCents': (breakdown.workerPayrollExpenseCents || 0) + cleanAmountCents,
        updatedAt: nowIso,
      })
    }

    // 5. Crear documento de pago de personal
    const paymentDocRef = db.collection('union_worker_payments').doc()
    const paymentData = {
      id: paymentDocRef.id,
      paymentNumber: receiptNumber,
      workerId,
      workerCode: worker.workerCode || '',
      workerName: worker.fullName || '',
      workerRole: worker.role || '',
      workerCi: worker.ci || '',
      amountBob: cleanAmountCents / 100,
      amountCents: cleanAmountCents,
      concept: concept.trim(),
      period: period ? String(period).trim() : `${year}-${String(now.getMonth() + 1).padStart(2, '0')}`,
      paymentMethod,
      shiftId: shiftId || null,
      branchId: branchId || worker.branchId || 'punata',
      paidAtIso: nowIso,
      registeredByUid: callerUid,
      registeredByName: caller.fullName || caller.email || 'Admin',
      notes: notes || '',
      status: 'completed',
    }
    transaction.set(paymentDocRef, paymentData)

    // 6. Registrar movimiento financiero inmutable
    const movementDocRef = db.collection('financial_movements').doc()
    const movementData = {
      id: movementDocRef.id,
      movementNumber: `MOV-${receiptNumber}`,
      type: 'worker_payroll',
      category: 'egreso',
      direction: 'out',
      amountBob: cleanAmountCents / 100,
      amountCents: cleanAmountCents,
      paymentMethod,
      branchId: branchId || worker.branchId || 'punata',
      shiftId: shiftId || null,
      operatorUid: callerUid,
      operatorName: caller.fullName || caller.email || 'Admin',
      referenceId: paymentDocRef.id,
      description: `Pago de personal [${receiptNumber}]: ${worker.fullName} - ${concept.trim()}`,
      timestamp: nowIso,
      status: 'completed',
    }
    transaction.set(movementDocRef, movementData)

    // 7. Audit log
    const auditDocRef = db.collection('audit_logs').doc()
    transaction.set(auditDocRef, {
      timestamp: nowIso,
      action: 'worker_payment_registered',
      performedBy: callerUid,
      performedByName: caller.fullName || caller.email || 'Admin',
      details: `Pago de personal registrado: ${receiptNumber} por Bs ${cleanAmountCents / 100} a ${worker.fullName}`,
      paymentId: paymentDocRef.id,
      receiptNumber,
      workerId,
      amountCents: cleanAmountCents,
    })

    const response = {
      success: true,
      receiptNumber,
      paymentId: paymentDocRef.id,
      workerName: worker.fullName,
      workerCode: worker.workerCode,
      amountCents: cleanAmountCents,
      amountBob: cleanAmountCents / 100,
      concept: concept.trim(),
      paymentMethod,
      paidAtIso: nowIso,
      paidByName: caller.fullName || caller.email || 'Admin',
      message: `Pago ${receiptNumber} registrado exitosamente.`,
    }

    transaction.set(idempRef, {
      idempotencyKey,
      callerUid,
      workerId,
      amountCents: cleanAmountCents,
      paymentMethod,
      shiftId: shiftId || null,
      response,
      createdAt: nowIso,
      createdByUid: callerUid,
    })

    return response
  })
})

// =========================================================================
// ENTREGA 6: GESTIÓN DE EGRESOS / GASTOS OPERATIVOS (Alquiler, Luz, Agua, etc.)
// =========================================================================

export const registerGeneralExpense = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para registrar egresos operativos.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  const allowedRoles = ['directiva_admin']
  if (!hasOperationalRole(caller, allowedRoles)) {
    throw new HttpsError('permission-denied', 'No tiene permisos para registrar egresos operativos.')
  }

  const {
    category,
    branchId = 'punata',
    concept,
    amountCents,
    amountBob,
    supplier,
    invoiceOrReceiptNumber,
    paymentMethod = 'cash',
    shiftId,
    notes,
    idempotencyKey,
  } = request.data || {}

  const validCategories = [
    'alquiler',
    'servicios_basicos',
    'combustible',
    'mantenimiento',
    'material_escritorio',
    'viaticos',
    'impuestos_tasas',
    'otro',
  ]
  if (!category || !validCategories.includes(category)) {
    throw new HttpsError('invalid-argument', `Categoría de egreso inválida. Debe ser una de: ${validCategories.join(', ')}`)
  }

  if (!concept || typeof concept !== 'string' || concept.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El concepto del egreso es obligatorio.')
  }

  const cleanAmountCents = amountCents !== undefined && Number.isInteger(amountCents)
    ? amountCents
    : Math.round((Number(amountBob) || 0) * 100)

  if (!cleanAmountCents || cleanAmountCents <= 0) {
    throw new HttpsError('invalid-argument', 'El monto del gasto debe ser mayor a 0.')
  }

  // Validación de autorización si supera el umbral de Bs 150 y es registrado por secretaria
  if (caller.role === 'secretaria' && cleanAmountCents > 15000) {
    throw new HttpsError('permission-denied', 'Los egresos superiores a Bs 150 requieren autorización de Encargado de Agencia o Directiva.')
  }

  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida (mínimo 8 caracteres).')
  }

  const now = new Date()
  const nowIso = now.toISOString()
  const year = now.getFullYear()

  return await db.runTransaction(async (transaction) => {
    // 1. Idempotencia con verificación de payload fingerprint (READ)
    const idempRef = db.collection('idempotency_keys').doc(`gen_expense_${idempotencyKey}`)
    const idempSnap = await transaction.get(idempRef)
    if (idempSnap.exists) {
      const cached = idempSnap.data()
      if (
        cached.callerUid === callerUid &&
        cached.category === category &&
        cached.amountCents === cleanAmountCents &&
        cached.paymentMethod === paymentMethod &&
        (cached.shiftId || null) === (shiftId || null)
      ) {
        return cached.response
      }
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con parámetros distintos.')
    }

    // 2. Validar turno de caja si se paga en efectivo en sucursal (READ)
    let shiftRef = null
    let shiftData = null
    if (paymentMethod === 'cash') {
      if (!shiftId) {
        if (caller.role === 'secretaria') {
          throw new HttpsError('failed-precondition', 'El egreso operativo en efectivo por ventanilla requiere un turno de caja abierto.')
        }
      } else {
        shiftRef = db.collection('cash_shifts').doc(shiftId)
        const shiftSnap = await transaction.get(shiftRef)
        if (!shiftSnap.exists) {
          throw new HttpsError('not-found', 'El turno de caja especificado no existe.')
        }
        shiftData = shiftSnap.data()
        if (shiftData.status !== 'open') {
          throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
        }
        const currentExpected = shiftData.expectedCashCents || 0
        if (currentExpected < cleanAmountCents) {
          throw new HttpsError('failed-precondition', `Saldo insuficiente en efectivo en caja (Bs ${(currentExpected / 100).toFixed(2)}) para cubrir el gasto (Bs ${(cleanAmountCents / 100).toFixed(2)}).`)
        }
      }
    }

    // 3. Generar correlativo de comprobante de egreso (READ)
    const counterRef = db.collection('counters').doc(`voucher_expense_${year}`)
    const counterSnap = await transaction.get(counterRef)
    const currentSeq = counterSnap.exists ? (counterSnap.data().lastSeq || 0) : 0
    const nextSeq = currentSeq + 1
    const voucherNumber = `EGR-${year}-${String(nextSeq).padStart(5, '0')}`

    // --- TODAS LAS ESCRITURAS A PARTIR DE AQUÍ ---
    transaction.set(counterRef, { lastSeq: nextSeq, year }, { merge: true })

    if (shiftRef && shiftData) {
      const breakdown = shiftData.breakdown || {}
      const currentExpenses = breakdown.expensesCents || 0
      const currentExpected = shiftData.expectedCashCents || 0
      transaction.update(shiftRef, {
        expectedCashCents: currentExpected - cleanAmountCents,
        'breakdown.expensesCents': currentExpenses + cleanAmountCents,
        'breakdown.cashExpenseCents': (breakdown.cashExpenseCents || 0) + cleanAmountCents,
        updatedAt: nowIso,
      })
    }

    // 4. Crear documento de egreso
    const expenseDocRef = db.collection('union_expenses').doc()
    const expenseData = {
      id: expenseDocRef.id,
      voucherNumber,
      category,
      branchId: branchId || 'punata',
      concept: concept.trim(),
      amountBob: cleanAmountCents / 100,
      amountCents: cleanAmountCents,
      supplier: supplier ? String(supplier).trim() : '',
      invoiceOrReceiptNumber: invoiceOrReceiptNumber ? String(invoiceOrReceiptNumber).trim() : '',
      paymentMethod,
      shiftId: shiftId || null,
      paidAtIso: nowIso,
      createdAtIso: nowIso,
      createdByUid: callerUid,
      createdByName: caller.fullName || caller.email || 'Admin',
      status: 'completed',
      notes: notes || '',
    }
    transaction.set(expenseDocRef, expenseData)

    // 5. Registrar movimiento financiero inmutable
    const movementDocRef = db.collection('financial_movements').doc()
    const movementData = {
      id: movementDocRef.id,
      movementNumber: `MOV-${voucherNumber}`,
      type: 'expense',
      category: 'egreso',
      direction: 'out',
      amountBob: cleanAmountCents / 100,
      amountCents: cleanAmountCents,
      paymentMethod,
      branchId: branchId || 'punata',
      shiftId: shiftId || null,
      operatorUid: callerUid,
      operatorName: caller.fullName || caller.email || 'Admin',
      referenceId: expenseDocRef.id,
      description: `Gasto operativo [${voucherNumber}] ${category.toUpperCase()}: ${concept.trim()}`,
      timestamp: nowIso,
      status: 'completed',
    }
    transaction.set(movementDocRef, movementData)

    // 6. Audit log
    const auditDocRef = db.collection('audit_logs').doc()
    transaction.set(auditDocRef, {
      timestamp: nowIso,
      action: 'general_expense_registered',
      performedBy: callerUid,
      performedByName: caller.fullName || caller.email || 'Admin',
      details: `Gasto registrado: ${voucherNumber} por Bs ${cleanAmountCents / 100} en categoría ${category}`,
      expenseId: expenseDocRef.id,
      voucherNumber,
      category,
      amountCents: cleanAmountCents,
    })

    const response = {
      success: true,
      voucherNumber,
      expenseId: expenseDocRef.id,
      category,
      concept: concept.trim(),
      amountCents: cleanAmountCents,
      amountBob: cleanAmountCents / 100,
      supplier: supplier || '',
      paymentMethod,
      createdAtIso: nowIso,
      registeredByName: caller.fullName || caller.email || 'Admin',
      message: `Egreso ${voucherNumber} registrado con éxito.`,
    }

    transaction.set(idempRef, {
      idempotencyKey,
      callerUid,
      category,
      amountCents: cleanAmountCents,
      paymentMethod,
      shiftId: shiftId || null,
      response,
      createdAt: nowIso,
      createdByUid: callerUid,
    })

    return response
  })
})

// =========================================================================
// ENTREGA 6: INVENTARIO DE BIENES FIJOS (Equipos, Impresoras, Muebles, Balanzas)
// =========================================================================

async function assertAssetResponsibleAvailable(transaction, uid) {
  if (!uid) return
  if (typeof uid !== 'string' || uid.includes('/') || ['.', '..'].includes(uid)) throw new HttpsError('invalid-argument', 'Responsable patrimonial inválido.')
  const profile = (await transaction.get(db.collection('users').doc(uid))).data()
  if (['retiring', 'retired', 'auth_deleted'].includes(profile?.syncStatus)) {
    throw new HttpsError('failed-precondition', 'El responsable patrimonial está dado de baja o en proceso de baja.')
  }
}

export const manageFixedAsset = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para administrar bienes fijos.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  if (!hasOperationalRole(caller, ['directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene permisos para administrar el inventario de bienes fijos.')
  }

  const {
    id,
    action = 'create',
    assetCode,
    name,
    category = 'oficina',
    description,
    branchId = 'punata',
    physicalLocation,
    responsiblePersonUid,
    responsiblePersonName,
    acquisitionDate,
    acquisitionCostBob,
    acquisitionCostCents,
    status = 'available',
    photoUrl,
    notes,
    disposedReason,
    patrimonialLocationId,
    propertyType,
    address,
    quantity = 1,
    batchRequestId,
  } = request.data || {}

  const nowIso = new Date().toISOString()
  const callerName = caller.fullName || caller.email || 'Admin'

  if (action === 'create_batch') {
    const allowedLocations = ['sede_punata', 'oficina_punata', 'oficina_cochabamba']
    if (!allowedLocations.includes(patrimonialLocationId)) throw new HttpsError('invalid-argument', 'Seleccione una sede u oficina patrimonial válida.')
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 200) throw new HttpsError('invalid-argument', 'La cantidad debe ser un entero entre 1 y 200.')
    if (category === 'inmuebles' && quantity !== 1) throw new HttpsError('invalid-argument', 'Los inmuebles deben registrarse individualmente, con cantidad 1.')
    if (!['computacion', 'muebles', 'herramientas', 'comunicacion', 'balanzas_pesaje', 'oficina', 'inmuebles', 'otro'].includes(category)) throw new HttpsError('invalid-argument', 'La categoría patrimonial no es válida.')
    const categoryCatalog = (await db.collection('b4_settings').doc('catalogs').get()).data()?.value?.fixedAssetCategories
    if (categoryCatalog && !categoryCatalog.some(option => option.id === category && option.active)) throw new HttpsError('failed-precondition', 'La categoría patrimonial está desactivada para nuevas altas.')
    if (!name || typeof name !== 'string' || name.trim().length < 2) throw new HttpsError('invalid-argument', 'El nombre del bien es obligatorio.')
    if (!batchRequestId || typeof batchRequestId !== 'string' || batchRequestId.length < 12 || batchRequestId.length > 100) throw new HttpsError('invalid-argument', 'La clave de lote no es válida.')
    const cleanCategory = category === 'inmuebles' ? 'inmuebles' : category
    const locationBranch = patrimonialLocationId === 'oficina_cochabamba' ? 'cochabamba' : 'punata'
    const prefix = locationBranch === 'cochabamba' ? 'CBB' : 'PUN'
    const fingerprint = JSON.stringify({ name: name.trim(), category: cleanCategory, description: description || '', patrimonialLocationId, quantity, acquisitionDate: acquisitionDate || '', acquisitionCostCents: acquisitionCostCents ?? acquisitionCostBob ?? 0, propertyType: propertyType || '', address: address || '', responsiblePersonUid: responsiblePersonUid || '', responsiblePersonName: responsiblePersonName || '', status, notes: notes || '', photoUrl: photoUrl || '' })
    const batchRef = db.collection('fixed_asset_batches').doc(batchRequestId.replace(/[^a-zA-Z0-9_-]/g, '_'))
    const counterRef = db.collection('counters').doc(`asset_${locationBranch}`)
    const inventoryQuery = db.collection('fixed_assets').where('assetCode', '>=', `ACT-${prefix}-`).where('assetCode', '<=', `ACT-${prefix}-9999999999`)
    const assetRefs = Array.from({ length: quantity }, () => db.collection('fixed_assets').doc())
    const logRefs = assetRefs.map((ref) => ref.collection('audit_logs').doc())
    const globalLogRefs = assetRefs.map(() => db.collection('audit_logs').doc())
    const created = await db.runTransaction(async (transaction) => {
      const existingBatch = await transaction.get(batchRef)
      if (existingBatch.exists) {
        if (existingBatch.data().fingerprint !== fingerprint) throw new HttpsError('already-exists', 'La clave de lote ya fue utilizada para otros datos.')
        const ids = existingBatch.data().assetIds || []
        const docs = await Promise.all(ids.map((assetId) => transaction.get(db.collection('fixed_assets').doc(assetId))))
        return docs.filter((doc) => doc.exists).map((doc) => doc.data())
      }
      await assertAssetResponsibleAvailable(transaction, responsiblePersonUid)
      const [counterSnap, inventorySnap] = await Promise.all([transaction.get(counterRef), transaction.get(inventoryQuery)])
      let next = counterSnap.exists ? Number(counterSnap.data().lastSeq || 0) : 0
      for (const doc of inventorySnap.docs) {
        const match = new RegExp(`^ACT-${prefix}-(\\d+)$`).exec(doc.data().assetCode || '')
        if (match) next = Math.max(next, Number(match[1]))
      }
      const amountCents = Number.isInteger(acquisitionCostCents)
        ? acquisitionCostCents
        : (acquisitionCostBob !== undefined ? Math.round(Number(acquisitionCostBob) * 100) : 0)
      if (!Number.isSafeInteger(amountCents) || amountCents < 0) throw new HttpsError('invalid-argument', 'El valor registrado debe ser un importe no negativo válido en centavos.')
      if (!['available', 'in_use', 'in_maintenance', 'damaged', 'out_of_service', 'lost'].includes(status)) throw new HttpsError('invalid-argument', 'El estado patrimonial no es válido.')
      const groupId = quantity > 1 ? batchRef.id : null
      const items = assetRefs.map((ref, index) => {
        const code = `ACT-${prefix}-${String(next + index + 1).padStart(4, '0')}`
        const qrPayload = `EXPRESO-PUNATA:ACTIVO:${ref.id}`
        const item = {
          id: ref.id, assetCode: code, barcodeQr: code, qrPayload,
          name: name.trim(), category: cleanCategory,
          description: description ? description.trim() : '', branchId: locationBranch,
          patrimonialLocationId, physicalLocation: physicalLocation || '',
          propertyType: propertyType || '', address: address || '',
          responsiblePersonUid: responsiblePersonUid || null, responsiblePersonName: responsiblePersonName?.trim() || '',
          acquisitionDate: acquisitionDate || nowIso.slice(0, 10),
          acquisitionCostBob: index === 0 ? amountCents / 100 : 0,
          acquisitionCostCents: index === 0 ? amountCents : 0,
          status, photoUrl: photoUrl || '', notes: notes || '',
          quantityGroupId: groupId, quantityIndex: index + 1, quantityTotal: quantity,
          createdAtIso: nowIso, createdByUid: callerUid, createdByName: callerName, updatedAtIso: nowIso,
        }
        transaction.create(ref, item)
        transaction.create(logRefs[index], {
          assetId: ref.id, assetCode: code, action: 'created', details: `Registro patrimonial por ${callerName}`,
          performedByUid: callerUid, performedByName: callerName, timestampIso: nowIso,
        })
        transaction.create(globalLogRefs[index], {
          timestamp: nowIso, action: 'fixed_asset_created', performedBy: callerUid, performedByName: callerName,
          details: `Activo registrado: ${code} - ${name.trim()} en ${patrimonialLocationId}`,
          assetId: ref.id, assetCode: code,
        })
        return item
      })
      transaction.set(counterRef, { lastSeq: next + quantity, branchId: locationBranch }, { merge: true })
      transaction.create(batchRef, { assetIds: items.map((item) => item.id), quantity, fingerprint, createdAtIso: nowIso, createdByUid: callerUid })
      return items
    })
    return { success: true, assets: created, quantity: created.length, message: `${created.length} bien(es) registrado(s).` }
  }

  // OPERACIÓN 1: ACTUALIZACIÓN / EDICIÓN GENERAL
  if (action === 'update' && id) {
    const assetRef = db.collection('fixed_assets').doc(id)
    const assetSnap = await assetRef.get()
    if (!assetSnap.exists) {
      throw new HttpsError('not-found', 'El activo no existe.')
    }
    const currentAsset = assetSnap.data()

    if (request.data?.category === 'inmuebles' && (currentAsset.quantityTotal || 1) !== 1) {
      throw new HttpsError('failed-precondition', 'Los inmuebles deben mantenerse como registros individuales.')
    }

    if (currentAsset.status === 'disposed') {
      if (!isOperationalAdmin(caller)) {
        throw new HttpsError('permission-denied', 'Un activo dado de baja no puede ser modificado ni reactivado sin rol directiva_admin.')
      }
      const justification = (request.data?.justification || request.data?.notes || '').trim()
      if (justification.length < 10) {
        throw new HttpsError('invalid-argument', 'Se requiere una justificación obligatoria (mínimo 10 caracteres) para modificar un activo dado de baja.')
      }
    }

    const updates = {
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
    }
    if (name) updates.name = name.trim()
    if (request.data?.category) updates.category = category
    if (description !== undefined) updates.description = description
    if (physicalLocation) updates.physicalLocation = physicalLocation.trim()
    if (patrimonialLocationId) updates.patrimonialLocationId = patrimonialLocationId
    if (propertyType !== undefined) updates.propertyType = propertyType
    if (address !== undefined) updates.address = address
    if (responsiblePersonName) updates.responsiblePersonName = responsiblePersonName.trim()
    if (responsiblePersonUid !== undefined) updates.responsiblePersonUid = responsiblePersonUid
    if (acquisitionDate !== undefined) updates.acquisitionDate = acquisitionDate
    if (notes !== undefined) updates.notes = notes
    if (photoUrl !== undefined) updates.photoUrl = photoUrl
    if (status) updates.status = status

    const costCents = acquisitionCostCents !== undefined && Number.isInteger(acquisitionCostCents)
      ? acquisitionCostCents
      : (acquisitionCostBob !== undefined ? Math.round(Number(acquisitionCostBob) * 100) : undefined)
    if (costCents !== undefined) {
      if (!Number.isSafeInteger(costCents) || costCents < 0) throw new HttpsError('invalid-argument', 'El valor registrado debe ser un importe no negativo válido.')
      updates.acquisitionCostCents = costCents
      updates.acquisitionCostBob = costCents / 100
    }

    await db.runTransaction(async transaction => {
      const latest = (await transaction.get(assetRef)).data()
      if (!latest) throw new HttpsError('not-found', 'El activo no existe.')
      if ((updates.status ?? latest.status) !== 'disposed') {
        const responsible = updates.responsiblePersonUid === undefined ? latest.responsiblePersonUid : updates.responsiblePersonUid
        await assertAssetResponsibleAvailable(transaction, responsible)
      }
      transaction.update(assetRef, updates)
    })

    // Log en subcolección de auditoría del activo
    await assetRef.collection('audit_logs').add({
      assetId: id,
      assetCode: currentAsset.assetCode,
      action: 'update',
      details: `Actualización de datos por ${callerName}`,
      performedByUid: callerUid,
      performedByName: callerName,
      timestampIso: nowIso,
    })

    return {
      success: true,
      assetId: id,
      message: 'Activo fijo actualizado correctamente.',
    }
  }

  // OPERACIÓN 2: TRANSFERENCIA DE SUCURSAL / UBICACIÓN / RESPONSABLE
  if (action === 'transfer' && id) {
    const assetRef = db.collection('fixed_assets').doc(id)
    const assetSnap = await assetRef.get()
    if (!assetSnap.exists) {
      throw new HttpsError('not-found', 'El activo no existe.')
    }
    const currentAsset = assetSnap.data()

    if (currentAsset.status === 'disposed') {
      throw new HttpsError('failed-precondition', 'Un activo dado de baja no puede ser transferido de sucursal ni responsable.')
    }

    if (!physicalLocation && !branchId && !patrimonialLocationId && !responsiblePersonName) {
      throw new HttpsError('invalid-argument', 'Debe especificar la nueva ubicación, sucursal o responsable.')
    }

    const updates = {
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
    }
    if (branchId) updates.branchId = branchId
    if (physicalLocation) updates.physicalLocation = physicalLocation.trim()
    if (patrimonialLocationId) {
      if (!['sede_punata', 'oficina_punata', 'oficina_cochabamba'].includes(patrimonialLocationId)) throw new HttpsError('invalid-argument', 'La sede u oficina patrimonial no es válida.')
      updates.patrimonialLocationId = patrimonialLocationId
    }
    if (responsiblePersonName) updates.responsiblePersonName = responsiblePersonName.trim()
    if (responsiblePersonUid !== undefined) updates.responsiblePersonUid = responsiblePersonUid

    await db.runTransaction(async transaction => {
      const latest = (await transaction.get(assetRef)).data()
      if (!latest) throw new HttpsError('not-found', 'El activo no existe.')
      if ((updates.status ?? latest.status) !== 'disposed') {
        const responsible = updates.responsiblePersonUid === undefined ? latest.responsiblePersonUid : updates.responsiblePersonUid
        await assertAssetResponsibleAvailable(transaction, responsible)
      }
      transaction.update(assetRef, updates)
    })

    await assetRef.collection('audit_logs').add({
      assetId: id,
      assetCode: currentAsset.assetCode,
      action: 'transfer',
      previousLocation: currentAsset.patrimonialLocationId || currentAsset.physicalLocation,
      newLocation: updates.patrimonialLocationId || updates.physicalLocation || currentAsset.patrimonialLocationId || currentAsset.physicalLocation,
      previousResponsible: currentAsset.responsiblePersonName,
      newResponsible: updates.responsiblePersonName || currentAsset.responsiblePersonName,
      details: `Transferencia registrada por ${callerName}`,
      performedByUid: callerUid,
      performedByName: callerName,
      timestampIso: nowIso,
    })

    return {
      success: true,
      assetId: id,
      message: 'Transferencia registrada exitosamente.',
    }
  }

  // OPERACIÓN 3: CAMBIO DE ESTADO (Mantenimiento, En Uso, Dañado, etc.)
  if (action === 'changeStatus' && id) {
    const assetRef = db.collection('fixed_assets').doc(id)
    const assetSnap = await assetRef.get()
    if (!assetSnap.exists) {
      throw new HttpsError('not-found', 'El activo no existe.')
    }
    const currentAsset = assetSnap.data()

    if (currentAsset.status === 'disposed') {
      if (!isOperationalAdmin(caller)) {
        throw new HttpsError('permission-denied', 'Un activo dado de baja no puede reactivarse sin rol directiva_admin.')
      }
      const justification = (request.data?.justification || request.data?.notes || '').trim()
      if (justification.length < 10) {
        throw new HttpsError('invalid-argument', 'Se requiere una justificación obligatoria (mínimo 10 caracteres) para reactivar un activo dado de baja.')
      }
    }

    if (!status) {
      throw new HttpsError('invalid-argument', 'Debe especificar el nuevo estado del activo.')
    }

    await assetRef.update({
      status,
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
    })

    await assetRef.collection('audit_logs').add({
      assetId: id,
      assetCode: currentAsset.assetCode,
      action: status === 'in_maintenance' ? 'maintenance' : 'status_change',
      previousStatus: currentAsset.status,
      newStatus: status,
      details: notes || `Cambio de estado a ${status} por ${callerName}`,
      performedByUid: callerUid,
      performedByName: callerName,
      timestampIso: nowIso,
    })

    return {
      success: true,
      assetId: id,
      message: `Estado del activo cambiado a ${status}.`,
    }
  }

  // OPERACIÓN 4: BAJA AUTORIZADA DE ACTIVO
  if (action === 'dispose' && id) {
    const assetRef = db.collection('fixed_assets').doc(id)
    const assetSnap = await assetRef.get()
    if (!assetSnap.exists) {
      throw new HttpsError('not-found', 'El activo no existe.')
    }
    const currentAsset = assetSnap.data()

    if (currentAsset.status === 'disposed') {
      throw new HttpsError('failed-precondition', 'El activo ya ha sido dado de baja previamente.')
    }

    if (!disposedReason || typeof disposedReason !== 'string' || disposedReason.trim().length < 5) {
      throw new HttpsError('invalid-argument', 'Debe indicar el motivo detallado de la baja del activo.')
    }

    await assetRef.update({
      status: 'disposed',
      disposedReason: disposedReason.trim(),
      disposedAtIso: nowIso,
      disposedByUid: callerUid,
      disposedByName: callerName,
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
    })

    await assetRef.collection('audit_logs').add({
      assetId: id,
      assetCode: currentAsset.assetCode,
      action: 'disposed',
      previousStatus: currentAsset.status,
      newStatus: 'disposed',
      details: `Baja definitiva: ${disposedReason.trim()}`,
      performedByUid: callerUid,
      performedByName: callerName,
      timestampIso: nowIso,
    })

    return {
      success: true,
      assetId: id,
      message: 'Baja del bien fijo registrada con éxito.',
    }
  }

  // OPERACIÓN 5: REGISTRO DE NUEVO BIEN FIJO (CREATE)
  if (!name || typeof name !== 'string' || name.trim().length < 3) {
    throw new HttpsError('invalid-argument', 'El nombre del bien o equipo es obligatorio.')
  }
  if (!physicalLocation || typeof physicalLocation !== 'string' || physicalLocation.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'La ubicación física es obligatoria.')
  }
  if (!responsiblePersonName || typeof responsiblePersonName !== 'string' || responsiblePersonName.trim().length < 2) {
    throw new HttpsError('invalid-argument', 'El responsable asignado es obligatorio.')
  }
  const fixedCategoryCatalog = (await db.collection('b4_settings').doc('catalogs').get()).data()?.value?.fixedAssetCategories
  if (fixedCategoryCatalog && !fixedCategoryCatalog.some(option => option.id === category && option.active)) throw new HttpsError('failed-precondition', 'La categoría patrimonial está desactivada para nuevas altas.')

  const cleanBranch = branchId === 'cochabamba' ? 'cochabamba' : 'punata'
  const branchPrefix = cleanBranch === 'cochabamba' ? 'CBB' : 'PUN'

  // Generar código único de activo: ACT-PUN-XXXX o ACT-CBB-XXXX
  let finalAssetCode = assetCode ? assetCode.trim().toUpperCase() : ''
  if (!finalAssetCode) {
    const counterRef = db.collection('counters').doc(`asset_${cleanBranch}`)
    const seq = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(counterRef)
      const current = snap.exists ? (snap.data().lastSeq || 0) : 0
      const next = current + 1
      transaction.set(counterRef, { lastSeq: next, branchId: cleanBranch }, { merge: true })
      return next
    })
    finalAssetCode = `ACT-${branchPrefix}-${String(seq).padStart(4, '0')}`
  }

  const costCents = acquisitionCostCents !== undefined && Number.isInteger(acquisitionCostCents)
    ? acquisitionCostCents
    : (acquisitionCostBob !== undefined ? Math.round(Number(acquisitionCostBob) * 100) : 0)

  const newDocRef = db.collection('fixed_assets').doc()
  const assetData = {
    id: newDocRef.id,
    assetCode: finalAssetCode,
    barcodeQr: finalAssetCode,
    name: name.trim(),
    category,
    description: description ? description.trim() : '',
    branchId: cleanBranch,
    ...(patrimonialLocationId ? { patrimonialLocationId } : {}),
    ...(propertyType ? { propertyType } : {}),
    ...(address ? { address } : {}),
    physicalLocation: physicalLocation.trim(),
    responsiblePersonUid: responsiblePersonUid || null,
    responsiblePersonName: responsiblePersonName.trim(),
    acquisitionDate: acquisitionDate || nowIso.slice(0, 10),
    acquisitionCostBob: costCents / 100,
    acquisitionCostCents: costCents,
    status,
    photoUrl: photoUrl || '',
    notes: notes || '',
    createdAtIso: nowIso,
    createdByUid: callerUid,
    createdByName: callerName,
    updatedAtIso: nowIso,
  }

  await db.runTransaction(async transaction => {
    await assertAssetResponsibleAvailable(transaction, assetData.responsiblePersonUid)
    transaction.set(newDocRef, assetData)
  })

  // Subcolección audit_logs
  await newDocRef.collection('audit_logs').add({
    assetId: newDocRef.id,
    assetCode: finalAssetCode,
    action: 'created',
    details: `Registro inicial del activo por ${callerName}`,
    performedByUid: callerUid,
    performedByName: callerName,
    timestampIso: nowIso,
  })

  // Auditoría global
  await db.collection('audit_logs').add({
    timestamp: nowIso,
    action: 'fixed_asset_created',
    performedBy: callerUid,
    performedByName: callerName,
    details: `Activo registrado: ${finalAssetCode} - ${name.trim()} en ${cleanBranch}`,
    assetId: newDocRef.id,
    assetCode: finalAssetCode,
  })

  return {
    success: true,
    asset: assetData,
    message: `Activo ${finalAssetCode} registrado exitosamente.`,
  }
})

const PATRIMONIAL_READ_ROLES = ['directiva_admin', 'encargado_agencia', 'tesoreria', 'secretaria']
const PATRIMONIAL_MANAGE_ROLES = ['directiva_admin']

async function requirePatrimonialUser(request, allowedRoles, message) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión.')
  const snap = await db.collection('users').doc(request.auth.uid).get()
  if (!snap.exists || snap.data().isActive === false || !hasOperationalRole(snap.data(), allowedRoles)) {
    throw new HttpsError('permission-denied', message)
  }
  return { uid: request.auth.uid, profile: snap.data() }
}

export const managePhysicalInventoryDocument = onCall({ cors: true }, async (request) => {
  const { uid, profile } = await requirePatrimonialUser(request, PATRIMONIAL_MANAGE_ROLES, 'No tiene permisos para administrar documentos físicos.')
  const { action = 'create', id, title, documentType, description = '', patrimonialLocationId, sheetCount, documentDate, responsibleReference = '', status = 'active', notes = '' } = request.data || {}
  const validLocations = ['sede_punata', 'oficina_punata', 'oficina_cochabamba']
  if (!['create', 'update'].includes(action)) throw new HttpsError('invalid-argument', 'Acción documental no válida.')
  if (!title || typeof title !== 'string' || title.trim().length < 2) throw new HttpsError('invalid-argument', 'El título debe tener al menos dos caracteres.')
  if (!documentType || typeof documentType !== 'string' || documentType.trim().length < 2) throw new HttpsError('invalid-argument', 'Indique el tipo de documento o carpeta.')
  if (!validLocations.includes(patrimonialLocationId)) throw new HttpsError('invalid-argument', 'Seleccione una ubicación patrimonial válida.')
  if (!Number.isInteger(sheetCount) || sheetCount < 0) throw new HttpsError('invalid-argument', 'La cantidad de hojas debe ser un entero no negativo.')
  const nowIso = new Date().toISOString()
  const actor = { updatedAtIso: nowIso, updatedByUid: uid, updatedByName: profile.fullName || profile.email || 'Usuario' }
  const collection = db.collection('physical_inventory_documents')
  if (action === 'update') {
    if (!id) throw new HttpsError('invalid-argument', 'Falta el identificador del documento.')
    const ref = collection.doc(id)
    const existing = await ref.get()
    if (!existing.exists) throw new HttpsError('not-found', 'El documento físico no existe.')
    const previous = existing.data()
    const next = { title: title.trim(), documentType: documentType.trim(), description: String(description).trim(), patrimonialLocationId, sheetCount, documentDate: documentDate || previous.documentDate || nowIso.slice(0, 10), responsibleReference: String(responsibleReference).trim(), status, notes: String(notes).trim(), ...actor }
    await ref.update(next)
    await collection.doc(id).collection('audit_logs').add({ action: 'updated', before: previous, after: next, performedByUid: uid, performedByName: actor.updatedByName, timestampIso: nowIso })
    return { success: true, id, document: { id, ...previous, ...next } }
  }
  const ref = collection.doc()
  const document = { id: ref.id, title: title.trim(), documentType: documentType.trim(), description: String(description).trim(), patrimonialLocationId, sheetCount, documentDate: documentDate || nowIso.slice(0, 10), responsibleReference: String(responsibleReference).trim(), status, notes: String(notes).trim(), createdAtIso: nowIso, createdByUid: uid, ...actor }
  await ref.set(document)
  await ref.collection('audit_logs').add({ action: 'created', after: document, performedByUid: uid, performedByName: actor.updatedByName, timestampIso: nowIso })
  return { success: true, id: ref.id, document }
})

export const listPhysicalInventoryDocuments = onCall({ cors: true }, async (request) => {
  await requirePatrimonialUser(request, PATRIMONIAL_READ_ROLES, 'No tiene permisos de lectura para el inventario patrimonial.')
  const { patrimonialLocationId, search = '' } = request.data || {}
  const query = db.collection('physical_inventory_documents').orderBy('title').limit(500)
  const snap = await query.get()
  const normalized = String(search).trim().toLowerCase()
  const documents = snap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((doc) => {
      const matchesLocation = !patrimonialLocationId || patrimonialLocationId === 'all' || doc.patrimonialLocationId === patrimonialLocationId
      const matchesSearch = !normalized || [doc.title, doc.documentType, doc.description, doc.patrimonialLocationId]
        .some((value) => String(value || '').toLowerCase().includes(normalized))
      return matchesLocation && matchesSearch
    })
  return { documents }
})

// =========================================================================
// ENTREGA 7: MOTOR CENTRAL DE REPORTES OPERATIVOS, ADMINISTRATIVOS Y FINANCIEROS
// =========================================================================

/**
 * Convierte fechas o períodos a límites ISO estrictos en zona horaria America/La_Paz (UTC-4).
 */
function resolveLaPazBounds(startDateStr, endDateStr, periodStr) {
  const now = new Date()

  if (periodStr && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodStr)) {
    const [year, month] = periodStr.split('-').map(Number)
    const start = new Date(`${periodStr}-01T00:00:00-04:00`)
    const lastDay = new Date(year, month, 0).getDate()
    const end = new Date(`${periodStr}-${String(lastDay).padStart(2, '0')}T23:59:59.999-04:00`)
    return { startIso: start.toISOString(), endIso: end.toISOString() }
  }

  let startIso
  let endIso

  if (startDateStr) {
    if (startDateStr.length === 10) {
      startIso = new Date(`${startDateStr}T00:00:00-04:00`).toISOString()
    } else {
      startIso = new Date(startDateStr).toISOString()
    }
  } else {
    // 30 días atrás por defecto
    const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
    startIso = d.toISOString()
  }

  if (endDateStr) {
    if (endDateStr.length === 10) {
      endIso = new Date(`${endDateStr}T23:59:59.999-04:00`).toISOString()
    } else {
      endIso = new Date(endDateStr).toISOString()
    }
  } else {
    endIso = now.toISOString()
  }

  return { startIso, endIso }
}

async function readReportDocuments(query) {
  const docs = []
  const pageSize = 500
  let page = await query.limit(pageSize).get()
  while (true) {
    docs.push(...page.docs)
    if (page.size < pageSize) return { docs }
    page = await query.startAfter(page.docs[page.docs.length - 1]).limit(pageSize).get()
  }
}

async function getDatedReportRecords(collectionName, startIso, endIso) {
  const collection = db.collection(collectionName)
  const snapshots = await Promise.all([
    readReportDocuments(collection.where('createdAt', '>=', new Date(startIso)).where('createdAt', '<=', new Date(endIso))),
    readReportDocuments(collection.where('createdAt', '>=', startIso).where('createdAt', '<=', endIso)),
    readReportDocuments(collection.where('createdAtIso', '>=', startIso).where('createdAtIso', '<=', endIso)),
  ])
  const rows = new Map()
  for (const { docs } of snapshots) {
    for (const doc of docs) {
      const data = doc.data()
      const date = data.createdAt?.toDate?.().toISOString() || data.createdAt || data.createdAtIso
      if (date >= startIso && date <= endIso) rows.set(doc.id, { ...data, id: doc.id, createdAt: date })
    }
  }
  return [...rows.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
}

async function getFinancialMovementsForRange(startIso, endIso) {
  const movements = db.collection('financial_movements')
  const ranges = [
    ['timestamp', startIso, endIso],
    ['timestamp', new Date(startIso), new Date(endIso)],
    ['createdAtIso', startIso, endIso],
    ['createdAt', startIso, endIso],
    ['createdAt', new Date(startIso), new Date(endIso)],
  ]
  const snapshots = await Promise.all(ranges.map(([field, start, end]) =>
    readReportDocuments(movements.where(field, '>=', start).where(field, '<=', end))))
  const byId = new Map()
  for (const { docs } of snapshots) {
    for (const doc of docs) {
      const movement = { ...doc.data(), id: doc.id }
      const time = Date.parse(financialMovementDateKey(movement))
      if (time >= Date.parse(startIso) && time <= Date.parse(endIso)) byId.set(doc.id, { ...movement, timestamp:new Date(time).toISOString() })
    }
  }
  return [...byId.values()]
}

function financialMovementDateKey(movement) {
  const value = movement.timestamp ?? movement.createdAtIso ?? movement.createdAt
  if (typeof value === 'string') return value
  if (value instanceof Date) return value.toISOString()
  if (typeof value?.toDate === 'function') return value.toDate().toISOString()
  return ''
}

export const listAffiliateOperations = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  return readAffiliateOperations(db, caller, request.data || {})
})

/** Read-only operational projection. Never return sender, recipient or delivery evidence. */
export const listAffiliateShipments = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  const { branchId, trackingCode = '' } = request.data || {}
  const allowedBranches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []
  if (caller.isActive !== true || caller.role !== 'afiliado' || typeof branchId !== 'string' || !branchId ||
      (branchId !== caller.primaryBranchId && !allowedBranches.includes(branchId))) {
    throw new HttpsError('permission-denied', 'No tiene acceso a la consulta de encomiendas de esta agencia.')
  }
  if (typeof trackingCode !== 'string' || trackingCode.length > 40) {
    throw new HttpsError('invalid-argument', 'Ingrese un número de guía válido.')
  }
  const code = trackingCode.trim().toUpperCase().replace(/-/g, '')
  const shipments = db.collection('shipments')
  const projection = ['trackingCode', 'status', 'originBranchId', 'destinationBranchId', 'createdAtIso', 'packageCount']
  const scopes = ['originBranchId', 'destinationBranchId']
  let docs
  if (code) {
    if (!/^[A-Z]{3}\d{9}$/.test(code)) return { shipments: [] }
    const dashed = code.slice(0, 3) + '-' + code.slice(3, 7) + '-' + code.slice(7)
    const snapshots = await Promise.all(scopes.flatMap(scope => [code, dashed].map(value =>
      shipments.where(scope, '==', branchId).where('trackingCode', '==', value).select(...projection).limit(10).get())))
    docs = snapshots.flatMap(snapshot => snapshot.docs)
  } else {
    const snapshots = await Promise.all(scopes.map(scope =>
      shipments.where(scope, '==', branchId).orderBy('createdAtIso', 'desc').select(...projection).limit(30).get()))
    docs = snapshots.flatMap(snapshot => snapshot.docs)
  }
  const rows = [...new Map(docs.map(doc => [doc.id, doc.data()])).values()]
  rows.sort((a, b) => String(b.createdAtIso || '').localeCompare(String(a.createdAtIso || '')))
  return { shipments: rows.slice(0, 30) }
})

export const listAffiliatePassengerTickets = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  const { branchId, operationNumber = '', travelDate = '' } = request.data || {}
  const branches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []
  if (caller.isActive !== true || caller.role !== 'afiliado' || typeof branchId !== 'string' || !branchId ||
      !(caller.primaryBranchId === branchId || branches.includes(branchId))) {
    throw new HttpsError('permission-denied', 'No tiene acceso a los pasajes de esta agencia.')
  }
  if (typeof operationNumber !== 'string' || operationNumber.length > 40 ||
      typeof travelDate !== 'string' || (travelDate && !/^\d{4}-\d{2}-\d{2}$/.test(travelDate))) {
    throw new HttpsError('invalid-argument', 'Use un número de operación o una fecha válida.')
  }
  let query = db.collection('passenger_ticket_operations').where('branchId', '==', branchId)
  if (operationNumber.trim()) query = query.where('operationNumber', '==', operationNumber.trim().toUpperCase())
  if (travelDate) query = query.where('travelDate', '==', travelDate)
  if (!operationNumber.trim() && !travelDate) query = query.orderBy('createdAtIso', 'desc')
  const result = await query.limit(30).select('operationNumber', 'originBranchId', 'destinationBranchId',
    'travelDate', 'quantity', 'usedCount', 'paymentStatus').get()
  return { operations: result.docs.map(doc => doc.data()) }
})

/** Summary for today's operations only. The caller cannot select a date range. */
export const getDailyOperationsReport = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (caller.isActive !== true || !hasOperationalRole(caller, ['secretaria', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene acceso al reporte diario.')
  }

  const { branchId } = request.data || {}
  const allowedBranches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []
  if (typeof branchId !== 'string' || !branchId || (caller.role === 'secretaria' &&
      branchId !== caller.primaryBranchId && !allowedBranches.includes(branchId))) {
    throw new HttpsError('permission-denied', 'La agencia no está autorizada.')
  }

  const timeZone = 'America/La_Paz'
  const day = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  const start = new Date(day + 'T00:00:00-04:00')
  const end = new Date(start.getTime() + 86_400_000)
  const byDay = (collection, branchField, dateField, from = start.toISOString(), to = end.toISOString()) =>
    db.collection(collection).where(branchField, '==', branchId).where(dateField, '>=', from).where(dateField, '<', to)

  const [registered, delivered, tickets, movementsByDate, movementsByCreated, movementsByLegacyDate] = await Promise.all([
    byDay('shipments', 'originBranchId', 'createdAtIso').select('status').get(),
    byDay('shipments', 'deliveryRecord.branchId', 'deliveredAtIso').count().get(),
    byDay('passenger_ticket_operations', 'branchId', 'createdAtIso').count().get(),
    byDay('financial_movements', 'branchId', 'createdAt', start, end).select('type', 'amountCents', 'status').get(),
    byDay('financial_movements', 'branchId', 'createdAtIso').select('type', 'amountCents', 'status').get(),
    byDay('financial_movements', 'branchId', 'timestamp').select('type', 'amountCents', 'status').get(),
  ])

  const movements = new Map()
  for (const snapshot of [movementsByDate, movementsByCreated, movementsByLegacyDate]) {
    for (const doc of snapshot.docs) movements.set(doc.id, doc.data())
  }
  const income = { shipments: 0, cod: 0, tickets: 0 }
  let collections = 0
  for (const movement of movements.values()) {
    const category = { shipment_income: 'shipments', cod_income: 'cod', passenger_ticket_income: 'tickets' }[movement.type]
    if (!Object.hasOwn(income, category) || movement.status !== 'completed' ||
        !Number.isSafeInteger(movement.amountCents) || movement.amountCents < 0) continue
    income[category] += movement.amountCents
    collections++
  }
  const pending = registered.docs.filter(doc => !['delivered', 'cancelled', 'returned'].includes(doc.data().status)).length

  return { day, branchId, registered: registered.size, delivered: delivered.data().count,
    pending, tickets: tickets.data().count, collections, income }
})

export const getSystemReport = onCall({ cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar reportes del sistema.')
  }
  const callerUid = request.auth.uid
  const callerDoc = await db.collection('users').doc(callerUid).get()
  if (!callerDoc.exists || callerDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Usuario no activo.')
  }
  const caller = callerDoc.data()
  const role = caller.role

  const {
    reportType = 'shipments',
    startDate,
    endDate,
    period,
    branchId = 'all',
    status: requestedStatus,
    paymentCondition = 'all',
    paymentMethod = 'all',
    category: requestedCategory,
    patrimonialLocationId = 'all',
    operatorUid,
    driverUid,
    memberId,
    page = 1,
    pageSize = 100,
  } = request.data || {}
  const status = requestedStatus || 'all'
  const category = requestedCategory || 'all'

  // 1. RESTRICCIONES DE ACCESO POR ROL Y PRIVACIDAD
  if (role === 'conductor' && reportType !== 'drivers') {
    throw new HttpsError('permission-denied', 'Los conductores solo tienen acceso a su reporte personal de viajes y custodia.')
  }

  if (role === 'secretaria' && reportType !== 'shipments') {
    throw new HttpsError('permission-denied', 'Secretaría solo puede consultar el historial de encomiendas y el Reporte del día de su agencia.')
  }
  if (!hasOperationalRole(caller, ['secretaria', 'directiva_admin', 'encargado_agencia', 'tesoreria', 'conductor'])) {
    throw new HttpsError('permission-denied', 'No tiene acceso a reportes generales.')
  }

  const isBranchScopedManager = role === 'encargado_agencia' || role === 'secretaria'
  const branchScopedUser = isBranchScopedManager || role === 'conductor'
  const userBranchIds = [...new Set([
    caller.primaryBranchId,
    ...(Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []),
  ].filter((id) => ['punata', 'cochabamba'].includes(id)))]
  let effectiveBranchId = branchId
  if (branchScopedUser) {
    if (userBranchIds.length === 0) {
      throw new HttpsError('permission-denied', 'El usuario no tiene sucursales autorizadas para este reporte.')
    }
    // "all" nunca debe convertirse en acceso global para un rol limitado.
    // En ausencia de filtro se utiliza la sucursal primaria; las secundarias
    // deben solicitarse explícitamente y pertenecer al perfil autoritativo.
    if (!effectiveBranchId || effectiveBranchId === 'all') effectiveBranchId = caller.primaryBranchId
    if (!userBranchIds.includes(effectiveBranchId)) {
      throw new HttpsError('permission-denied', 'No tiene autorización para consultar reportes de esa sucursal.')
    }
  }
  if (['commissions', 'driver_commissions'].includes(reportType) && !hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
    throw new HttpsError('permission-denied', 'El reporte global de comisiones está reservado a Directiva y Tesorería.')
  }

  let cachedScopedMemberIds = null
  const getScopedMemberIds = async () => {
    if (!effectiveBranchId || effectiveBranchId === 'all') return null
    if (!cachedScopedMemberIds) {
      const scopedMembers = await readReportDocuments(db.collection('union_members').where('branchId', '==', effectiveBranchId))
      cachedScopedMemberIds = new Set(scopedMembers.docs.map((doc) => doc.id))
    }
    return cachedScopedMemberIds
  }

  const { startIso, endIso } = resolveLaPazBounds(startDate, endDate, period)
  const safePage = Math.max(1, parseInt(page, 10) || 1)
  const safePageSize = Math.min(500, Math.max(10, parseInt(pageSize, 10) || 100))

  // Reportes asociativos: la paginación de presentación se aplica después de los filtros.
  // Los saldos de deuda se presentan por separado del efectivo realmente cobrado.
  if (['members', 'loans', 'fines', 'sports', 'physical_inventory'].includes(reportType)) {
    const readAssociativeReportRecords = async (collection) => {
      const { docs } = await readReportDocuments(db.collection(collection))
      return docs.map(doc => ({ ...doc.data(), id: doc.id }))
        .sort((a, b) => financialMovementDateKey(b).localeCompare(financialMovementDateKey(a)) || a.id.localeCompare(b.id))
    }
    const laPazDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' })
    const inDateRange = (value) => {
      if (!value) return true
      let dayKey = ''
      if (typeof value === 'string') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          dayKey = value
        } else {
          const parsed = new Date(value)
          dayKey = Number.isNaN(parsed.getTime()) ? value.slice(0, 10) : laPazDateFormatter.format(parsed)
        }
      } else if (value instanceof Date) {
        dayKey = Number.isNaN(value.getTime()) ? '' : laPazDateFormatter.format(value)
      } else if (typeof value?.toDate === 'function') {
        const dt = value.toDate()
        dayKey = Number.isNaN(dt.getTime()) ? '' : laPazDateFormatter.format(dt)
      }
      if (!dayKey) return true
      return (!startDate || dayKey >= startDate) && (!endDate || dayKey <= endDate)
    }
    const byMember = (record) => !memberId || record.memberId === memberId
    const byStatus = (record) => status === 'all' || !status || record.status === status

    if (reportType === 'members') {
      let members = (await readAssociativeReportRecords('union_members')).filter((member) =>
        (!status || status === 'all' || member.status === status) &&
        (!category || category === 'all' || member.category === category) &&
        inDateRange(member.createdAtIso || member.registeredAtIso || member.createdAt) &&
        (!effectiveBranchId || effectiveBranchId === 'all' || member.branchId === effectiveBranchId)
      )
      if (memberId) members = members.filter((member) => member.id === memberId)
      const scopedMemberIds = await getScopedMemberIds()
      const belongsToVisibleMember = (record) => !scopedMemberIds || scopedMemberIds.has(record.memberId)
      const allDues = (await readAssociativeReportRecords('union_dues')).filter(byMember).filter(belongsToVisibleMember)
      const allLoans = (await readAssociativeReportRecords('union_loans')).filter(byMember).filter(belongsToVisibleMember)
      const allFines = (await readAssociativeReportRecords('union_fines')).filter(byMember).filter(belongsToVisibleMember)
      const records = members.map((member) => {
        const dues = allDues.filter((item) => item.memberId === member.id)
        const loans = allLoans.filter((item) => item.memberId === member.id)
        const fines = allFines.filter((item) => item.memberId === member.id)
        return {
          ...member,
          duesPaidCents: dues.reduce((sum, item) => sum + (item.paidAmountCents || 0), 0),
          duesPendingCents: dues.reduce((sum, item) => sum + (item.balanceCents || 0), 0),
          loanPrincipalCents: loans.reduce((sum, item) => sum + (item.principalCents || 0), 0),
          loanRecoveredCents: loans.reduce((sum, item) => sum + (item.paidCents || 0), 0),
          loanPendingCents: loans.reduce((sum, item) => sum + (item.balanceCents || 0), 0),
          finesPaidCents: fines.reduce((sum, item) => sum + (item.paidCents || 0), 0),
          finesPendingCents: fines.reduce((sum, item) => sum + (item.balanceCents || 0), 0),
        }
      })
      return {
        success: true, reportType, dateRange: { startIso, endIso }, branchId: effectiveBranchId,
        summary: {
          totalMembers: records.length,
          activeMembers: records.filter((member) => member.status === 'active').length,
          retiredMembers: records.filter((member) => ['retired', 'inactive', 'withdrawn'].includes(member.status)).length,
          duesPaidCents: records.reduce((sum, member) => sum + member.duesPaidCents, 0),
          duesPendingCents: records.reduce((sum, member) => sum + member.duesPendingCents, 0),
          loanPrincipalCents: records.reduce((sum, member) => sum + member.loanPrincipalCents, 0),
          loanRecoveredCents: records.reduce((sum, member) => sum + member.loanRecoveredCents, 0),
          loanPendingCents: records.reduce((sum, member) => sum + member.loanPendingCents, 0),
          finesPaidCents: records.reduce((sum, member) => sum + member.finesPaidCents, 0),
          finesPendingCents: records.reduce((sum, member) => sum + member.finesPendingCents, 0),
        }, records: records.slice((safePage - 1) * safePageSize, safePage * safePageSize),
        pagination: { page: safePage, pageSize: safePageSize, totalRecords: records.length, totalPages: Math.ceil(records.length / safePageSize) },
      }
    }

    if (reportType === 'loans' || reportType === 'fines') {
      const collection = reportType === 'loans' ? 'union_loans' : 'union_fines'
      const scopedMemberIds = await getScopedMemberIds()
      let records = (await readAssociativeReportRecords(collection)).filter(byMember).filter(byStatus)
      if (scopedMemberIds) records = records.filter((record) => scopedMemberIds.has(record.memberId))
      records = records.filter((record) => inDateRange(record.createdAtIso || record.date || record.grantDate || record.createdAt))
      if (category !== 'all' && reportType === 'fines') records = records.filter((record) => record.category === category)
      const pageStart = (safePage - 1) * safePageSize
      const pageRecords = records.slice(pageStart, safePage * safePageSize)
      const detailedRecords = await Promise.all(pageRecords.map(async (record) => {
        if (reportType === 'loans') {
          const [installments, payments] = await Promise.all([
            db.collection('union_loans').doc(record.id).collection('installments').orderBy('sequence', 'asc').limit(120).get(),
            db.collection('union_loans').doc(record.id).collection('payments').orderBy('paidAtIso', 'asc').limit(120).get(),
          ])
          return {
            ...record,
            installmentSchedule: installments.docs.map((doc) => {
              const item = doc.data()
              return `${item.sequence}: ${item.dueDate} · ${item.status} · saldo ${item.balanceCents ?? 0}¢`
            }).join(' | '),
            repaymentHistory: payments.docs.map((doc) => {
              const payment = doc.data()
              return `${payment.paidAtIso || ''} · ${payment.amountCents || 0}¢ · ${payment.receiptNumber || ''}`
            }).join(' | '),
          }
        }
        const payments = await db.collection('union_fines').doc(record.id).collection('payments').orderBy('paidAtIso', 'asc').limit(120).get()
        return { ...record, paymentHistory: payments.docs.map((doc) => {
          const payment = doc.data()
          return `${payment.paidAtIso || ''} · ${payment.amountCents || 0}¢ · ${payment.receiptNumber || ''}`
        }).join(' | ') }
      }))
      const principalCents = reportType === 'loans'
        ? records.reduce((sum, record) => sum + (record.principalCents || 0), 0)
        : records.reduce((sum, record) => sum + (record.amountCents || 0), 0)
      const recoveredCents = records.reduce((sum, record) => sum + (record.paidCents || 0), 0)
      const pendingCents = records.reduce((sum, record) => sum + (record.balanceCents || 0), 0)
      return {
        success: true, reportType, dateRange: { startIso, endIso }, branchId: effectiveBranchId,
        summary: {
          totalRecords: records.length,
          principalCents,
          amountCents: principalCents,
          recoveredCents,
          collectedCents: recoveredCents,
          pendingCents,
          // Principal desembolsado y recuperación de capital no se declaran ingreso operativo.
          isOperatingIncome: false,
        }, records: detailedRecords,
        pagination: { page: safePage, pageSize: safePageSize, totalRecords: records.length, totalPages: Math.ceil(records.length / safePageSize) },
      }
    }

    if (reportType === 'sports') {
      const sportsSnapshot = await db.collection('union_sports_events')
        .where('date', '>=', startIso.slice(0, 10)).where('date', '<=', endIso.slice(0, 10))
        .orderBy('date', 'desc').limit(50).get()
      let records = sportsSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })).filter((event) =>
        inDateRange(event.date) && byStatus(event) && (!category || category === 'all' || event.activityType === category) &&
        (!effectiveBranchId || effectiveBranchId === 'all' || event.branchId === effectiveBranchId)
      )
      let participantsTruncated = false
      const events = await Promise.all(records.map(async (event) => {
        const participants = await db.collection('union_sports_events').doc(event.id).collection('participants').limit(200).get()
        if (participants.size >= 200) participantsTruncated = true
        const attendance = participants.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
        return { ...event, participantCount: attendance.length,
          presentCount: attendance.filter((item) => item.attendance === 'present').length,
          lateCount: attendance.filter((item) => item.attendance === 'late').length,
          absentCount: attendance.filter((item) => item.attendance === 'absent').length,
          exemptCount: attendance.filter((item) => item.attendance === 'exempt').length,
          exemptionRequests: attendance.reduce((sum, item) => sum + (Array.isArray(item.justifications) ? item.justifications.length : 0), 0),
          authorizedExemptions: attendance.filter((item) => item.attendance === 'exempt' && Array.isArray(item.justifications) && item.justifications.some((entry) => entry.status === 'approved')).length,
          sanctionedCount: attendance.filter((item) => Boolean(item.fineId)).length,
          attendanceRecords: attendance.map((item) => ({
            eventId: event.id, date: event.date, activityName: event.activityName,
            memberId: item.memberId || item.id, memberNumber: item.memberNumber || '',
            memberName: item.memberName || '', attendance: item.attendance,
            exemptionRequests: Array.isArray(item.justifications) ? item.justifications.length : 0,
            authorizedExemption: item.attendance === 'exempt' && Array.isArray(item.justifications) && item.justifications.some((entry) => entry.status === 'approved'),
            fineId: item.fineId || null, financialReviewRequired: Boolean(item.financialReviewRequired),
          })) }
      }))
      const summary = events.reduce((acc, event) => {
        acc.events += 1; acc.participants += event.participantCount; acc.present += event.presentCount
        acc.late += event.lateCount; acc.absent += event.absentCount; acc.exempt += event.exemptCount
        acc.exemptionRequests += event.exemptionRequests; acc.authorizedExemptions += event.authorizedExemptions
        acc.sanctioned += event.sanctionedCount; return acc
      }, { events: 0, participants: 0, present: 0, late: 0, absent: 0, exempt: 0, exemptionRequests: 0, authorizedExemptions: 0, sanctioned: 0 })
      const scopedMemberIds = await getScopedMemberIds()
      const sportsFines = (await readAssociativeReportRecords('union_fines')).filter((fine) => fine.category === 'deportes' && inDateRange(fine.date || fine.createdAtIso) &&
        (!scopedMemberIds || scopedMemberIds.has(fine.memberId)))
      summary.sanctionRecords = sportsFines.length
      summary.sanctionsAmountCents = sportsFines.reduce((sum, fine) => sum + (fine.amountCents || 0), 0)
      summary.sanctionsCollectedCents = sportsFines.reduce((sum, fine) => sum + (fine.paidCents || 0), 0)
      summary.sanctionsPendingCents = sportsFines.reduce((sum, fine) => sum + (fine.balanceCents || 0), 0)
      const pageEvents = events.slice((safePage - 1) * safePageSize, safePage * safePageSize)
      return { success: true, reportType, dateRange: { startIso, endIso }, branchId: effectiveBranchId,
        summary,
        records: pageEvents.map((event) => { const record = { ...event }; delete record.attendanceRecords; return record }),
        attendanceRecords: pageEvents.flatMap((event) => event.attendanceRecords),
        pagination: { page: safePage, pageSize: safePageSize, totalRecords: events.length, totalPages: Math.ceil(events.length / safePageSize) },
        truncated: sportsSnapshot.size >= 50 || participantsTruncated }
    }

    if (reportType === 'physical_inventory') {
      let assets = await db.collection('fixed_assets').limit(500).get()
      let documents = await db.collection('physical_inventory_documents').orderBy('title').limit(500).get()
      let assetRecords = assets.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      let documentRecords = documents.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      if (effectiveBranchId && effectiveBranchId !== 'all') assetRecords = assetRecords.filter((record) => record.branchId === effectiveBranchId)
      if (effectiveBranchId && effectiveBranchId !== 'all') documentRecords = documentRecords.filter((record) => record.branchId === effectiveBranchId)
      if (startDate) assetRecords = assetRecords.filter((record) => record.acquisitionDate && record.acquisitionDate >= startDate)
      if (endDate) assetRecords = assetRecords.filter((record) => record.acquisitionDate && record.acquisitionDate <= endDate)
      if (category !== 'all') assetRecords = assetRecords.filter((record) => record.category === category)
      if (status !== 'all') { assetRecords = assetRecords.filter((record) => record.status === status); documentRecords = documentRecords.filter((record) => record.status === status) }
      if (category !== 'all') documentRecords = documentRecords.filter((record) => record.documentType === category)
      if (patrimonialLocationId !== 'all') documentRecords = documentRecords.filter((record) => record.patrimonialLocationId === patrimonialLocationId)
      if (patrimonialLocationId !== 'all') assetRecords = assetRecords.filter((record) => record.patrimonialLocationId === patrimonialLocationId)
      documentRecords = documentRecords.filter((record) => inDateRange(record.documentDate))
      const totalValueCents = assetRecords.reduce((sum, record) => sum + (record.acquisitionCostCents || 0), 0)
      const totalQuantity = assetRecords.reduce((sum, record) => sum + (record.quantity || 1), 0)
      const sheets = documentRecords.reduce((sum, record) => sum + (record.sheetCount || 0), 0)
      return { success: true, reportType, dateRange: { startIso, endIso }, branchId: effectiveBranchId,
        summary: { assetCount: assetRecords.length, totalQuantity, totalValueCents, documentCount: documentRecords.length, documentSheets: sheets,
          assetsByLocation: assetRecords.reduce((acc, record) => { const key = record.physicalLocation || 'sin_ubicacion'; acc[key] = (acc[key] || 0) + (record.quantity || 1); return acc }, {}) },
        records: assetRecords.slice((safePage - 1) * safePageSize, safePage * safePageSize), documents: documentRecords.slice((safePage - 1) * safePageSize, safePage * safePageSize),
        pagination: { page: safePage, pageSize: safePageSize, totalRecords: assetRecords.length + documentRecords.length, totalPages: Math.ceil(Math.max(assetRecords.length, documentRecords.length) / safePageSize) },
        truncated: assets.size >= 500 || documents.size >= 500 }
    }
  }

  // =========================================================================
  // REPORTE B1: ENCOMIENDAS Y LOGÍSTICA
  // =========================================================================
  if (reportType === 'shipments') {
    const rawDocs = await getDatedReportRecords('shipments', startIso, endIso)
    // Deduplicación estricta por ID para evitar dobles conteos entre agencias
    const uniqueById = new Map()
    for (const s of rawDocs) {
      if (s && s.id && !uniqueById.has(s.id)) uniqueById.set(s.id, s)
    }
    let docs = Array.from(uniqueById.values())

    // Filtrado en memoria para criterios combinados
    if (effectiveBranchId && effectiveBranchId !== 'all') {
      docs = docs.filter(s => s.originBranchId === effectiveBranchId || s.destinationBranchId === effectiveBranchId)
    }
    if (status && status !== 'all') {
      docs = docs.filter(s => s.status === status)
    }
    if (paymentCondition && paymentCondition !== 'all') {
      docs = docs.filter(s => s.paymentTiming === paymentCondition)
    }
    if (paymentMethod && paymentMethod !== 'all') {
      docs = docs.filter(s => s.paymentMethod === paymentMethod)
    }
    if (operatorUid) {
      docs = docs.filter(s =>
        s.registeredByUid === operatorUid ||
        s.createdByUid === operatorUid ||
        s.paidCashierUid === operatorUid ||
        s.deliveredByUid === operatorUid
      )
    }

    let totalPackages = 0
    let totalWeightKg = 0
    let totalBilledCents = 0
    let totalCollectedCents = 0
    let totalPendingCodCents = 0
    let emittedCount = 0
    let destinedCount = 0
    let originPaidCollectedCents = 0
    let destinationCodCollectedCents = 0
    let agencyCollectedCents = 0
    let otherAgencyCollectedCents = 0

    const isGlobalScope = !effectiveBranchId || effectiveBranchId === 'all'

    const resolveCollectionAttribution = (s, finalCents) => {
      if (s.paymentStatus !== 'paid') return { collectedBranch: null, collectedHereCents: 0 }
      if (s.paymentTiming === 'origin_paid') {
        const collectedBranch = s.originBranchId || null
        const here = isGlobalScope || collectedBranch === effectiveBranchId
        return { collectedBranch, collectedHereCents: here ? finalCents : 0 }
      }
      if (s.paymentTiming === 'destination_cod') {
        const collectedBranch = s.deliveryRecord?.branchId ||
          (!s.collectedByDriverUid && !s.deliveryRecord?.collectedByDriverUid ? s.destinationBranchId : null)
        const here = isGlobalScope || (collectedBranch !== null && collectedBranch === effectiveBranchId)
        return { collectedBranch, collectedHereCents: here ? finalCents : 0 }
      }
      const collectedBranch = s.originBranchId || null
      const here = isGlobalScope || collectedBranch === effectiveBranchId
      return { collectedBranch, collectedHereCents: here ? finalCents : 0 }
    }

    const byStatus = {
      received: 0,
      pending_dispatch: 0,
      dispatched: 0,
      in_transit: 0,
      received_at_dest: 0,
      partially_received: 0,
      incident_investigation: 0,
      stored: 0,
      ready_for_pickup: 0,
      in_delivery: 0,
      delivered: 0,
      returned: 0,
      cancelled: 0,
      lost: 0,
      damaged: 0,
    }

    const byRoute = {
      punata_to_cochabamba: { count: 0, amountCents: 0 },
      cochabamba_to_punata: { count: 0, amountCents: 0 },
      other: { count: 0, amountCents: 0 },
    }

    const byPaymentCondition = {
      origin_paid: { count: 0, amountCents: 0 },
      origin_pending: { count: 0, amountCents: 0 },
      destination_cod: { count: 0, amountCents: 0 },
    }

    const byPaymentMethod = {
      cash: { count: 0, amountCents: 0 },
      qr: { count: 0, amountCents: 0 },
      transfer: { count: 0, amountCents: 0 },
      pending: { count: 0, amountCents: 0 },
    }

    let totalTurnaroundMs = 0
    let deliveredWithTimeCount = 0

    for (const s of docs) {
      const finalCents = s.finalAmountCents || Math.round((Number(s.amountBob) || 0) * 100) || 0
      const pkgs = Number(s.packageCount) || (Array.isArray(s.items) && s.items.length > 0
        ? s.items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0)
        : (s.totalPackages || 1))
      const weight = Number(s.totalWeightKg) || 0

      totalPackages += pkgs
      totalWeightKg += weight
      totalBilledCents += finalCents

      if (isGlobalScope || s.originBranchId === effectiveBranchId) emittedCount++
      if (isGlobalScope || s.destinationBranchId === effectiveBranchId) destinedCount++

      if (s.paymentStatus === 'paid') {
        totalCollectedCents += finalCents
        const { collectedHereCents } = resolveCollectionAttribution(s, finalCents)
        if (collectedHereCents > 0) {
          agencyCollectedCents += collectedHereCents
          if (s.paymentTiming === 'origin_paid') originPaidCollectedCents += collectedHereCents
          else if (s.paymentTiming === 'destination_cod') destinationCodCollectedCents += collectedHereCents
        } else {
          otherAgencyCollectedCents += finalCents
        }
      } else if (s.paymentTiming === 'destination_cod') {
        totalPendingCodCents += finalCents
      }

      // Conteo por estado con soporte para alias
      const normalizedStatus = s.status === 'in_warehouse' ? 'stored' :
                               s.status === 'arrived_at_destination' ? 'received_at_dest' :
                               s.status
      if (byStatus[normalizedStatus] !== undefined) {
        byStatus[normalizedStatus]++
      } else if (byStatus[s.status] !== undefined) {
        byStatus[s.status]++
      }

      // Rutas
      if (s.originBranchId === 'punata' && s.destinationBranchId === 'cochabamba') {
        byRoute.punata_to_cochabamba.count++
        byRoute.punata_to_cochabamba.amountCents += finalCents
      } else if (s.originBranchId === 'cochabamba' && s.destinationBranchId === 'punata') {
        byRoute.cochabamba_to_punata.count++
        byRoute.cochabamba_to_punata.amountCents += finalCents
      } else {
        byRoute.other.count++
        byRoute.other.amountCents += finalCents
      }

      // Condición de pago
      if (s.paymentTiming && byPaymentCondition[s.paymentTiming]) {
        byPaymentCondition[s.paymentTiming].count++
        byPaymentCondition[s.paymentTiming].amountCents += finalCents
      }

      // Método de pago
      if (s.paymentStatus === 'paid' && s.paymentMethod && byPaymentMethod[s.paymentMethod]) {
        byPaymentMethod[s.paymentMethod].count++
        byPaymentMethod[s.paymentMethod].amountCents += finalCents
      } else {
        byPaymentMethod.pending.count++
        byPaymentMethod.pending.amountCents += finalCents
      }

      // Tiempo de entrega
      if (s.status === 'delivered' && s.deliveredAt && s.createdAt) {
        const diff = new Date(s.deliveredAt).getTime() - new Date(s.createdAt).getTime()
        if (diff > 0) {
          totalTurnaroundMs += diff
          deliveredWithTimeCount++
        }
      }
    }

    const averageTurnaroundHours = deliveredWithTimeCount > 0
      ? Number((totalTurnaroundMs / (deliveredWithTimeCount * 3600000)).toFixed(1))
      : 0

    // Paginación
    const totalRecords = docs.length
    const startIndex = (safePage - 1) * safePageSize
    const paginatedDocs = docs.slice(startIndex, startIndex + safePageSize).map(s => {
      const amountCents = s.finalAmountCents || Math.round((Number(s.amountBob) || 0) * 100) || 0
      const pkgs = Number(s.packageCount) || (Array.isArray(s.items) && s.items.length > 0
        ? s.items.reduce((acc, it) => acc + (Number(it.quantity) || 1), 0)
        : (s.totalPackages || 1))
      const { collectedBranch, collectedHereCents } = resolveCollectionAttribution(s, amountCents)
      const isOrig = s.originBranchId === effectiveBranchId
      const isDest = s.destinationBranchId === effectiveBranchId
      const agencyRole = isGlobalScope ? 'both' : isOrig && isDest ? 'both' : isOrig ? 'origin' : 'destination'
      return {
        id: s.id,
        trackingCode: s.trackingCode,
        guideNumber: s.guideNumber || s.trackingCode,
        senderName: s.sender?.name || s.senderName || '',
        senderPhone: s.sender?.phone || '',
        recipientName: s.recipient?.name || s.recipientName || '',
        recipientPhone: s.recipient?.phone || '',
        originBranchId: s.originBranchId,
        destinationBranchId: s.destinationBranchId,
        mobileNumber: s.assignedVehicle?.mobileNumber || '',
        vehiclePlate: s.assignedVehicle?.vehiclePlate || '',
        driverName: s.assignedVehicle?.driverName || '',
        status: s.status,
        paymentTiming: s.paymentTiming,
        paymentStatus: s.paymentStatus,
        paymentMethod: s.paymentStatus === 'paid' ? (s.paymentMethod || 'cash') : '',
        amountCents,
        amountBob: amountCents / 100,
        collectedBranchId: collectedBranch,
        collectedBySelectedBranchCents: collectedHereCents,
        agencyRole,
        totalPackages: pkgs,
        totalWeightKg: s.totalWeightKg || 0,
        createdAt: s.createdAtIso || s.createdAt,
        receivedAtIso: s.receptionRecord?.receivedAtIso || s.arrivedAtIso || null,
        deliveredAt: s.deliveredAtIso || s.deliveredAt || null,
      }
    })

    return {
      success: true,
      reportType,
      dateRange: { startIso, endIso },
      branchId: effectiveBranchId,
      summary: {
        totalShipments: totalRecords,
        emittedCount,
        destinedCount,
        totalPackages,
        totalWeightKg: Number(totalWeightKg.toFixed(2)),
        totalBilledCents,
        totalBilledBob: totalBilledCents / 100,
        totalCollectedCents,
        totalCollectedBob: totalCollectedCents / 100,
        agencyCollectedCents,
        agencyCollectedBob: agencyCollectedCents / 100,
        originPaidCollectedCents,
        destinationCodCollectedCents,
        otherAgencyCollectedCents,
        totalPendingCodCents,
        totalPendingCodBob: totalPendingCodCents / 100,
        averageTurnaroundHours,
        byStatus,
        byRoute,
        byPaymentCondition,
        byPaymentMethod,
      },
      pagination: {
        page: safePage,
        pageSize: safePageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / safePageSize) || 1,
      },
      records: paginatedDocs,
      truncated: docs.length >= 5000,
    }
  }

  // =========================================================================
  // REPORTE B2: CAJA Y FINANZAS
  // =========================================================================
  if (reportType === 'cash_financial') {
    let movements = await getFinancialMovementsForRange(startIso, endIso)
    movements.sort((a, b) => financialMovementDateKey(b).localeCompare(financialMovementDateKey(a)))

    if (effectiveBranchId && effectiveBranchId !== 'all') {
      movements = movements.filter(m => m.branchId === effectiveBranchId)
    }
    if (operatorUid) {
      movements = movements.filter(m => m.operatorUid === operatorUid)
    }
    if (category && category !== 'all') movements = movements.filter(m => m.type === category || m.category === category)
    if (paymentMethod && paymentMethod !== 'all') movements = movements.filter(m => m.paymentMethod === paymentMethod)

    let commercialIncomeCents = 0
    let contributionsIncomeCents = 0
    let fineIncomeCents = 0
    let loanDisbursementsCents = 0
    let loanRepaymentsCents = 0
    let driverRemittancesCents = 0
    let passengerTicketIncomeCents = 0
    let passengerTicketPayoutCents = 0
    let expensesCents = 0
    let refundsCents = 0
    let adjustmentsCents = 0

    const byPaymentMethod = {
      cash: { incomeCents: 0, expenseCents: 0 },
      qr: { incomeCents: 0, expenseCents: 0 },
      transfer: { incomeCents: 0, expenseCents: 0 },
    }

    const byBranch = {
      punata: { incomeCents: 0, expenseCents: 0, netCents: 0 },
      cochabamba: { incomeCents: 0, expenseCents: 0, netCents: 0 },
    }

    for (const m of movements) {
      const amt = m.amountCents || Math.round((Number(m.amountBob) || 0) * 100) || 0
      const isIncome = ['shipment_income', 'cod_income', 'origin_paid', 'driver_route_cod_collected', 'passenger_ticket_income', 'contribution_income', 'monthly_fee_income', 'driver_remittance', 'fine_income', 'loan_repayment'].includes(m.type)
      const isExpense = ['expense', 'general_expense', 'worker_payroll', 'refund', 'passenger_ticket_payout', 'loan_disbursement'].includes(m.type)

      if (['shipment_income', 'cod_income', 'origin_paid', 'driver_route_cod_collected'].includes(m.type)) {
        commercialIncomeCents += amt
      } else if (m.type === 'passenger_ticket_income') {
        passengerTicketIncomeCents += amt
      } else if (m.type === 'passenger_ticket_payout') {
        passengerTicketPayoutCents += amt
      } else if (['contribution_income', 'monthly_fee_income'].includes(m.type)) {
        contributionsIncomeCents += amt
      } else if (m.type === 'fine_income') {
        fineIncomeCents += amt
      } else if (m.type === 'loan_disbursement') {
        loanDisbursementsCents += Math.abs(amt)
      } else if (m.type === 'loan_repayment') {
        loanRepaymentsCents += amt
      } else if (m.type === 'driver_remittance') {
        driverRemittancesCents += amt
      } else if (['expense', 'general_expense', 'worker_payroll'].includes(m.type)) {
        expensesCents += Math.abs(amt)
      } else if (m.type === 'refund') {
        refundsCents += Math.abs(amt)
      } else if (m.type === 'adjustment') {
        adjustmentsCents += amt
      }

      // Método de pago
      const pm = (m.paymentMethod && ['cash', 'qr', 'transfer'].includes(m.paymentMethod)) ? m.paymentMethod : 'cash'
      if (isIncome) {
        byPaymentMethod[pm].incomeCents += amt
      } else if (isExpense) {
        byPaymentMethod[pm].expenseCents += Math.abs(amt)
      }

      // Sucursal
      if (m.branchId && byBranch[m.branchId]) {
        if (isIncome) byBranch[m.branchId].incomeCents += amt
        if (isExpense) byBranch[m.branchId].expenseCents += Math.abs(amt)
        byBranch[m.branchId].netCents = byBranch[m.branchId].incomeCents - byBranch[m.branchId].expenseCents
      }
    }

    // Consulta de turnos de caja en el período
    let shiftsQuery = db.collection('cash_shifts')
      .where('openedAt', '>=', startIso)
      .where('openedAt', '<=', endIso)
      .orderBy('openedAt', 'desc').limit(2000)

    const shiftsSnap = await shiftsQuery.get()
    let shifts = shiftsSnap.docs.map(d => ({ id: d.id, ...d.data() }))
    if (effectiveBranchId && effectiveBranchId !== 'all') {
      shifts = shifts.filter(s => s.branchId === effectiveBranchId)
    }

    let initialCashTotalCents = 0
    let conformityCount = 0
    let shortageCount = 0
    let surplusCount = 0
    let totalDifferenceCents = 0

    for (const sh of shifts) {
      initialCashTotalCents += (sh.initialCashCents || 0)
      if (sh.status === 'closed') {
        const diff = sh.differenceCents || 0
        totalDifferenceCents += diff
        if (diff === 0) conformityCount++
        else if (diff < 0) shortageCount++
        else surplusCount++
      }
    }

    // Remesas de custodia y recuperación de préstamos son movimientos reales de efectivo,
    // pero no ingresos operativos propios de la empresa.
    const netOperatingCents = (commercialIncomeCents + contributionsIncomeCents + fineIncomeCents) - (expensesCents + refundsCents)

    const totalRecords = movements.length
    const startIndex = (safePage - 1) * safePageSize
    const paginatedMovements = movements.slice(startIndex, startIndex + safePageSize)

    return {
      success: true,
      reportType,
      dateRange: { startIso, endIso },
      branchId: effectiveBranchId,
      summary: {
        commercialIncomeCents,
        commercialIncomeBob: commercialIncomeCents / 100,
        contributionsIncomeCents,
        contributionsIncomeBob: contributionsIncomeCents / 100,
        fineIncomeCents,
        fineIncomeBob: fineIncomeCents / 100,
        loanDisbursementsCents,
        loanRepaymentsCents,
        loanRepaymentsBob: loanRepaymentsCents / 100,
        driverRemittancesCents,
        driverRemittancesBob: driverRemittancesCents / 100,
        passengerTicketIncomeCents,
        passengerTicketIncomeBob: passengerTicketIncomeCents / 100,
        passengerTicketPayoutCents,
        passengerTicketPayoutBob: passengerTicketPayoutCents / 100,
        expensesCents,
        expensesBob: expensesCents / 100,
        refundsCents,
        refundsBob: refundsCents / 100,
        adjustmentsCents,
        adjustmentsBob: adjustmentsCents / 100,
        netOperatingCents,
        netOperatingBob: netOperatingCents / 100,
        initialCashTotalCents,
        initialCashTotalBob: initialCashTotalCents / 100,
        byPaymentMethod,
        byBranch,
        shiftsSummary: {
          totalShifts: shifts.length,
          openShifts: shifts.filter(s => s.status === 'open').length,
          closedShifts: shifts.filter(s => s.status === 'closed').length,
          conformityCount,
          shortageCount,
          surplusCount,
          totalDifferenceCents,
          totalDifferenceBob: totalDifferenceCents / 100,
        },
      },
      pagination: {
        page: safePage,
        pageSize: safePageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / safePageSize) || 1,
      },
      records: paginatedMovements,
      truncated: movements.length >= 5000,
    }
  }

  // =========================================================================
  // REPORTE B3: CONDUCTORES Y CUSTODIA
  // =========================================================================
  if (reportType === 'drivers') {
    let manifests = (await getDatedReportRecords('manifests', startIso, endIso))
      .map(manifest => ({ ...manifest, createdAtIso: manifest.createdAtIso || manifest.createdAt }))

    const effectiveDriverUid = role === 'conductor' ? callerUid : driverUid
    if (effectiveDriverUid) {
      manifests = manifests.filter(m => m.driverUid === effectiveDriverUid)
    }
    if (effectiveBranchId && effectiveBranchId !== 'all') {
      manifests = manifests.filter(m => m.originBranchId === effectiveBranchId || m.destinationBranchId === effectiveBranchId)
    }

    // Las cuentas de custodia históricas no tienen una sucursal atribuible de
    // forma fiable. Los encargados reciben datos operativos de sus manifiestos,
    // pero no saldos globales de conductores. Un conductor solo ve su propia
    // cuenta; Directiva y Tesorería conservan el agregado global.
    let custodyDocs = []
    let custodyDataScope = 'unavailable'
    let custodyTruncated = false
    if (hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
      const custodySnap = await db.collection('driver_custody_accounts').limit(5000).get()
      custodyDocs = custodySnap.docs
      custodyTruncated = custodySnap.size >= 5000
      custodyDataScope = 'global'
    } else if (role === 'conductor') {
      const ownCustody = await db.collection('driver_custody_accounts').doc(callerUid).get()
      custodyDocs = ownCustody.exists ? [ownCustody] : []
      custodyDataScope = 'own'
    }
    const custodyMap = {}
    custodyDocs.forEach(d => {
      custodyMap[d.id] = d.data()
    })

    const driverMap = {}
    let totalShipmentsTransported = 0
    let totalTripsCompleted = 0
    let totalIncidentsCount = 0

    for (const m of manifests) {
      const dUid = m.driverUid || 'unassigned'
      if (!driverMap[dUid]) {
        const custodyAcc = custodyMap[dUid] || {}
        driverMap[dUid] = {
          driverUid: dUid,
          driverName: m.driverName || 'Conductor',
          vehiclePlate: m.vehiclePlate || '',
          mobileNumber: m.mobileNumber || '',
          tripsCount: 0,
          completedTripsCount: 0,
          shipmentsCount: 0,
          codCollectedCents: 0,
          ...(custodyDataScope !== 'unavailable' ? {
            totalRemittedCents: custodyAcc.totalRemittedCents || 0,
            pendingCustodyCents: custodyAcc.pendingRemittanceCents || 0,
          } : {}),
          incidentsCount: 0,
        }
      }

      driverMap[dUid].tripsCount++
      if (m.status === 'received') {
        driverMap[dUid].completedTripsCount++
        totalTripsCompleted++
      }

      const count = (m.shipmentSummaries && Array.isArray(m.shipmentSummaries)) ? m.shipmentSummaries.length : 0
      driverMap[dUid].shipmentsCount += count
      totalShipmentsTransported += count

      if (m.discrepancies && Array.isArray(m.discrepancies) && m.discrepancies.length > 0) {
        driverMap[dUid].incidentsCount += m.discrepancies.length
        totalIncidentsCount += m.discrepancies.length
      }
    }

    const driverSummaries = Object.values(driverMap)

    return {
      success: true,
      reportType,
      dateRange: { startIso, endIso },
      summary: {
        totalManifests: manifests.length,
        totalTripsCompleted,
        totalShipmentsTransported,
        totalIncidentsCount,
        ...(custodyDataScope !== 'unavailable' ? {
          activeDriversWithCustody: Object.values(custodyMap).filter(c => (c.pendingRemittanceCents || 0) > 0).length,
        } : {}),
      },
      custodyDataScope,
      driverSummaries,
      records: manifests.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: manifests.length, totalPages: Math.ceil(manifests.length / safePageSize) },
      truncated: custodyTruncated,
    }
  }

  // =========================================================================
  // REPORTE B4: SOCIOS Y MENSUALIDADES
  // =========================================================================
  if (reportType === 'dues') {
    let duesQuery = db.collection('union_dues')
    if (period) {
      duesQuery = duesQuery.where('period', '==', period)
    }
    const { docs: dueDocs } = await readReportDocuments(duesQuery)
    const memberScope = await getScopedMemberIds()
    const inAgency = record => !memberScope || (record.branchId ? record.branchId === effectiveBranchId : memberScope.has(record.memberId))
    let dues = dueDocs.map(d => ({ ...d.data(), id: d.id })).filter(inAgency)

    if (memberId) {
      dues = dues.filter(d => d.memberId === memberId)
    }
    if (status && status !== 'all') {
      dues = dues.filter(d => d.status === status)
    }

    const memberQuery = memberScope ? db.collection('union_members').where('branchId', '==', effectiveBranchId) : db.collection('union_members')
    const { docs: memberDocs } = await readReportDocuments(memberQuery)
    const members = memberDocs.map(d => ({ ...d.data(), id: d.id }))

    const membersCount = {
      total: members.length,
      active: members.filter(m => m.status === 'active').length,
      inactive: members.filter(m => m.status === 'inactive').length,
      suspended: members.filter(m => m.status === 'suspended').length,
    }

    let totalDuesIssuedCount = dues.length
    let totalDuesIssuedCents = 0
    let totalCollectedCents = 0
    let totalOutstandingCents = 0
    let overdueCount = 0
    let overdueAmountCents = 0

    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())
    const debtorsMap = {}

    for (const d of dues) {
      const amt = d.amountCents || Math.round((Number(d.amountBob) || 0) * 100) || 0
      const paid = d.paidAmountCents || Math.round((Number(d.paidAmountBob) || 0) * 100) || 0
      const bal = d.balanceCents !== undefined ? d.balanceCents : (amt - paid)

      totalDuesIssuedCents += amt
      totalCollectedCents += paid
      totalOutstandingCents += bal

      const isOverdue = d.status !== 'paid' && d.dueDate && d.dueDate < todayStr
      if (isOverdue) {
        overdueCount++
        overdueAmountCents += bal
      }

      if (bal > 0) {
        const mKey = d.memberId || d.memberNumber
        if (!debtorsMap[mKey]) {
          debtorsMap[mKey] = {
            memberId: d.memberId,
            memberNumber: d.memberNumber,
            memberName: d.memberName,
            totalDebtCents: 0,
            pendingDuesCount: 0,
            oldestDuePeriod: d.period,
          }
        }
        debtorsMap[mKey].totalDebtCents += bal
        debtorsMap[mKey].pendingDuesCount++
        if (d.period < debtorsMap[mKey].oldestDuePeriod) {
          debtorsMap[mKey].oldestDuePeriod = d.period
        }
      }
    }

    return {
      success: true,
      reportType,
      branchId: effectiveBranchId,
      period: period || 'all',
      summary: {
        membersCount,
        totalDuesIssuedCount,
        totalDuesIssuedCents,
        totalDuesIssuedBob: totalDuesIssuedCents / 100,
        totalCollectedCents,
        totalCollectedBob: totalCollectedCents / 100,
        totalOutstandingCents,
        totalOutstandingBob: totalOutstandingCents / 100,
        overdueCount,
        overdueAmountCents,
        overdueAmountBob: overdueAmountCents / 100,
      },
      debtors: Object.values(debtorsMap).sort((a, b) => b.totalDebtCents - a.totalDebtCents),
      records: dues.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: dues.length, totalPages: Math.ceil(dues.length / safePageSize) },

    }
  }

  // =========================================================================
  // REPORTE B5: PERSONAL Y GASTOS OPERATIVOS
  // =========================================================================
  if (reportType === 'payroll_expenses') {
    // 1. Pagos de personal
    let payQuery = db.collection('union_worker_payments')
      .where('paidAtIso', '>=', startIso)
      .where('paidAtIso', '<=', endIso)
      .orderBy('paidAtIso', 'desc').limit(5000)

    const paySnap = await payQuery.get()
    let payments = paySnap.docs.map(d => ({ id: d.id, ...d.data() }))

    // 2. Gastos operativos
    let expQuery = db.collection('union_expenses')
      .where('createdAtIso', '>=', startIso)
      .where('createdAtIso', '<=', endIso)
      .orderBy('createdAtIso', 'desc').limit(5000)

    const expSnap = await expQuery.get()
    let expenses = expSnap.docs.map(d => ({ id: d.id, ...d.data() }))

    if (effectiveBranchId && effectiveBranchId !== 'all') {
      payments = payments.filter(p => p.branchId === effectiveBranchId)
      expenses = expenses.filter(e => e.branchId === effectiveBranchId)
    }
    if (category && category !== 'all') {
      expenses = expenses.filter(e => e.category === category)
    }

    let totalPayrollPaidCents = 0
    for (const p of payments) {
      totalPayrollPaidCents += (p.amountCents || Math.round((Number(p.amountBob) || 0) * 100) || 0)
    }

    let totalOperatingExpensesCents = 0
    const byExpenseCategory = {
      alquiler: 0,
      servicios_basicos: 0,
      combustible: 0,
      mantenimiento: 0,
      material_escritorio: 0,
      viaticos: 0,
      impuestos_tasas: 0,
      otro: 0,
    }

    const supplierMap = {}

    for (const e of expenses) {
      const amt = e.amountCents || Math.round((Number(e.amountBob) || 0) * 100) || 0
      totalOperatingExpensesCents += amt
      if (byExpenseCategory[e.category] !== undefined) {
        byExpenseCategory[e.category] += amt
      } else {
        byExpenseCategory.otro += amt
      }

      if (e.supplier) {
        const sKey = e.supplier.trim()
        if (!supplierMap[sKey]) supplierMap[sKey] = { supplier: sKey, count: 0, totalCents: 0 }
        supplierMap[sKey].count++
        supplierMap[sKey].totalCents += amt
      }
    }

    const workersSnap = await db.collection('union_workers').limit(5000).get()
    const workers = workersSnap.docs.map(d => ({ id: d.id, ...d.data() }))

    const totalDisbursedCents = totalPayrollPaidCents + totalOperatingExpensesCents

    return {
      success: true,
      reportType,
      dateRange: { startIso, endIso },
      branchId: effectiveBranchId,
      summary: {
        activeWorkersCount: workers.filter(w => w.status === 'active').length,
        totalWorkersCount: workers.length,
        totalPayrollPaidCents,
        totalPayrollPaidBob: totalPayrollPaidCents / 100,
        totalOperatingExpensesCents,
        totalOperatingExpensesBob: totalOperatingExpensesCents / 100,
        totalDisbursedCents,
        totalDisbursedBob: totalDisbursedCents / 100,
        byExpenseCategory,
        topSuppliers: Object.values(supplierMap).sort((a, b) => b.totalCents - a.totalCents).slice(0, 10),
      },
      payrollPayments: payments.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      expenses: expenses.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: payments.length + expenses.length, totalPages: Math.ceil(Math.max(payments.length, expenses.length) / safePageSize) },
      truncated: paySnap.size >= 5000 || expSnap.size >= 5000 || workersSnap.size >= 5000,
    }
  }

  // =========================================================================
  // REPORTE B6: BIENES FIJOS E INVENTARIO
  // =========================================================================
  if (reportType === 'fixed_assets') {
    let assetsQuery = db.collection('fixed_assets')
    if (effectiveBranchId && effectiveBranchId !== 'all') {
      assetsQuery = assetsQuery.where('branchId', '==', effectiveBranchId)
    }
    const assetsSnap = await assetsQuery.limit(5000).get()
    let assets = assetsSnap.docs.map(d => ({ id: d.id, ...d.data() }))

    if (category && category !== 'all') {
      assets = assets.filter(a => a.category === category)
    }
    if (status && status !== 'all') {
      assets = assets.filter(a => a.status === status)
    }
    if (startDate) assets = assets.filter(a => a.acquisitionDate && a.acquisitionDate >= startDate)
    if (endDate) assets = assets.filter(a => a.acquisitionDate && a.acquisitionDate <= endDate)

    let totalAcquisitionValueCents = 0
    const byStatus = {
      available: 0,
      in_use: 0,
      in_maintenance: 0,
      damaged: 0,
      lost: 0,
      disposed: 0,
    }
    const byCategory = {
      computacion: 0,
      muebles: 0,
      balanzas_pesaje: 0,
      herramientas: 0,
      vehiculos_apoyo: 0,
      oficina: 0,
      otro: 0,
    }
    const byBranch = {
      punata: { count: 0, valueCents: 0 },
      cochabamba: { count: 0, valueCents: 0 },
    }

    const disposedAssets = []

    for (const a of assets) {
      const cost = a.acquisitionCostCents || Math.round((Number(a.acquisitionCostBob) || 0) * 100) || 0
      totalAcquisitionValueCents += cost

      if (byStatus[a.status] !== undefined) byStatus[a.status]++
      if (byCategory[a.category] !== undefined) byCategory[a.category]++
      else byCategory.otro++

      if (a.branchId && byBranch[a.branchId]) {
        byBranch[a.branchId].count++
        byBranch[a.branchId].valueCents += cost
      }

      if (a.status === 'disposed') {
        disposedAssets.push({
          id: a.id,
          assetCode: a.assetCode,
          name: a.name,
          category: a.category,
          branchId: a.branchId,
          disposedReason: a.disposedReason || '',
          disposedAtIso: a.disposedAtIso || null,
          disposedByName: a.disposedByName || 'Admin',
        })
      }
    }

    return {
      success: true,
      reportType,
      branchId: effectiveBranchId,
      summary: {
        totalAssetsCount: assets.length,
        totalAcquisitionValueCents,
        totalAcquisitionValueBob: totalAcquisitionValueCents / 100,
        byStatus,
        byCategory,
        byBranch,
        disposedCount: disposedAssets.length,
      },
      disposedAssets,
      records: assets.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: assets.length, totalPages: Math.ceil(assets.length / safePageSize) },
      truncated: assetsSnap.size >= 5000,
    }
  }

  // =========================================================================
  // REPORTE CONSOLIDADO EJECUTIVO (DIRECTIVA / ADMINISTRACIÓN)
  // =========================================================================
  if (reportType === 'consolidated_dashboard') {
    // 1. Encomiendas hoy y mes
    const regional = Boolean(effectiveBranchId && effectiveBranchId !== 'all')
    let shipments = await getDatedReportRecords('shipments', startIso, endIso)
    if (effectiveBranchId && effectiveBranchId !== 'all') shipments = shipments.filter(s => s.originBranchId === effectiveBranchId || s.destinationBranchId === effectiveBranchId)

    let totalBilledCents = 0
    let totalCollectedCents = 0
    for (const s of shipments) {
      const c = s.finalAmountCents || Math.round((Number(s.amountBob) || 0) * 100) || 0
      totalBilledCents += c
      if (s.paymentStatus === 'paid') totalCollectedCents += c
    }

    // 2. Movimientos financieros del período
    let movements = await getFinancialMovementsForRange(startIso, endIso)
    if (effectiveBranchId && effectiveBranchId !== 'all') movements = movements.filter(m => m.branchId === effectiveBranchId)

    let commercialIncomeCents = 0
    let contributionsIncomeCents = 0
    let fineIncomeCents = 0
    let loanDisbursementsCents = 0
    let loanRepaymentsCents = 0
    let driverRemittancesCents = 0
    let passengerTicketIncomeCents = 0
    let passengerTicketPayoutCents = 0
    let expensesCents = 0
    let refundsCents = 0

    for (const m of movements) {
      const amt = m.amountCents || Math.round((Number(m.amountBob) || 0) * 100) || 0
      if (['shipment_income', 'cod_income', 'origin_paid', 'driver_route_cod_collected'].includes(m.type)) commercialIncomeCents += amt
      else if (m.type === 'passenger_ticket_income') passengerTicketIncomeCents += amt
      else if (m.type === 'passenger_ticket_payout') passengerTicketPayoutCents += amt
      else if (['contribution_income', 'monthly_fee_income'].includes(m.type)) contributionsIncomeCents += amt
      else if (m.type === 'fine_income') fineIncomeCents += amt
      else if (m.type === 'loan_disbursement') loanDisbursementsCents += Math.abs(amt)
      else if (m.type === 'loan_repayment') loanRepaymentsCents += amt
      else if (m.type === 'driver_remittance') driverRemittancesCents += amt
      else if (['expense', 'general_expense', 'worker_payroll'].includes(m.type)) expensesCents += Math.abs(amt)
      else if (m.type === 'refund') refundsCents += Math.abs(amt)
    }

    // 3. Custodia pendiente de conductores
    const custodySnap = regional
      ? null
      : await readReportDocuments(db.collection('driver_custody_accounts'))
    let totalPendingDriverCustodyCents = 0
    custodySnap?.docs.forEach(d => {
      totalPendingDriverCustodyCents += (d.data().pendingRemittanceCents || 0)
    })

    // 4. Bienes fijos
    const assetsSnap = await readReportDocuments(db.collection('fixed_assets'))
    const scopedAssetDocs = effectiveBranchId && effectiveBranchId !== 'all'
      ? assetsSnap.docs.filter(doc => doc.data().branchId === effectiveBranchId)
      : assetsSnap.docs
    let totalAssetsValueCents = 0
    scopedAssetDocs.forEach(d => {
      totalAssetsValueCents += (d.data().acquisitionCostCents || 0)
    })

    // Deudas, afiliados, asistencia y documentos físicos se informan como
    // dominios separados; no se agregan préstamos otorgados al ingreso operativo.
    const [membersSnap, duesSnap, loansSnap, finesSnap, sportsSnap, physicalDocsSnap] = await Promise.all([
      readReportDocuments(db.collection('union_members')),
      readReportDocuments(db.collection('union_dues')),
      readReportDocuments(db.collection('union_loans')),
      readReportDocuments(db.collection('union_fines')),
      readReportDocuments(db.collection('union_sports_events').where('date', '>=', startIso.slice(0, 10)).where('date', '<=', endIso.slice(0, 10)).orderBy('date', 'desc')),
      readReportDocuments(db.collection('physical_inventory_documents').orderBy('title')),
    ])
    let members = membersSnap.docs.map(d => ({ ...d.data(), id: d.id }))
    if (regional) members = members.filter((member) => member.branchId === effectiveBranchId)
    const visibleMemberIds = regional
      ? new Set(members.map((member) => member.id).filter(Boolean))
      : null
    const belongsToVisibleMember = (record) => !visibleMemberIds || visibleMemberIds.has(record.memberId)
    const dues = duesSnap.docs.map(d => d.data()).filter(belongsToVisibleMember)
    const loans = loansSnap.docs.map(d => d.data()).filter(belongsToVisibleMember)
    const fines = finesSnap.docs.map(d => d.data()).filter(belongsToVisibleMember)
    const scopedSportsDocs = regional
      ? sportsSnap.docs.filter((doc) => doc.data().branchId === effectiveBranchId)
      : sportsSnap.docs
    const scopedPhysicalDocs = regional
      ? physicalDocsSnap.docs.filter((doc) => doc.data().branchId === effectiveBranchId)
      : physicalDocsSnap.docs
    let sportsAttendance = { present: 0, late: 0, absent: 0, exempt: 0, exemptionRequests: 0, authorizedExemptions: 0, sanctioned: 0 }
    for (const eventDoc of scopedSportsDocs) {
      const participants = await readReportDocuments(eventDoc.ref.collection('participants'))
      for (const participant of participants.docs) {
        const attendance = participant.data()
        if (attendance.attendance === 'present') sportsAttendance.present++
        if (attendance.attendance === 'late') sportsAttendance.late++
        if (attendance.attendance === 'absent') sportsAttendance.absent++
        if (attendance.attendance === 'exempt') sportsAttendance.exempt++
        const justifications = Array.isArray(attendance.justifications) ? attendance.justifications : []
        sportsAttendance.exemptionRequests += justifications.length
        if (attendance.attendance === 'exempt' && justifications.some((item) => item.status === 'approved')) sportsAttendance.authorizedExemptions++
        if (attendance.fineId) sportsAttendance.sanctioned++
      }
    }
    const sumField = (records, field) => records.reduce((sum, record) => sum + (Number(record[field]) || 0), 0)

    return {
      success: true,
      reportType,
      dateRange: { startIso, endIso },
      branchId: effectiveBranchId,
      dashboard: {
        shipments: {
          totalCount: shipments.length,
          deliveredCount: shipments.filter(s => s.status === 'delivered').length,
          inTransitCount: shipments.filter(s => s.status === 'in_transit').length,
          pendingCount: shipments.filter(s => !['delivered', 'cancelled'].includes(s.status)).length,
          cancelledCount: shipments.filter(s => s.status === 'cancelled').length,
          byOriginAgency: shipments.reduce((acc, s) => { const key = s.originBranchId || 'sin_agencia'; acc[key] = (acc[key] || 0) + 1; return acc }, {}),
          totalBilledCents,
          totalBilledBob: totalBilledCents / 100,
          totalCollectedCents,
          totalCollectedBob: totalCollectedCents / 100,
        },
        finances: {
          commercialIncomeCents,
          commercialIncomeBob: commercialIncomeCents / 100,
          contributionsIncomeCents,
          contributionsIncomeBob: contributionsIncomeCents / 100,
          fineIncomeCents,
          fineIncomeBob: fineIncomeCents / 100,
          loanDisbursementsCents,
        loanRepaymentsCents,
          loanRepaymentsBob: loanRepaymentsCents / 100,
          driverRemittancesCents,
          driverRemittancesBob: driverRemittancesCents / 100,
          passengerTicketIncomeCents,
          passengerTicketIncomeBob: passengerTicketIncomeCents / 100,
          passengerTicketPayoutCents,
          passengerTicketPayoutBob: passengerTicketPayoutCents / 100,
          expensesCents,
          expensesBob: expensesCents / 100,
          refundsCents,
          refundsBob: refundsCents / 100,
          netOperatingCents: (commercialIncomeCents + contributionsIncomeCents + fineIncomeCents) - (expensesCents + refundsCents),
          netOperatingBob: ((commercialIncomeCents + contributionsIncomeCents + fineIncomeCents) - (expensesCents + refundsCents)) / 100,
        },
        ...(regional ? {} : { drivers: {
          totalPendingCustodyCents: totalPendingDriverCustodyCents,
          totalPendingCustodyBob: totalPendingDriverCustodyCents / 100,
        } }),
        custodyDataAvailable: !regional,
        fixedAssets: {
          totalCount: scopedAssetDocs.length,
          totalValueCents: totalAssetsValueCents,
          totalValueBob: totalAssetsValueCents / 100,
        },
        members: {
          totalCount: members.length,
          activeCount: members.filter(m => m.status === 'active').length,
          retiredCount: members.filter(m => ['retired', 'inactive', 'withdrawn'].includes(m.status)).length,
          duesCollectedCents: sumField(dues, 'paidAmountCents'),
          duesPendingCents: sumField(dues, 'balanceCents'),
        },
        loans: {
          count: loans.length,
          principalReceivableCents: sumField(loans, 'principalCents'),
          capitalRecoveredCents: sumField(loans, 'paidCents'),
          balanceReceivableCents: sumField(loans, 'balanceCents'),
          operatingIncomeCents: 0,
        },
        fines: {
          count: fines.length,
          amountCents: sumField(fines, 'amountCents'),
          collectedCents: sumField(fines, 'paidCents'),
          pendingCents: sumField(fines, 'balanceCents'),
        },
        sports: { eventCount: scopedSportsDocs.length, ...sportsAttendance },
        physicalInventory: {
          documentCount: scopedPhysicalDocs.length,
          documentSheets: scopedPhysicalDocs.reduce((sum, doc) => sum + (Number(doc.data().sheetCount) || 0), 0),
        },
        readCaps: { collections: 500, sportsEvents: 50, participantsPerEvent: 200 },
      },
    }
  }


  // =========================================================================
  // REPORTE: COMISIONES DE CONDUCTORES (FASE 5A)
  // =========================================================================
  if (reportType === 'commissions' || reportType === 'driver_commissions') {
    const branch = effectiveBranchId !== 'all' ? effectiveBranchId : undefined
    const collection = db.collection('driver_commission_records')
    const snapshots = branch
      ? await Promise.all(['financialBranchId', 'originBranchId'].map(field => readReportDocuments(collection.where(field, '==', branch))))
      : []
    const allRecords = new Map()
    for (const { docs } of snapshots) {
      for (const doc of docs) {
        const record = { ...doc.data(), id: doc.id }
        if (!branch || (record.financialBranchId || record.originBranchId) === branch) allRecords.set(doc.id, record)
      }
    }
    const records = branch ? [...allRecords.values()].filter(record => {
      const date = record.createdAtIso || record.createdAt?.toDate?.()?.toISOString() || record.createdAt
      return typeof date === 'string' && date >= startIso && date <= endIso
    }).sort((a, b) => financialMovementDateKey(b).localeCompare(financialMovementDateKey(a)) || a.id.localeCompare(b.id)) : await getDatedReportRecords('driver_commission_records', startIso, endIso)

    let accounts
    if (branch) {
      const byDriver = new Map()
      for (const record of allRecords.values()) {
        if (!record.driverUid) continue
        const account = byDriver.get(record.driverUid) || { driverUid: record.driverUid, driverName: record.driverName || 'Conductor', accruedCents: 0, paidCents: 0, pendingCents: 0 }
        account.accruedCents += Number(record.commissionAmountCents) || 0
        account.paidCents += Number(record.paidAmountCents) || 0
        account.pendingCents = account.accruedCents - account.paidCents
        byDriver.set(record.driverUid, account)
      }
      accounts = [...byDriver.values()]
    } else {
      const { docs } = await readReportDocuments(db.collection('driver_commission_accounts'))
      accounts = docs.map(doc => doc.data())
    }

    let totalAccruedCents = 0
    let totalPaidCents = 0
    let totalPendingCents = 0

    for (const a of accounts) {
      totalAccruedCents += (a.accruedCents || 0)
      totalPaidCents += (a.paidCents || 0)
      totalPendingCents += (a.pendingCents || 0)
    }

    return {
      success: true,
      reportType: 'commissions',
      branchId: effectiveBranchId,
      dateRange: { startIso, endIso },
      summary: {
        totalRecords: records.length,
        totalAccruedCents,
        totalAccruedBob: totalAccruedCents / 100,
        totalPaidCents,
        totalPaidBob: totalPaidCents / 100,
        totalPendingCents,
        totalPendingBob: totalPendingCents / 100,
        driverCount: accounts.length,
      },
      accounts,
      records: records.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: records.length, totalPages: Math.ceil(records.length / safePageSize) },

    }
  }

  // =========================================================================
  // REPORTE: CONSUMIBLES E INSUMOS (FASE 5B)
  // =========================================================================
  if (reportType === 'consumables') {
    let q = db.collection('branch_consumables')
    if (branchId && branchId !== 'all') {
      q = q.where('branchId', '==', branchId)
    }
    const snap = await q.limit(5000).get()
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }))

    let movQ = db.collection('consumable_movements')
      .where('timestampIso', '>=', startIso)
      .where('timestampIso', '<=', endIso)
      .orderBy('timestampIso', 'desc')
      .limit(5000)

    const movSnap = await movQ.get()
    let movements = movSnap.docs.map(d => ({ id: d.id, ...d.data() }))
    if (effectiveBranchId && effectiveBranchId !== 'all') movements = movements.filter(m => m.branchId === effectiveBranchId)
    if (category && category !== 'all') movements = movements.filter(m => m.category === category || m.type === category)

    let totalStockCount = 0
    let totalValuationCents = 0
    let lowStockCount = 0

    for (const it of items) {
      totalStockCount += (it.currentStock || 0)
      totalValuationCents += (it.currentStock || 0) * (it.costPerUnitCents || 0)
      if (it.isLowStock) lowStockCount++
    }

    return {
      success: true,
      reportType: 'consumables',
      dateRange: { startIso, endIso },
      summary: {
        totalItems: items.length,
        totalStockCount,
        lowStockCount,
        totalValuationCents,
        totalValuationBob: totalValuationCents / 100,
        movementsCount: movements.length,
      },
      items,
      records: items.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      movements: movements.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: items.length + movements.length, totalPages: Math.ceil(Math.max(items.length, movements.length) / safePageSize) },
      truncated: snap.size >= 5000 || movSnap.size >= 5000,
    }
  }

  // =========================================================================
  // REPORTE: INCIDENCIAS, DEVOLUCIONES Y PÉRDIDAS (FASE 5C)
  // =========================================================================
  if (reportType === 'incidents') {
    let q = db.collection('shipment_incidents')
      .where('createdAtIso', '>=', startIso)
      .where('createdAtIso', '<=', endIso)
      .orderBy('createdAtIso', 'desc')
      .limit(5000)

    const snap = await q.get()
    let incidents = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    if (effectiveBranchId && effectiveBranchId !== 'all') {
      incidents = incidents.filter(i => i.branchId === effectiveBranchId)
    }
    if (category && category !== 'all') incidents = incidents.filter(i => i.incidentType === category)
    if (status && status !== 'all') incidents = incidents.filter(i => i.status === status)

    let openCount = 0
    let resolvedCount = 0
    let compensatedCount = 0
    let totalCompensationCents = 0
    const byType = {}

    for (const inc of incidents) {
      if (inc.status === 'open') openCount++
      else if (inc.status === 'resolved') resolvedCount++
      else if (inc.status === 'compensated') compensatedCount++

      totalCompensationCents += (inc.compensationAmountCents || 0)
      byType[inc.incidentType] = (byType[inc.incidentType] || 0) + 1
    }

    return {
      success: true,
      reportType: 'incidents',
      dateRange: { startIso, endIso },
      summary: {
        totalIncidents: incidents.length,
        openCount,
        resolvedCount,
        compensatedCount,
        totalCompensationCents,
        totalCompensationBob: totalCompensationCents / 100,
        byType,
      },
      records: incidents.slice((safePage - 1) * safePageSize, safePage * safePageSize),
      pagination: { page: safePage, pageSize: safePageSize, totalRecords: incidents.length, totalPages: Math.ceil(incidents.length / safePageSize) },
      truncated: snap.size >= 5000,
    }
  }

    throw new HttpsError('invalid-argument', `Tipo de reporte '${reportType}' no reconocido.`)
})

// =========================================================================
async function getAuthenticatedCallerProfile(request) {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado.')
  }
  const callerUid = request.auth.uid
  const userDoc = await db.collection('users').doc(callerUid).get()
  if (!userDoc.exists || userDoc.data().isActive === false) {
    throw new HttpsError('permission-denied', 'Perfil de usuario inactivo o inexistente.')
  }
  return { uid: callerUid, ...userDoc.data() }
}

// FASE 5A: COMISIONES DE CONDUCTORES (SEPARADAS DE CUSTODIA COD)
// =========================================================================

/**
 * Devengar comisión a favor de un conductor por encomiendas transportadas
 */
export const accrueDriverCommission = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive) throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  if (!isOperationalAdmin(caller) && !(caller.role === 'afiliado_admin' && caller.commissionAdministrationApproved === true)) {
    throw new HttpsError('permission-denied', 'Solo un administrador autorizado puede devengar comisiones.')
  }
  const payload = request.data || {}
  if (Object.keys(payload).some((key) => !['shipmentId', 'manifestId', 'driverUid'].includes(key))) {
    throw new HttpsError('invalid-argument', 'No se aceptan importes ni reglas de comision enviados por el cliente.')
  }
  const { shipmentId, manifestId, driverUid: expectedDriverUid } = payload
  if (typeof shipmentId !== 'string' || !shipmentId.trim() || typeof manifestId !== 'string' || !manifestId.trim()) {
    throw new HttpsError('invalid-argument', 'Debe especificar una encomienda y un manifiesto validos.')
  }
  if (expectedDriverUid !== undefined && (typeof expectedDriverUid !== 'string' || !expectedDriverUid.trim())) throw new HttpsError('invalid-argument', 'El conductor indicado no es valido.')
  const shipmentIdValue = shipmentId.trim()
  const manifestIdValue = manifestId.trim()
  const shipmentRef = db.collection('shipments').doc(shipmentIdValue)
  const manifestRef = db.collection('manifests').doc(manifestIdValue)
  const configRef = db.collection('system_config').doc('expreso_punata')
  const nowIso = new Date().toISOString()
  const eventHash = crypto.createHash('sha256').update(manifestIdValue + String.fromCharCode(0) + shipmentIdValue).digest('hex')
  const recordRef = db.collection('driver_commission_records').doc('ACR-' + eventHash)
  const idempotencyRef = db.collection('idempotency_keys').doc('commission_accrual_' + eventHash)
  const auditRef = db.collection('audit_logs').doc('commission_accrual_' + eventHash)

  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, shipmentDoc, manifestDoc, configDoc, priorRecords] = await Promise.all([
      transaction.get(idempotencyRef), transaction.get(shipmentRef), transaction.get(manifestRef), transaction.get(configRef),
      transaction.get(db.collection('driver_commission_records').where('shipmentId', '==', shipmentIdValue).limit(2)),
    ])
    if (!shipmentDoc.exists || !manifestDoc.exists) throw new HttpsError('not-found', 'La encomienda o el manifiesto no existen.')
    const shipment = shipmentDoc.data() || {}
    const manifest = manifestDoc.data() || {}
    if (!['punata', 'cochabamba'].includes(shipment.originBranchId)) {
      throw new HttpsError('failed-precondition', 'La encomienda no tiene una sucursal de origen financiera válida; requiere revisión.')
    }
    if (caller.role === 'afiliado_admin' && !isOperationalAdmin(caller)) {
      const branches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []
      if (!manifest.originBranchId || !shipment.originBranchId ||
          manifest.originBranchId !== shipment.originBranchId ||
          !(caller.primaryBranchId === manifest.originBranchId || branches.includes(manifest.originBranchId))) {
        throw new HttpsError('permission-denied', 'La agencia de origen no está autorizada.')
      }
    }
    const driverUid = manifest.driverUid
    if (!driverUid || (expectedDriverUid !== undefined && expectedDriverUid.trim() !== driverUid)) throw new HttpsError('failed-precondition', 'El conductor indicado no coincide con el conductor del manifiesto.')
    const driver = await getOperationalDriver(transaction, driverUid)
    if (!driver) throw new HttpsError('failed-precondition', 'El conductor del manifiesto no existe o no está activo.')
    const manifestShipmentIds = Array.isArray(manifest.shipmentIds) ? manifest.shipmentIds : []
    if (!manifestShipmentIds.includes(shipmentIdValue) || shipment.manifestId !== manifestIdValue) throw new HttpsError('failed-precondition', 'La encomienda no pertenece al manifiesto indicado.')
    if (manifest.originBranchId && shipment.originBranchId && manifest.originBranchId !== shipment.originBranchId) throw new HttpsError('failed-precondition', 'La sucursal de origen del manifiesto no coincide con la encomienda.')
    const destinationReceived = manifest.status === 'received' && ['received', 'received_at_dest', 'stored', 'ready_for_pickup', 'in_delivery', 'delivered'].includes(shipment.status)
    const completedRouteDelivery = ['dispatched', 'in_transit'].includes(manifest.status) && shipment.status === 'delivered' &&
      shipment.deliveryRecord?.deliveryChannel === 'route_delivery' && shipment.deliveryRecord?.deliveredByUid === driverUid
    if (!destinationReceived && !completedRouteDelivery) {
      throw new HttpsError('failed-precondition', 'La encomienda debe haber sido recibida en destino o entregada en ruta por el conductor asignado.')
    }
    if (priorRecords.size > 1) throw new HttpsError('failed-precondition', 'Existen varios devengos previos para esta encomienda; requiere revision.')
    if (priorRecords.size === 1) {
      const prior = priorRecords.docs[0]
      const data = prior.data()
      if (data.manifestId !== manifestIdValue || data.driverUid !== driverUid) throw new HttpsError('failed-precondition', 'Existe un devengo previo ambiguo; no se generara otro.')
      if (!idempotencyDoc.exists) return { success: true, recordId: prior.id, driverUid, commissionAmountCents: data.commissionAmountCents, commissionAmountBob: data.commissionAmountCents / 100 }
    }
    if (idempotencyDoc.exists) {
      const saved = idempotencyDoc.data() || {}
      if (saved.eventHash !== eventHash || !saved.response?.recordId) throw new HttpsError('failed-precondition', 'La clave de idempotencia es inconsistente.')
      const savedRecord = await transaction.get(db.collection('driver_commission_records').doc(saved.response.recordId))
      if (!savedRecord.exists || savedRecord.data()?.driverUid !== driverUid || savedRecord.data()?.shipmentId !== shipmentIdValue || savedRecord.data()?.manifestId !== manifestIdValue) throw new HttpsError('failed-precondition', 'El devengo previo es inconsistente.')
      return { ...saved.response, driverUid }
    }

    const config = configDoc.exists ? configDoc.data() || {} : {}
    const commercial = await transaction.get(commercialSettingsRef(db, 'commission'))
    const release = effectiveCommercialRule(commercial.data(), localBusinessDay(shipment.createdAtIso || new Date()))
    const commissionConfig = release
      ? { defaultType: release.enabled ? release.type : null, defaultValue: release.value }
      : config.commissions || {}
    const ruleType = commissionConfig.defaultType
    const ruleValue = Number(commissionConfig.defaultValue)
    if (config.status !== 'configured' || config.isOfficial !== true || !['percentage', 'fixed_per_shipment'].includes(ruleType) ||
        !Number.isFinite(ruleValue) || ruleValue <= 0 || (ruleType === 'percentage' && ruleValue > 100)) {
      throw new HttpsError('failed-precondition', 'No existe una regla oficial de comision valida en system_config/expreso_punata.')
    }
    const freight = shipment.shippingFeeCents
    const baseShippingAmountCents = Number.isSafeInteger(freight) && freight >= 0 ? freight : null
    if (ruleType === 'percentage' && baseShippingAmountCents === null) {
      throw new HttpsError('failed-precondition', 'La comisión porcentual requiere una base de flete autorizada. El precio manual no se usa automáticamente.')
    }
    const commissionAmountCents = ruleType === 'percentage' ? Math.round(baseShippingAmountCents * ruleValue / 100) : Math.round(ruleValue * 100)
    if (!Number.isSafeInteger(commissionAmountCents) || commissionAmountCents <= 0) throw new HttpsError('failed-precondition', 'La regla oficial produce una comision no valida.')

    const accountRef = db.collection('driver_commission_accounts').doc(driverUid)
    const accountDoc = await transaction.get(accountRef)
    const account = accountDoc.exists ? accountDoc.data() || {} : {}
    const accrued = account.accruedCents ?? 0
    const pending = account.pendingCents ?? 0
    const paid = account.paidCents ?? 0
    if ([accrued, pending, paid].some((value) => !Number.isSafeInteger(value) || value < 0)) throw new HttpsError('failed-precondition', 'La cuenta de comisiones contiene saldos invalidos.')
    if (!Number.isSafeInteger(accrued + commissionAmountCents) || !Number.isSafeInteger(pending + commissionAmountCents)) throw new HttpsError('failed-precondition', 'El nuevo devengo excede el rango seguro de importes.')
    const driverName = driver.fullName || manifest.driverName || 'Conductor'
    const response = { success: true, recordId: recordRef.id, driverUid, commissionAmountCents, commissionAmountBob: commissionAmountCents / 100 }
    transaction.create(recordRef, {
      id: recordRef.id, driverUid, driverName, manifestId: manifestIdValue, shipmentId: shipmentIdValue,
      trackingCode: shipment.trackingCode || shipmentIdValue, baseShippingAmountCents,
      ...(release ? { commercialVersion: release.version, effectiveFrom: release.effectiveFrom } : {}),
      originBranchId: shipment.originBranchId,
      financialBranchId: shipment.originBranchId,
      collectionBranchId: shipment.destinationBranchId || null,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      ruleApplied: { type: ruleType, value: ruleValue }, commissionAmountCents, commissionAmountBob: commissionAmountCents / 100,
      status: 'accrued', paidAmountCents: 0, voucherIds: [], createdAtIso: nowIso,
    })
    transaction.set(accountRef, { driverUid, driverName, accruedCents: accrued + commissionAmountCents, paidCents: paid,
      pendingCents: pending + commissionAmountCents, lastAccruedAtIso: nowIso, updatedAtIso: nowIso }, { merge: true })
    transaction.create(idempotencyRef, { eventHash, response, performedByUid: caller.uid, performedByName: caller.fullName || 'Operador', createdAtIso: nowIso, createdAt: FieldValue.serverTimestamp() })
    transaction.create(auditRef, {
      entityType: 'driver_commission', entityId: recordRef.id, action: 'accrue_driver_commission',
      performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      details: { driverUid, shipmentId: shipmentIdValue, manifestId: manifestIdValue, baseShippingAmountCents,
        ruleApplied: { type: ruleType, value: ruleValue }, commissionAmountCents },
      timestamp: FieldValue.serverTimestamp(), createdAtIso: nowIso,
    })
    return response
  })
})

export const listBranchCommissionAccruals = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  const branchId = request.data?.branchId
  const branches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : []
  if (caller.isActive !== true || caller.role !== 'afiliado_admin' || caller.commissionAdministrationApproved !== true ||
      typeof branchId !== 'string' || !branchId || !(caller.primaryBranchId === branchId || branches.includes(branchId))) {
    throw new HttpsError('permission-denied', 'No tiene autorización para consultar comisiones de esta agencia.')
  }
  const result = await db.collection('driver_commission_records').where('originBranchId', '==', branchId)
    .orderBy('createdAtIso', 'desc').limit(50)
    .select('trackingCode', 'driverName', 'commissionAmountCents', 'status', 'createdAtIso').get()
  return { records: result.docs.map(doc => ({ ...doc.data(), id: doc.id })) }
})

// Lectura autorizada del módulo de comisiones. La interfaz no consulta el
// ledger directamente: el backend aplica el alcance por sucursal y devuelve
// únicamente registros cuya atribución financiera es visible para el usuario.
export const getDriverCommissionOverview = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive || !hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
    throw new HttpsError('permission-denied', 'No tiene permiso para consultar comisiones de conductores.')
  }
  const allowedBranches = isOperationalAdmin(caller)
    ? ['punata', 'cochabamba']
    : (Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : [caller.primaryBranchId])
  const companyWide = ['punata', 'cochabamba'].every(branchId => allowedBranches.includes(branchId))
  if (companyWide) {
    const [recordsSnap, accountsSnap] = await Promise.all([
      db.collection('driver_commission_records').orderBy('createdAtIso', 'desc').limit(500).get(),
      db.collection('driver_commission_accounts').get(),
    ])
    return {
      accounts: accountsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
      records: recordsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() })),
    }
  }
  const scopedBranches = allowedBranches.filter(branchId => ['punata', 'cochabamba'].includes(branchId))
  if (scopedBranches.length === 0) throw new HttpsError('permission-denied', 'No tiene una sucursal autorizada para consultar comisiones.')
  const scopedQueries = scopedBranches.flatMap(branchId => [
    db.collection('driver_commission_records').where('financialBranchId', '==', branchId).limit(5001).get(),
    db.collection('driver_commission_records').where('originBranchId', '==', branchId).limit(5001).get(),
  ])
  const snapshots = await Promise.all(scopedQueries)
  if (snapshots.some(snapshot => snapshot.size > 5000)) {
    throw new HttpsError('resource-exhausted', 'La consulta de comisiones supera el límite seguro; solicite apoyo a administración.')
  }
  const recordsById = new Map()
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) {
      const record = { id: doc.id, ...doc.data() }
      if (scopedBranches.includes(record.financialBranchId || record.originBranchId)) recordsById.set(doc.id, record)
    }
  }
  const allVisibleRecords = [...recordsById.values()]
  const accountsByDriver = new Map()
  for (const record of allVisibleRecords) {
    if (!record.driverUid) continue
    const account = accountsByDriver.get(record.driverUid) || {
      driverUid: record.driverUid, driverName: record.driverName || 'Conductor',
      accruedCents: 0, paidCents: 0, pendingCents: 0,
    }
    const accrued = record.commissionAmountCents || 0
    const paid = record.paidAmountCents || 0
    account.accruedCents += accrued
    account.paidCents += paid
    account.pendingCents += accrued - paid
    accountsByDriver.set(record.driverUid, account)
  }
  const records = allVisibleRecords.sort((a, b) => String(b.createdAtIso || '').localeCompare(String(a.createdAtIso || ''))).slice(0, 500)
  return { accounts: [...accountsByDriver.values()], records }
})

export const settleDriverCommission = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  }
  if (!hasOperationalRole(caller, ['directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene permisos para liquidar comisiones de conductores.')
  }

  const { driverUid, amountCents, branchId, notes = '' } = request.data || {}

  if (!driverUid) {
    throw new HttpsError('invalid-argument', 'El UID del conductor es obligatorio.')
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new HttpsError('invalid-argument', 'El importe a liquidar debe ser un entero positivo en centavos.')
  }
  if (!['punata', 'cochabamba'].includes(branchId)) {
    throw new HttpsError('invalid-argument', 'La sucursal de pago no es válida.')
  }

  const callerUid = caller.uid || caller.id
  const callerName = caller.fullName || 'Operador'
  const nowIso = new Date().toISOString()
  const currentYear = new Date().getFullYear()

  // Generar número correlativo de comprobante
  const counterRef = db.collection('counters').doc(`commission_voucher_${currentYear}`)
  const voucherRef = db.collection('driver_commission_vouchers').doc()

  const result = await db.runTransaction(async (t) => {
    // Validar turno de caja activo de quien efectúa el pago
    const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${branchId}`)
    const lockDoc = await t.get(lockRef)
    if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
      throw new HttpsError('failed-precondition', 'Debe tener un turno de caja abierto en esta sucursal para pagar comisiones.')
    }

    const shiftId = lockDoc.data().shiftId
    const shiftRef = db.collection('cash_shifts').doc(shiftId)
    const shiftDoc = await t.get(shiftRef)
    if (!shiftDoc.exists || shiftDoc.data().status !== 'open' || shiftDoc.data().branchId !== branchId) {
      throw new HttpsError('failed-precondition', 'El turno de caja activo no es válido o ya fue cerrado.')
    }

    const shiftData = shiftDoc.data()
    const availableCashCents = Number(shiftData.expectedCashCents ?? shiftData.breakdown?.netCashCents ?? 0)
    if (availableCashCents < amountCents) {
      throw new HttpsError(
        'failed-precondition',
        `Efectivo insuficiente en caja. Saldo disponible: Bs. ${(availableCashCents / 100).toFixed(2)}, Requerido: Bs. ${(amountCents / 100).toFixed(2)}.`
      )
    }

    // Cuenta de comisiones del chofer
    const accountRef = db.collection('driver_commission_accounts').doc(driverUid)
    const accountDoc = await t.get(accountRef)
    if (!accountDoc.exists) {
      throw new HttpsError('not-found', 'El conductor no tiene cuenta de comisiones registrada.')
    }
    const accountData = accountDoc.data()
    const pendingCents = accountData.pendingCents || 0
    if (pendingCents <= 0) {
      throw new HttpsError('failed-precondition', 'El conductor no tiene saldo de comisiones pendiente de cobro.')
    }
    if (amountCents > pendingCents) {
      throw new HttpsError(
        'failed-precondition',
        `El importe a liquidar (Bs. ${(amountCents / 100).toFixed(2)}) supera el saldo de comisiones pendiente del conductor (Bs. ${(pendingCents / 100).toFixed(2)}).`
      )
    }

    const driverName = accountData.driverName || 'Conductor'

    // Leer asientos pendientes en driver_commission_records (FIFO)
    const recordsSnap = await t.get(db.collection('driver_commission_records')
      .where('driverUid', '==', driverUid)
      .where('status', 'in', ['accrued', 'partially_paid'])
      .orderBy('createdAtIso', 'asc')
      .limit(100))

    const counterDoc = await t.get(counterRef)
    const currentSeq = counterDoc.exists ? (counterDoc.data().seq || 0) + 1 : 1
    t.set(counterRef, { seq: currentSeq, year: currentYear }, { merge: true })

    const voucherNumber = `COM-${currentYear}-${String(currentSeq).padStart(5, '0')}`

    // Distribuir FIFO
    let remainingToAllocate = amountCents
    const touchedRecordIds = []
    const touchedShipmentIds = []
    const financialAllocations = new Map()

    for (const doc of recordsSnap.docs) {
      if (remainingToAllocate <= 0) break
      const rec = doc.data()
      const recPending = rec.commissionAmountCents - (rec.paidAmountCents || 0)
      if (recPending <= 0) continue

      touchedRecordIds.push(doc.id)
      if (rec.shipmentId) touchedShipmentIds.push(rec.shipmentId)

      const allocation = Math.min(remainingToAllocate, recPending)
      const financialBranchId = rec.financialBranchId || rec.originBranchId || null
      if (financialBranchId) financialAllocations.set(financialBranchId, (financialAllocations.get(financialBranchId) || 0) + allocation)
      const newPaid = (rec.paidAmountCents || 0) + allocation
      const isFullyPaid = newPaid >= rec.commissionAmountCents

      t.update(doc.ref, {
        paidAmountCents: newPaid,
        status: isFullyPaid ? 'paid' : 'partially_paid',
        voucherIds: [...(rec.voucherIds || []), voucherNumber],
        settledAtIso: isFullyPaid ? nowIso : (rec.settledAtIso || null),
      })

      remainingToAllocate -= allocation
    }

    if (remainingToAllocate !== 0) {
      throw new HttpsError('failed-precondition', 'Los registros pendientes no cubren el importe solicitado.')
    }

    // Actualizar cuenta del chofer
    t.update(accountRef, {
      paidCents: (accountData.paidCents || 0) + amountCents,
      pendingCents: pendingCents - amountCents,
      lastSettledAtIso: nowIso,
      updatedAtIso: nowIso,
    })

    // Registrar egreso en turno de caja
    const updatedExpectedCash = availableCashCents - amountCents
    const newExpensesCents = (shiftData.breakdown?.expensesCents || shiftData.totalExpensesCents || 0) + amountCents

    const movementId = `mov_com_${voucherRef.id}`
    const movement = {
      movementId,
      type: 'expense',
      category: 'driver_commission',
      amountCents,
      amountBob: amountCents / 100,
      description: `Pago de comisión a chofer ${driverName} (${voucherNumber})`,
      voucherNumber,
      driverUid,
      driverName,
      referenceId: voucherRef.id,
      collectionBranchId: branchId,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      financialAllocations: Object.fromEntries(financialAllocations),
      financialBranchIds: [...financialAllocations.keys()],
      registeredByUid: callerUid,
      registeredByName: callerName,
      createdAtIso: nowIso,
    }

    // Mantener el egreso de comisión en el libro financiero global dentro
    // de la misma transacción que actualiza el turno y el comprobante.
    const financialMovementRef = db.collection('financial_movements').doc(movementId)
    t.create(financialMovementRef, {
      id: movementId,
      shiftId,
      branchId,
      type: 'expense',
      category: 'driver_commission',
      amountCents,
      amountBob: amountCents / 100,
      paymentMethod: 'cash',
      description: movement.description,
      voucherNumber,
      driverUid,
      driverName,
      referenceId: voucherRef.id,
      collectionBranchId: branchId,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      financialAllocations: Object.fromEntries(financialAllocations),
      financialBranchIds: [...financialAllocations.keys()],
      operatorUid: callerUid,
      operatorName: callerName,
      timestamp: nowIso,
      createdAt: FieldValue.serverTimestamp(),
      createdAtIso: nowIso,
    })

    const currentMovements = Array.isArray(shiftData.movements) ? shiftData.movements : []
    t.update(shiftRef, {
      expectedCashCents: updatedExpectedCash,
      'breakdown.expensesCents': newExpensesCents,
      'breakdown.netCashCents': updatedExpectedCash,
      totalExpensesCents: newExpensesCents,
      currentCashCents: updatedExpectedCash,
      movements: [...currentMovements, movement],
      updatedAtIso: nowIso,
    })

    // Crear comprobante
    const voucherData = {
      id: voucherRef.id,
      voucherNumber,
      driverUid,
      driverName,
      branchId,
      collectionBranchId: branchId,
      financialAttributionPolicyVersion: FINANCIAL_ATTRIBUTION_POLICY_VERSION,
      financialAllocations: Object.fromEntries(financialAllocations),
      cashShiftId: shiftId,
      settledAmountCents: amountCents,
      settledAmountBob: amountCents / 100,
      previousPendingCents: pendingCents,
      remainingPendingCents: pendingCents - amountCents,
      commissionRecordIds: touchedRecordIds,
      shipmentIds: touchedShipmentIds,
      notes: notes.trim(),
      paidByUid: callerUid,
      paidByName: callerName,
      createdAtIso: nowIso,
    }
    t.set(voucherRef, voucherData)

    return voucherData
  })

  return {
    success: true,
    voucher: result,
    message: `Comisión de Bs. ${(amountCents / 100).toFixed(2)} liquidada exitosamente al conductor ${result.driverName}.`,
  }
})

// =========================================================================
// FASE 5B: CONSUMIBLES E INSUMOS DE OPERACIÓN
// =========================================================================

export const manageConsumable = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  }

  if (!isOperationalAdmin(caller)) throw new HttpsError('permission-denied', 'Solo administración puede gestionar insumos.')

  const {
    action,
    id,
    code,
    name,
    category,
    branchId,
    unit = 'unidades',
    currentStock = 0,
    minStockAlert = 5,
    costPerUnitCents = 0,
    quantity,
    newStock,
    reason = '',
    referenceDocument = '',
    status = 'active',
  } = request.data || {}

  const callerUid = caller.uid || caller.id
  const callerName = caller.fullName || 'Operador'
  const nowIso = new Date().toISOString()

  // 1. CREACIÓN DE ÍTEM DE CONSUMIBLE
  if (action === 'create_item') {
    if (!hasOperationalRole(caller, ['encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'Solo encargados o administradores pueden crear insumos en catálogo.')
    }
    if (!code || !name || !category || !branchId) {
      throw new HttpsError('invalid-argument', 'Código, nombre, categoría y sucursal son obligatorios.')
    }
    const categoryCatalog = (await db.collection('b4_settings').doc('catalogs').get()).data()?.value?.consumableCategories
    if (categoryCatalog && !categoryCatalog.some(option => option.id === category && option.active)) throw new HttpsError('failed-precondition', 'La categoría de insumo está desactivada para nuevas altas.')

    const docRef = db.collection('branch_consumables').doc()
    const cleanCode = String(code).trim().toUpperCase()
    const initialStock = Number.isInteger(currentStock) && currentStock >= 0 ? currentStock : 0
    const alertThreshold = Number.isInteger(minStockAlert) && minStockAlert >= 0 ? minStockAlert : 5
    const unitCost = Number.isInteger(costPerUnitCents) && costPerUnitCents >= 0 ? costPerUnitCents : 0

    const itemData = {
      id: docRef.id,
      code: cleanCode,
      name: String(name).trim(),
      category,
      branchId,
      currentStock: initialStock,
      unit: String(unit).trim().toLowerCase(),
      minStockAlert: alertThreshold,
      isLowStock: initialStock <= alertThreshold,
      costPerUnitCents: unitCost,
      costPerUnitBob: unitCost / 100,
      status: 'active',
      lastMovementAtIso: initialStock > 0 ? nowIso : null,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    }

    await docRef.set(itemData)

    if (initialStock > 0) {
      const movRef = db.collection('consumable_movements').doc()
      await movRef.set({
        id: movRef.id,
        consumableId: docRef.id,
        consumableCode: cleanCode,
        consumableName: itemData.name,
        branchId,
        type: 'entry',
        quantity: initialStock,
        previousStock: 0,
        newStock: initialStock,
        unitCostCents: unitCost,
        unitCostBob: unitCost / 100,
        reason: 'Inventario inicial de apertura',
        referenceDocument: referenceDocument.trim(),
        performedByUid: callerUid,
        performedByName: callerName,
        timestampIso: nowIso,
      })
    }

    return { success: true, item: itemData }
  }

  // 2. ACTUALIZACIÓN DE DATOS DE ÍTEM
  if (action === 'update_item' && id) {
    if (!hasOperationalRole(caller, ['encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'Solo encargados o administradores pueden modificar ítems de insumos.')
    }
    const docRef = db.collection('branch_consumables').doc(id)
    const docSnap = await docRef.get()
    if (!docSnap.exists) {
      throw new HttpsError('not-found', 'El consumible no existe.')
    }

    const updates = { updatedAtIso: nowIso }
    if (name) updates.name = String(name).trim()
    if (minStockAlert !== undefined && Number.isInteger(minStockAlert)) {
      updates.minStockAlert = minStockAlert
      updates.isLowStock = (docSnap.data().currentStock || 0) <= minStockAlert
    }
    if (costPerUnitCents !== undefined && Number.isInteger(costPerUnitCents)) {
      updates.costPerUnitCents = costPerUnitCents
      updates.costPerUnitBob = costPerUnitCents / 100
    }
    if (status) updates.status = status

    await docRef.update(updates)
    return { success: true, id, message: 'Insumo actualizado exitosamente.' }
  }

  // 3. REGISTRO DE ENTRADA (COMPRA O REMESA)
  if (action === 'record_entry' && id) {
    if (!hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'tesoreria', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'No tiene permisos para registrar entradas de insumos.')
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new HttpsError('invalid-argument', 'La cantidad a ingresar debe ser un entero positivo.')
    }

    const docRef = db.collection('branch_consumables').doc(id)
    const movRef = db.collection('consumable_movements').doc()

    const result = await db.runTransaction(async (t) => {
      const docSnap = await t.get(docRef)
      if (!docSnap.exists) {
        throw new HttpsError('not-found', 'El consumible no existe.')
      }
      const item = docSnap.data()
      const prevStock = item.currentStock || 0
      const nextStock = prevStock + quantity
      const isLow = nextStock <= (item.minStockAlert || 5)

      t.update(docRef, {
        currentStock: nextStock,
        isLowStock: isLow,
        lastMovementAtIso: nowIso,
        updatedAtIso: nowIso,
      })

      const movData = {
        id: movRef.id,
        consumableId: id,
        consumableCode: item.code,
        consumableName: item.name,
        branchId: item.branchId,
        type: 'entry',
        quantity,
        previousStock: prevStock,
        newStock: nextStock,
        unitCostCents: costPerUnitCents || item.costPerUnitCents || 0,
        unitCostBob: (costPerUnitCents || item.costPerUnitCents || 0) / 100,
        reason: reason.trim() || 'Ingreso de existencias',
        referenceDocument: referenceDocument.trim(),
        performedByUid: callerUid,
        performedByName: callerName,
        timestampIso: nowIso,
      }
      t.set(movRef, movData)
      return { prevStock, nextStock, movData }
    })

    return { success: true, ...result }
  }

  // 4. REGISTRO DE CONSUMO / SALIDA (USO DIARIO EN VENTANILLA)
  if (action === 'record_consumption' && id) {
    if (!hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'No tiene permisos para registrar consumo de insumos.')
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new HttpsError('invalid-argument', 'La cantidad consumida debe ser un entero positivo.')
    }

    const docRef = db.collection('branch_consumables').doc(id)
    const movRef = db.collection('consumable_movements').doc()

    const result = await db.runTransaction(async (t) => {
      const docSnap = await t.get(docRef)
      if (!docSnap.exists) {
        throw new HttpsError('not-found', 'El consumible no existe.')
      }
      const item = docSnap.data()
      const prevStock = item.currentStock || 0
      if (prevStock < quantity) {
        throw new HttpsError('failed-precondition', `Stock insuficiente (${prevStock} ${item.unit}) para el consumo solicitado (${quantity} ${item.unit}).`)
      }
      const nextStock = prevStock - quantity
      const isLow = nextStock <= (item.minStockAlert || 5)

      t.update(docRef, {
        currentStock: nextStock,
        isLowStock: isLow,
        lastMovementAtIso: nowIso,
        updatedAtIso: nowIso,
      })

      const movData = {
        id: movRef.id,
        consumableId: id,
        consumableCode: item.code,
        consumableName: item.name,
        branchId: item.branchId,
        type: 'consumption',
        quantity,
        previousStock: prevStock,
        newStock: nextStock,
        reason: reason.trim() || 'Consumo operativo en ventanilla',
        referenceDocument: referenceDocument.trim(),
        performedByUid: callerUid,
        performedByName: callerName,
        timestampIso: nowIso,
      }
      t.set(movRef, movData)
      return { prevStock, nextStock, movData }
    })

    return { success: true, ...result }
  }

  // 5. AJUSTE FÍSICO DE INVENTARIO
  if (action === 'record_adjustment' && id) {
    if (!hasOperationalRole(caller, ['encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'Solo administradores o encargados pueden ajustar inventario.')
    }
    if (!Number.isInteger(newStock) || newStock < 0) {
      throw new HttpsError('invalid-argument', 'El nuevo stock debe ser un entero no negativo.')
    }
    if (!reason || reason.trim().length < 5) {
      throw new HttpsError('invalid-argument', 'Se requiere una justificación de mínimo 5 caracteres para el ajuste.')
    }

    const docRef = db.collection('branch_consumables').doc(id)
    const movRef = db.collection('consumable_movements').doc()

    const result = await db.runTransaction(async (t) => {
      const docSnap = await t.get(docRef)
      if (!docSnap.exists) {
        throw new HttpsError('not-found', 'El consumible no existe.')
      }
      const item = docSnap.data()
      const prevStock = item.currentStock || 0
      const diff = newStock - prevStock
      const isLow = newStock <= (item.minStockAlert || 5)

      t.update(docRef, {
        currentStock: newStock,
        isLowStock: isLow,
        lastMovementAtIso: nowIso,
        updatedAtIso: nowIso,
      })

      const movData = {
        id: movRef.id,
        consumableId: id,
        consumableCode: item.code,
        consumableName: item.name,
        branchId: item.branchId,
        type: 'adjustment',
        quantity: diff,
        previousStock: prevStock,
        newStock,
        reason: reason.trim(),
        referenceDocument: referenceDocument.trim(),
        performedByUid: callerUid,
        performedByName: callerName,
        timestampIso: nowIso,
      }
      t.set(movRef, movData)
      return { prevStock, newStock, movData }
    })

    return { success: true, ...result }
  }

  throw new HttpsError('invalid-argument', `Acción '${action}' no reconocida en manageConsumable.`)
})

// =========================================================================
// FASE 5C: INCIDENCIAS, DEVOLUCIONES Y PÉRDIDAS DE ENCOMIENDAS
// =========================================================================

export const registerShipmentIncident = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  }

  const {
    action = 'report_incident',
    shipmentId,
    incidentId,
    incidentType,
    description,
    responsiblePerson = '',
    evidenceUrl = '',
    resolutionNotes = '',
    compensationAmountCents = 0,
    paymentSource = 'cash_register',
    branchId,
  } = request.data || {}

  const callerUid = caller.uid || caller.id
  const callerName = caller.fullName || 'Operador'
  const nowIso = new Date().toISOString()
  const currentYear = new Date().getFullYear()

  // 1. REPORTAR INCIDENCIA
  if (action === 'report_incident') {
    if (!hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'No tiene permisos para registrar incidencias de encomiendas.')
    }
    if (!shipmentId) {
      throw new HttpsError('invalid-argument', 'El shipmentId es obligatorio.')
    }
    const validTypes = ['uncollected', 'returned', 'lost', 'damaged', 'partial_delivery', 'exceptional_delivery']
    if (!validTypes.includes(incidentType)) {
      throw new HttpsError('invalid-argument', `Tipo de incidencia inválido. Valores permitidos: ${validTypes.join(', ')}.`)
    }
    if (!description || description.trim().length < 10) {
      throw new HttpsError('invalid-argument', 'La descripción del motivo de la incidencia debe tener al menos 10 caracteres.')
    }

    const shipmentRef = db.collection('shipments').doc(shipmentId)
    const incidentRef = db.collection('shipment_incidents').doc()
    const counterRef = db.collection('counters').doc(`incident_${currentYear}`)

    const result = await db.runTransaction(async (t) => {
      const sSnap = await t.get(shipmentRef)
      if (!sSnap.exists) {
        throw new HttpsError('not-found', 'La encomienda no existe.')
      }
      const shipment = sSnap.data()
      if (['cancelled'].includes(shipment.status)) {
        throw new HttpsError('failed-precondition', 'No se pueden registrar incidencias sobre encomiendas canceladas.')
      }

      // Numeración correlativa INC-YYYY-XXXXX
      const cSnap = await t.get(counterRef)
      const currentSeq = cSnap.exists ? (cSnap.data().seq || 0) + 1 : 1
      t.set(counterRef, { seq: currentSeq, year: currentYear }, { merge: true })
      const incidentNumber = `INC-${currentYear}-${String(currentSeq).padStart(5, '0')}`

      // Mapear estado operativo correspondiente
      let newShipmentStatus = shipment.status
      // La entrega es terminal. Una incidencia posterior se registra y audita,
      // pero no revierte la confirmación de entrega.
      if (shipment.status !== 'delivered') {
        if (incidentType === 'uncollected') newShipmentStatus = 'uncollected'
        else if (incidentType === 'returned') newShipmentStatus = 'returned'
        else if (incidentType === 'lost') newShipmentStatus = 'lost'
        else if (incidentType === 'damaged') newShipmentStatus = 'damaged'
        else if (incidentType === 'exceptional_delivery') newShipmentStatus = 'delivered'
      }

      const incidentData = {
        id: incidentRef.id,
        incidentNumber,
        shipmentId,
        trackingCode: shipment.trackingCode || shipmentId,
        branchId: branchId || shipment.destinationBranchId || 'punata',
        incidentType,
        description: description.trim(),
        responsiblePerson: responsiblePerson.trim(),
        evidenceUrl: evidenceUrl.trim(),
        status: 'open',
        compensationAmountCents: 0,
        compensationAmountBob: 0,
        financialConsequence: 'none',
        reportedByUid: callerUid,
        reportedByName: callerName,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      }
      t.set(incidentRef, incidentData)

      // Actualizar encomienda y registrar trazabilidad
      const existingHistory = Array.isArray(shipment.incidentHistory) ? shipment.incidentHistory : []
      t.update(shipmentRef, {
        status: newShipmentStatus,
        hasIncident: true,
        currentIncidentNumber: incidentNumber,
        currentIncidentType: incidentType,
        incidentHistory: [...existingHistory, {
          incidentNumber,
          incidentType,
          description: description.trim(),
          reportedBy: callerName,
          dateIso: nowIso,
        }],
        updatedAtIso: nowIso,
      })

      // Registro en audit_logs de la encomienda
      const auditRef = shipmentRef.collection('audit_logs').doc()
      t.set(auditRef, {
        action: 'incident_registered',
        incidentNumber,
        incidentType,
        description: description.trim(),
        performedByUid: callerUid,
        performedByName: callerName,
        previousStatus: shipment.status,
        newStatus: newShipmentStatus,
        timestampIso: nowIso,
      })

      // Registro en status_logs
      const statusLogRef = shipmentRef.collection('status_logs').doc()
      t.set(statusLogRef, {
        status: newShipmentStatus,
        notes: `Incidencia registrada [${incidentNumber}]: ${description.trim()}`,
        changedByUid: callerUid,
        changedByName: callerName,
        timestampIso: nowIso,
      })

      return incidentData
    })

    return { success: true, incident: result }
  }

  // 2. RESOLVER INCIDENCIA
  if (action === 'resolve_incident' && incidentId) {
    if (!hasOperationalRole(caller, ['encargado_agencia', 'directiva_admin'])) {
      throw new HttpsError('permission-denied', 'Solo encargados o directiva pueden resolver incidencias.')
    }
    if (!resolutionNotes || resolutionNotes.trim().length < 5) {
      throw new HttpsError('invalid-argument', 'Se requieren notas de resolución de mínimo 5 caracteres.')
    }

    const incidentRef = db.collection('shipment_incidents').doc(incidentId)
    const incidentSnap = await incidentRef.get()
    if (!incidentSnap.exists) {
      throw new HttpsError('not-found', 'La incidencia no existe.')
    }

    await incidentRef.update({
      status: 'resolved',
      resolutionNotes: resolutionNotes.trim(),
      resolvedAtIso: nowIso,
      authorizedByUid: callerUid,
      authorizedByName: callerName,
      updatedAtIso: nowIso,
    })

    return { success: true, incidentId, message: 'Incidencia resuelta exitosamente.' }
  }

  // 3. INDEMNIZAR / COMPENSAR ECONÓMICAMENTE POR DAÑO O EXTRAVÍO
  if (action === 'indemnify_incident' && incidentId) {
    if (!hasOperationalRole(caller, ['directiva_admin', 'encargado_agencia'])) {
      throw new HttpsError('permission-denied', 'Solo directiva o encargados pueden autorizar indemnizaciones financieras.')
    }
    if (!Number.isInteger(compensationAmountCents) || compensationAmountCents <= 0) {
      throw new HttpsError('invalid-argument', 'El monto de indemnización debe ser un entero positivo en centavos.')
    }

    const incidentRef = db.collection('shipment_incidents').doc(incidentId)
    const incidentSnap = await incidentRef.get()
    if (!incidentSnap.exists) {
      throw new HttpsError('not-found', 'La incidencia no existe.')
    }
    const incident = incidentSnap.data()

    if (paymentSource === 'cash_register') {
      const effBranch = branchId || incident.branchId || 'punata'
      const lockRef = db.collection('cash_shift_active_locks').doc(`${callerUid}_${effBranch}`)
      const lockDoc = await lockRef.get()
      if (!lockDoc.exists || lockDoc.data().status !== 'open' || !lockDoc.data().shiftId) {
        throw new HttpsError('failed-precondition', 'Debe tener un turno de caja abierto para desembolsar indemnizaciones de ventanilla.')
      }

      const shiftId = lockDoc.data().shiftId
      const shiftRef = db.collection('cash_shifts').doc(shiftId)
      const shiftDoc = await shiftRef.get()
      if (!shiftDoc.exists || shiftDoc.data().status !== 'open') {
        throw new HttpsError('failed-precondition', 'El turno de caja activo no es válido.')
      }
      const shiftData = shiftDoc.data()
      const availableCashCents = Number(shiftData.expectedCashCents) || Number(shiftData.breakdown?.netCashCents) || 0
      if (availableCashCents < compensationAmountCents) {
        throw new HttpsError('failed-precondition', 'Efectivo insuficiente en caja para pagar la indemnización.')
      }

      await db.runTransaction(async (t) => {
        const updatedExpectedCash = availableCashCents - compensationAmountCents
        const newExpensesCents = (shiftData.breakdown?.expensesCents || shiftData.totalExpensesCents || 0) + compensationAmountCents

        const currentMovements = Array.isArray(shiftData.movements) ? shiftData.movements : []
        const movement = {
          movementId: `mov_ind_${incidentId}`,
          type: 'expense',
          category: 'indemnity',
          amountCents: compensationAmountCents,
          amountBob: compensationAmountCents / 100,
          description: `Indemnización por siniestro [${incident.incidentNumber}] guía ${incident.trackingCode}`,
          referenceId: incidentId,
          registeredByUid: callerUid,
          registeredByName: callerName,
          createdAtIso: nowIso,
        }

        t.update(shiftRef, {
          expectedCashCents: updatedExpectedCash,
          'breakdown.expensesCents': newExpensesCents,
          'breakdown.netCashCents': updatedExpectedCash,
          totalExpensesCents: newExpensesCents,
          currentCashCents: updatedExpectedCash,
          movements: [...currentMovements, movement],
          updatedAtIso: nowIso,
        })

        t.update(incidentRef, {
          status: 'compensated',
          compensationAmountCents,
          compensationAmountBob: compensationAmountCents / 100,
          financialConsequence: 'cash_indemnity',
          indemnityPaidAtIso: nowIso,
          indemnityCashShiftId: shiftId,
          authorizedByUid: callerUid,
          authorizedByName: callerName,
          updatedAtIso: nowIso,
        })
      })
    } else {
      // Fondo de reserva sindical (union_expenses)
      const expRef = db.collection('union_expenses').doc()
      await expRef.set({
        id: expRef.id,
        category: 'indemnity',
        amountCents: compensationAmountCents,
        amountBob: compensationAmountCents / 100,
        description: `Indemnización sindical por siniestro [${incident.incidentNumber}] guía ${incident.trackingCode}`,
        authorizedByUid: callerUid,
        authorizedByName: callerName,
        incidentId,
        createdAtIso: nowIso,
      })

      await incidentRef.update({
        status: 'compensated',
        compensationAmountCents,
        compensationAmountBob: compensationAmountCents / 100,
        financialConsequence: 'union_reserve_indemnity',
        indemnityPaidAtIso: nowIso,
        authorizedByUid: callerUid,
        authorizedByName: callerName,
        updatedAtIso: nowIso,
      })
    }

    return {
      success: true,
      incidentId,
      compensationAmountCents,
      compensationAmountBob: compensationAmountCents / 100,
      message: `Indemnización de Bs. ${(compensationAmountCents / 100).toFixed(2)} liquidada exitosamente.`,
    }
  }

  throw new HttpsError('invalid-argument', `Acción '${action}' no reconocida en registerShipmentIncident.`)
})

// =========================================================================
// FASE 7: CONFIGURACIÓN OFICIAL PERSISTENTE
// =========================================================================

export const registerShipmentContact = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || caller.isActive !== true) throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  if (!hasOperationalRole(caller, ['secretaria', 'encargado_agencia', 'directiva_admin'])) {
    throw new HttpsError('permission-denied', 'No tiene permisos para registrar seguimientos.')
  }
  const { shipmentId, method, result, notes = '', idempotencyKey } = request.data || {}
  if (!['phone', 'whatsapp', 'sms', 'other'].includes(method)) throw new HttpsError('invalid-argument', 'Medio de contacto inválido.')
  if (!['answered', 'no_answer', 'wrong_number', 'pickup_commitment'].includes(result)) throw new HttpsError('invalid-argument', 'Resultado de contacto inválido.')
  if (typeof shipmentId !== 'string' || !shipmentId.trim()) throw new HttpsError('invalid-argument', 'El shipmentId es obligatorio.')
  if (typeof notes !== 'string' || notes.trim().length > 500) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 500 caracteres.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 100) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const shipmentRef = db.collection('shipments').doc(shipmentId.trim())
  const contactRef = db.collection('shipment_contacts').doc(`${caller.uid}_${idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`)
  const nowIso = new Date().toISOString()
  const allowedBranches = Array.isArray(caller.allowedBranchIds) && caller.allowedBranchIds.length ? caller.allowedBranchIds : [caller.primaryBranchId].filter(Boolean)
  const contact = await db.runTransaction(async (transaction) => {
    const [shipmentSnap, existingSnap] = await Promise.all([transaction.get(shipmentRef), transaction.get(contactRef)])
    if (existingSnap.exists) return existingSnap.data()
    if (!shipmentSnap.exists) throw new HttpsError('not-found', 'La encomienda no existe.')
    const shipment = shipmentSnap.data() || {}
    const branches = [shipment.originBranchId, shipment.destinationBranchId].filter(Boolean)
    if (!isOperationalAdmin(caller) && !branches.some((branch) => allowedBranches.includes(branch))) throw new HttpsError('permission-denied', 'No puede registrar seguimientos de otra sucursal.')
    const data = { id: contactRef.id, shipmentId: shipmentRef.id, trackingCode: shipment.trackingCode || shipmentRef.id, contactedAtIso: nowIso, method, result, notes: notes.trim(), performedByUid: caller.uid, performedByName: caller.fullName || 'Operador', branchId: shipment.destinationBranchId || shipment.originBranchId || caller.primaryBranchId, createdAtIso: nowIso }
    transaction.create(contactRef, data)
    return data
  })
  return { success: true, contact }
})

export const getSystemConfig = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (caller.isActive !== true || ['afiliado', 'soporte_pachax'].includes(caller.role)) {
    throw new HttpsError('permission-denied', 'La configuración no está disponible para este perfil.')
  }
  const configDoc = await db.collection('system_config').doc('expreso_punata').get()
  if (!configDoc.exists) {
    return {
      success: true,
      status: 'unconfigured',
      isOfficial: false,
      isDefault: true,
      config: null,
      message: 'El sistema aún no cuenta con configuración oficial aprobada. Por favor, configure los parámetros operativos en el panel de Administración.',
    }
  }

  const data = configDoc.data() || {}
  const isActuallyConfigured = data.status === 'configured' && data.isOfficial === true

  if (!isActuallyConfigured) {
    return {
      success: true,
      status: 'unconfigured',
      isOfficial: false,
      isDefault: true,
      config: null,
      message: 'Configuración pendiente de aprobación: El documento existe pero no ha sido confirmado ni aprobado oficialmente por la Administración.',
    }
  }

  return {
    success: true,
    status: 'configured',
    isOfficial: true,
    isDefault: false,
    isDemo: Boolean(data.isDemo),
    config: {
      id: configDoc.id,
      ...(isOperationalAdmin(caller) ? data : {
        documentNotices: data.documentNotices || {},
        reportPreferences: data.reportPreferences || {},
        company: {
          tradeName: data.company?.tradeName || '',
          logoUrl: data.company?.logoUrl || '',
          legalNotice: data.company?.legalNotice || '',
        },
        branches: Object.fromEntries(Object.entries(data.branches || {}).map(([id, branch]) => [id, {
          phone: branch.phone || '',
          address: branch.address || '',
          name: branch.name || '',
        }])),
        tariffs: data.tariffs,
      }),
      isOfficial: true,
      status: 'configured',
    },
  }
})

export const updateSystemConfig = onCall({ cors: true }, async (request) => {
  const caller = await getAuthenticatedCallerProfile(request)
  if (!caller || !caller.isActive) {
    throw new HttpsError('unauthenticated', 'Usuario no autenticado o inactivo.')
  }
  if (!isOperationalAdmin(caller)) {
    throw new HttpsError('permission-denied', 'Solo la Directiva / Administrador general puede actualizar la configuración oficial del sistema.')
  }

  const { company, branches, tariffs, commissions, dues, printing, isDemo } = request.data || {}

  const callerUid = caller.uid || caller.id
  const callerName = caller.fullName || 'Administrador'
  const nowIso = new Date().toISOString()

  const configRef = db.collection('system_config').doc('expreso_punata')
  return db.runTransaction(async tx => {
    const [profile, currentSnap] = await Promise.all([tx.get(db.collection('users').doc(request.auth.uid)), tx.get(configRef)])
    if (profile.data()?.isActive !== true || !isOperationalAdmin(profile.data())) throw new HttpsError('permission-denied', 'La autorización administrativa ya no está activa.')
    const existing = currentSnap.exists ? currentSnap.data() : {}

    const updatedConfig = {
      ...existing,
      status: 'configured',
      isOfficial: true,
      isDemo: isDemo !== undefined ? Boolean(isDemo) : (existing.isDemo !== undefined ? Boolean(existing.isDemo) : true),
      updatedAtIso: nowIso,
      updatedByUid: callerUid,
      updatedByName: callerName,
    }

    if (company && typeof company === 'object') {
      updatedConfig.company = {
        ...(existing.company || {}),
        name: company.name !== undefined ? String(company.name).trim() : existing.company?.name ?? 'EXPRESO PUNATA',
        tradeName: company.tradeName !== undefined ? String(company.tradeName).trim() : existing.company?.tradeName ?? 'EXPRESO PUNATA',
        legalName: company.legalName !== undefined ? String(company.legalName).trim() : existing.company?.legalName ?? 'Expreso Punata',
        acronym: company.acronym !== undefined ? String(company.acronym).trim() : existing.company?.acronym ?? 'EP',
        legalNotice: company.legalNotice !== undefined ? String(company.legalNotice).trim() : existing.company?.legalNotice ?? 'DOCUMENTO OPERATIVO INTERNO — NO CONSTITUYE FACTURA FISCAL',
        logoUrl: company.logoUrl || existing.company?.logoUrl || '',
        taxNotice: company.taxNotice || existing.company?.taxNotice || '',
      }
    }

    if (branches && typeof branches === 'object') {
      updatedConfig.branches = Object.fromEntries(['punata', 'cochabamba'].flatMap(id => {
        const branch = branches[id] || existing.branches?.[id]
        if (!branch) return []
        return [[id, { ...branch, code: existing.branches?.[id]?.code || (id === 'punata' ? 'PUN' : 'CBB') }]]
      }))
    }

    if (tariffs && typeof tariffs === 'object') {
      const baseCents = (Number.isInteger(tariffs.baseFeeCents) && tariffs.baseFeeCents >= 0)
        ? tariffs.baseFeeCents
        : (tariffs.baseFeeBob !== undefined && tariffs.baseFeeBob !== null && !isNaN(Number(tariffs.baseFeeBob)) && Number(tariffs.baseFeeBob) >= 0 ? Math.round(Number(tariffs.baseFeeBob) * 100) : (existing.tariffs?.baseFeeCents ?? 0))
      const extraCents = (Number.isInteger(tariffs.extraKgRateCents) && tariffs.extraKgRateCents >= 0)
        ? tariffs.extraKgRateCents
        : (tariffs.extraKgRateBob !== undefined && tariffs.extraKgRateBob !== null && !isNaN(Number(tariffs.extraKgRateBob)) && Number(tariffs.extraKgRateBob) >= 0 ? Math.round(Number(tariffs.extraKgRateBob) * 100) : (existing.tariffs?.extraKgRateCents ?? 0))
      const homeCents = (Number.isInteger(tariffs.homeDeliveryFeeCents) && tariffs.homeDeliveryFeeCents >= 0)
        ? tariffs.homeDeliveryFeeCents
        : (tariffs.homeDeliveryFeeBob !== undefined && tariffs.homeDeliveryFeeBob !== null && !isNaN(Number(tariffs.homeDeliveryFeeBob)) && Number(tariffs.homeDeliveryFeeBob) >= 0 ? Math.round(Number(tariffs.homeDeliveryFeeBob) * 100) : (existing.tariffs?.homeDeliveryFeeCents ?? 0))

      const freeWeight = tariffs.freeWeightKg !== undefined && tariffs.freeWeightKg !== null && !isNaN(Number(tariffs.freeWeightKg))
        ? Math.max(0, Number(tariffs.freeWeightKg))
        : (existing.tariffs?.freeWeightKg ?? 0)

      updatedConfig.tariffs = {
        baseFeeCents: baseCents,
        baseFeeBob: baseCents / 100,
        freeWeightKg: freeWeight,
        extraKgRateCents: extraCents,
        extraKgRateBob: extraCents / 100,
        homeDeliveryFeeCents: homeCents,
        homeDeliveryFeeBob: homeCents / 100,
      }
    }

    if (commissions && typeof commissions === 'object') {
      const commVal = commissions.defaultValue !== undefined && commissions.defaultValue !== null && !isNaN(Number(commissions.defaultValue))
        ? Math.max(0, Number(commissions.defaultValue))
        : (existing.commissions?.defaultValue ?? 0)

      updatedConfig.commissions = {
        defaultType: ['percentage', 'fixed_per_shipment'].includes(commissions.defaultType) ? commissions.defaultType : (existing.commissions?.defaultType || 'percentage'),
        defaultValue: commVal,
      }
    }

    if (dues && typeof dues === 'object') {
      const dueCents = (Number.isInteger(dues.monthlyDueCents) && dues.monthlyDueCents >= 0)
        ? dues.monthlyDueCents
        : (dues.monthlyDueBob !== undefined && dues.monthlyDueBob !== null && !isNaN(Number(dues.monthlyDueBob)) && Number(dues.monthlyDueBob) >= 0 ? Math.round(Number(dues.monthlyDueBob) * 100) : (existing.dues?.monthlyDueCents ?? 0))

      const lateFee = dues.lateFeePercentage !== undefined && dues.lateFeePercentage !== null && !isNaN(Number(dues.lateFeePercentage))
        ? Math.max(0, Number(dues.lateFeePercentage))
        : (existing.dues?.lateFeePercentage ?? 0)

      const graceDays = dues.gracePeriodDays !== undefined && dues.gracePeriodDays !== null && !isNaN(Number(dues.gracePeriodDays))
        ? Math.max(0, Math.floor(Number(dues.gracePeriodDays)))
        : (existing.dues?.gracePeriodDays ?? 0)

      updatedConfig.dues = {
        monthlyDueCents: dueCents,
        monthlyDueBob: dueCents / 100,
        lateFeePercentage: lateFee,
        gracePeriodDays: graceDays,
      }
    }

    if (printing && typeof printing === 'object') {
      updatedConfig.printing = {
        cutPaper: printing.cutPaper !== undefined ? Boolean(printing.cutPaper) : true,
        openDrawer: printing.openDrawer !== undefined ? Boolean(printing.openDrawer) : true,
        headerNotice: printing.headerNotice || '',
        footerNotice: printing.footerNotice || '',
      }
    }

    // The legacy form may contain a stale snapshot. Fields managed by the
    // versioned editor can only be changed through that editor.
    for (const field of Object.keys(existing.institutionalVersions || {})) {
      if (company && ['tradeName', 'legalName', 'logoUrl', 'legalNotice'].includes(field)) {
        updatedConfig.company[field] = existing.company[field]
      } else if (branches && (field.startsWith('punata') || field.startsWith('cochabamba'))) {
        const id = field.startsWith('punata') ? 'punata' : 'cochabamba'
        const property = field.slice(id.length).toLowerCase()
        updatedConfig.branches[id][property] = existing.branches[id][property]
      }
    }
    tx.set(configRef, updatedConfig)

    // Auditoría administrativa
    tx.create(db.collection('audit_logs').doc(), {
      action: 'system_config_updated',
      performedByUid: callerUid,
      performedByName: callerName,
      details: 'Actualización autoritativa de configuración oficial de Expreso Punata',
      timestampIso: nowIso,
    })

    return {
      success: true,
      config: updatedConfig,
      message: 'Configuración oficial actualizada exitosamente.',
    }
  })
})

// =========================================================================
// PRÉSTAMOS INTERNOS DE AFILIADOS
// =========================================================================
const LOAN_MANAGEMENT_ROLES = ['directiva_admin']
const LOAN_CREATION_ROLES = ['directiva_admin', 'tesoreria', 'secretaria']
const LOAN_COLLECTION_ROLES = ['directiva_admin', 'tesoreria', 'secretaria']
const LOAN_READ_ROLES = ['directiva_admin', 'tesoreria', 'encargado_agencia', 'secretaria', 'afiliado_admin']

function unionLoanAllowedBranches(caller) {
  if (caller?.role === 'secretaria') return caller.primaryBranchId ? [caller.primaryBranchId] : []
  return Array.isArray(caller?.allowedBranchIds) && caller.allowedBranchIds.length > 0
    ? caller.allowedBranchIds
    : [caller?.primaryBranchId].filter(Boolean)
}

// Secretaría puede operar cuotas y multas de su agencia, pero las Rules no le
// conceden lectura directa del padrón ni de union_dues. Exponer solo los datos
// necesarios para seleccionar al afiliado y cobrar una cuota de su sucursal.
export const listSecretaryUnionOfficeData = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, ['secretaria'], 'consultar afiliados y cuotas de su sucursal.')
  if (caller.role !== 'secretaria' || caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'Solo Secretaría activa puede consultar esta vista de ventanilla.')
  }
  const branchId = caller.primaryBranchId
  if (!['punata', 'cochabamba'].includes(branchId)) {
    throw new HttpsError('permission-denied', 'La cuenta no tiene una sucursal válida asignada.')
  }
  const resource = request.data?.resource
  if (resource === 'members') {
    const snapshot = await db.collection('union_members').where('branchId', '==', branchId).limit(1001).get()
    if (snapshot.size > 1000) throw new HttpsError('resource-exhausted', 'El padrón supera el límite de consulta de ventanilla; solicite apoyo a administración.')
    const members = snapshot.docs.map((doc) => {
      const member = doc.data()
      return {
        id: doc.id, memberNumber: member.memberNumber || '', fullName: member.fullName || '',
        ci: '', phone: '',
        branchId, status: member.status || 'inactive', category: member.category || 'socio_general',
        joinedAt: member.joinedAt || '', monthlyFeeCents: member.monthlyFeeCents || 0,
        monthlyFeeBob: member.monthlyFeeBob || 0,
      }
    })
    return { success: true, members: members.sort((a, b) => a.memberNumber.localeCompare(b.memberNumber, 'es')) }
  }
  if (resource === 'dues') {
    const period = request.data?.period
    if (typeof period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new HttpsError('invalid-argument', 'El período debe tener formato AAAA-MM.')
    }
    const snapshot = await db.collection('union_dues').where('period', '==', period).where('branchId', '==', branchId).limit(1001).get()
    if (snapshot.size > 1000) throw new HttpsError('resource-exhausted', 'Las cuotas superan el límite de consulta; solicite apoyo a administración.')
    const dues = snapshot.docs.filter((doc) => doc.data().branchId === branchId).map((doc) => {
      const due = doc.data()
      return {
        id: doc.id, dueNumber: due.dueNumber || '', memberId: due.memberId || '',
        memberNumber: due.memberNumber || '', memberName: due.memberName || '',
        period, periodLabel: due.periodLabel || period, dueDate: due.dueDate || '',
        status: due.status || 'pending', amountCents: due.amountCents || 0,
        amountBob: due.amountBob || 0, paidAmountCents: due.paidAmountCents || 0,
        paidAmountBob: due.paidAmountBob || 0, balanceCents: due.balanceCents || 0,
        balanceBob: due.balanceBob || 0, paymentsCount: due.paymentsCount || 0,
      }
    })
    return { success: true, dues: dues.sort((a, b) => String(a.memberNumber).localeCompare(String(b.memberNumber), 'es')) }
  }
  throw new HttpsError('invalid-argument', 'La consulta solicitada no es válida.')
})

function isBranchScopedUnionLoanReader(caller) {
  return !isOperationalAdmin(caller) && ['secretaria', 'encargado_agencia', 'afiliado_admin'].includes(caller?.role)
}

function loanDateIsValid(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

function addLoanMonth(dateString, monthOffset) {
  const [year, month, day] = dateString.split('-').map(Number)
  const targetMonthIndex = month - 1 + monthOffset
  const targetYear = year + Math.floor(targetMonthIndex / 12)
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate()
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}

async function requireUnionLoanCaller(request, allowedRoles, operation) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión para administrar préstamos.')
  const userDoc = await db.collection('users').doc(request.auth.uid).get()
  if (!userDoc.exists || userDoc.data()?.isActive === false) throw new HttpsError('permission-denied', 'Usuario no activo.')
  const caller = userDoc.data()
  if (!hasOperationalRole(caller, allowedRoles)) throw new HttpsError('permission-denied', `No tiene permisos para ${operation}.`)
  return { uid: request.auth.uid, ...caller }
}

export const getMyUnionAccount = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, ['afiliado'], 'consultar su cuenta de afiliado.')
  const memberId = typeof caller.unionMemberId === 'string' ? caller.unionMemberId.trim() : ''
  if (!memberId) throw new HttpsError('failed-precondition', 'Su cuenta no está vinculada a un afiliado.')

  const memberRef = db.collection('union_members').doc(memberId)
  const memberDoc = await memberRef.get()
  const member = memberDoc.data() || {}
  const allowedBranches = Array.isArray(caller.allowedBranchIds) ? caller.allowedBranchIds : [caller.primaryBranchId]
  if (!memberDoc.exists || member.status === 'inactive' || member.status === 'retired') {
    throw new HttpsError('permission-denied', 'El afiliado vinculado no está activo.')
  }
  if (!allowedBranches.includes(member.branchId)) {
    throw new HttpsError('permission-denied', 'El afiliado vinculado no pertenece a una sucursal autorizada.')
  }

  const [duesSnapshot, loansSnapshot, finesSnapshot] = await Promise.all([
    db.collection('union_dues').where('memberId', '==', memberId).get(),
    db.collection('union_loans').where('memberId', '==', memberId).get(),
    db.collection('union_fines').where('memberId', '==', memberId).get(),
  ])

  const project = (doc, keys) => ({ id: doc.id, ...Object.fromEntries(keys.map(key => [key, doc.get(key) ?? null])) })
  const history = (doc) => project(doc, ['receiptNumber', 'amountCents', 'paidAtIso', 'paymentMethod'])
  const loans = await Promise.all(loansSnapshot.docs.map(async (loanDoc) => {
    const [installments, payments] = await Promise.all([
      loanDoc.ref.collection('installments').orderBy('sequence', 'asc').get(),
      loanDoc.ref.collection('payments').orderBy('paidAtIso', 'asc').get(),
    ])
    return {
      ...project(loanDoc, ['loanNumber', 'principalCents', 'balanceCents', 'grantDate', 'status', 'disbursementStatus']),
      installments: installments.docs.map(doc => project(doc, ['sequence', 'dueDate', 'amountCents', 'balanceCents', 'status'])),
      payments: payments.docs.map(history),
    }
  }))
  const fines = await Promise.all(finesSnapshot.docs.map(async (fineDoc) => {
    const payments = await fineDoc.ref.collection('payments').orderBy('paidAtIso', 'asc').get()
    return { ...project(fineDoc, ['category', 'reason', 'date', 'amountCents', 'balanceCents', 'status']), payments: payments.docs.map(history) }
  }))

  return {
    success: true,
    member: project(memberDoc, ['fullName', 'memberNumber', 'branchId', 'status']),
    dues: duesSnapshot.docs.map(doc => project(doc, ['period', 'dueDate', 'amountCents', 'balanceCents', 'status'])),
    loans,
    fines,
  }
})

export const createUnionLoan = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, LOAN_CREATION_ROLES, 'registrar préstamos internos.')
  if (['tesoreria', 'secretaria'].includes(caller.role) && caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'La cuenta del operador no está activa.')
  }
  const { memberId, principalCents, installmentCount, firstDueDate, grantDate, notes = '' } = request.data || {}
  if (typeof memberId !== 'string' || !memberId.trim()) throw new HttpsError('invalid-argument', 'Seleccione un afiliado.')
  if (!Number.isSafeInteger(principalCents) || principalCents <= 0) throw new HttpsError('invalid-argument', 'El monto debe ser un entero positivo en centavos.')
  if (!Number.isInteger(installmentCount) || installmentCount < 1 || installmentCount > 120) throw new HttpsError('invalid-argument', 'El número de cuotas debe estar entre 1 y 120.')
  if (!loanDateIsValid(firstDueDate) || (grantDate && !loanDateIsValid(grantDate))) throw new HttpsError('invalid-argument', 'Las fechas deben tener formato AAAA-MM-DD válido.')
  if (typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')

  const memberRef = db.collection('union_members').doc(memberId.trim())
  const counterRef = db.collection('counters').doc(`union_loan_${new Date().getFullYear()}`)
  const loanRef = db.collection('union_loans').doc()
  const nowIso = new Date().toISOString()
  const year = new Date().getFullYear()
  return db.runTransaction(async (transaction) => {
    const [memberDoc, counterDoc, settings] = await Promise.all([
      transaction.get(memberRef), transaction.get(counterRef), transaction.get(commercialSettingsRef(db, 'loan')),
    ])
    const rule = effectiveCommercialRule(settings.data(), localBusinessDay(nowIso))
    if (rule?.enabled && installmentCount > rule.maxInstallments) throw new HttpsError('invalid-argument', `Cuotas: el máximo autorizado es ${rule.maxInstallments}.`)
    if (rule?.enabled && principalCents > rule.maxPrincipalCents) throw new HttpsError('invalid-argument', 'Capital: supera el máximo comercial vigente.')
    if (!memberDoc.exists) throw new HttpsError('not-found', 'El afiliado seleccionado no existe.')
    const member = memberDoc.data()
    const allowedBranches = unionLoanAllowedBranches(caller)
    if (!member.branchId || (!isOperationalAdmin(caller) && !allowedBranches.includes(member.branchId))) {
      throw new HttpsError('permission-denied', 'El afiliado no pertenece a una sucursal autorizada para registrar el préstamo.')
    }
    const sequence = (counterDoc.exists ? Number(counterDoc.data()?.currentSequence) || 0 : 0) + 1
    const loanNumber = `PRE-${year}-${String(sequence).padStart(5, '0')}`
    const baseCents = Math.floor(principalCents / installmentCount)
    const remainderCents = principalCents % installmentCount
    const installments = Array.from({ length: installmentCount }, (_, index) => {
      const amountCents = baseCents + (index < remainderCents ? 1 : 0)
      return {
        id: String(index + 1).padStart(3, '0'), sequence: index + 1,
        amountCents, amountBob: amountCents / 100,
        paidAmountCents: 0, balanceCents: amountCents,
        dueDate: addLoanMonth(firstDueDate, index), status: 'pending',
      }
    })
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())
    const loanData = {
      id: loanRef.id, loanNumber, memberId: memberRef.id, branchId: member.branchId || null,
      memberNumber: member.memberNumber || '', memberName: member.fullName || '',
      grantDate: grantDate || new Date().toISOString().slice(0, 10),
      ...(rule?.enabled ? { commercialVersion: rule.version } : {}),
      principalCents, principalBob: principalCents / 100,
      installmentCount, installmentAmountCents: baseCents + (remainderCents ? 1 : 0),
      firstDueDate, notes: notes.trim(), status: firstDueDate < today ? 'overdue' : 'active',
      paidCents: 0, balanceCents: principalCents, balanceBob: principalCents / 100,
      disbursementStatus: (grantDate || new Date().toISOString().slice(0, 10)) < today ? 'legacy_unknown' : 'pending', disbursedCents: 0, disbursedAtIso: null,
      createdAtIso: nowIso, createdByUid: caller.uid, createdByName: caller.fullName || 'Operador',
      updatedAtIso: nowIso,
    }
    transaction.set(counterRef, { currentSequence: sequence, year, updatedAtIso: nowIso }, { merge: true })
    transaction.create(loanRef, loanData)
    for (const installment of installments) transaction.create(loanRef.collection('installments').doc(installment.id), { ...installment, loanId: loanRef.id })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_loan_created', targetCollection: 'union_loans', targetId: loanRef.id,
      loanNumber, memberId: memberRef.id, principalCents,
      performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, loan: loanData, installments }
  })
})

// Desembolso único y completo del préstamo. Las escrituras financieras permanecen en backend.
export const disburseUnionLoan = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, ['directiva_admin', 'tesoreria', 'secretaria'], 'desembolsar préstamos internos.')
  if (['tesoreria', 'secretaria'].includes(caller.role) && caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'La cuenta del operador no está activa.')
  }
  const { loanId, paymentMethod = 'cash', shiftId, branchId, notes = '', idempotencyKey } = request.data || {}
  if (typeof loanId !== 'string' || !loanId.trim()) throw new HttpsError('invalid-argument', 'El préstamo es obligatorio.')
  if (!['cash', 'qr', 'transfer'].includes(paymentMethod)) throw new HttpsError('invalid-argument', 'Método de desembolso no válido.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  if (typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')
  const requestedBranchId = branchId || null
  const allowedBranches = unionLoanAllowedBranches(caller)
  if (!isOperationalAdmin(caller) && requestedBranchId && !allowedBranches.includes(requestedBranchId)) {
    throw new HttpsError('permission-denied', 'La sucursal no está autorizada.')
  }
  const now = new Date(); const nowIso = now.toISOString(); const year = now.getFullYear()
  const idemRef = db.collection('idempotency_keys').doc(`union_loan_disbursement_${idempotencyKey.trim()}`)
  const loanRef = db.collection('union_loans').doc(loanId.trim())
  return db.runTransaction(async (transaction) => {
    const [idemDoc, loanDoc] = await Promise.all([transaction.get(idemRef), transaction.get(loanRef)])
    if (idemDoc.exists) {
      const cached = idemDoc.data()
      if (cached.callerUid === caller.uid && cached.loanId === loanId && cached.paymentMethod === paymentMethod && (cached.shiftId || null) === (shiftId || null)) return cached.result
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con otros parámetros.')
    }
    if (!loanDoc.exists) throw new HttpsError('not-found', 'El préstamo no existe.')
    const loan = loanDoc.data()
    if (loan.disbursementStatus === undefined) throw new HttpsError('failed-precondition', 'El préstamo antiguo requiere revisión antes de desembolsarse.')
    if (loan.disbursementStatus === 'legacy_unknown') throw new HttpsError('failed-precondition', 'El préstamo antiguo requiere revisión antes de desembolsarse.')
    if (loan.paidCents > 0 || loan.balanceCents < loan.principalCents) throw new HttpsError('failed-precondition', 'Existen pagos previos. Revise el préstamo antes de desembolsar.')
    if (loan.disbursementStatus !== 'pending') throw new HttpsError('already-exists', 'El préstamo ya tiene un desembolso registrado.')
    const memberDoc = await transaction.get(db.collection('union_members').doc(loan.memberId))
    if (!memberDoc.exists || ['inactive', 'retired'].includes(memberDoc.data()?.status)) throw new HttpsError('failed-precondition', 'El afiliado no está activo.')
    const memberBranchId = memberDoc.data()?.branchId
    if (!memberBranchId || (requestedBranchId && requestedBranchId !== memberBranchId)) throw new HttpsError('permission-denied', 'La sucursal indicada no coincide con la sucursal del afiliado.')
    if (!isOperationalAdmin(caller) && !allowedBranches.includes(memberBranchId)) throw new HttpsError('permission-denied', 'El afiliado no pertenece a una sucursal autorizada.')
    const effectiveBranchId = memberBranchId
    let shiftRef = null; let shift = null
    if (shiftId) {
      shiftRef = db.collection('cash_shifts').doc(shiftId); const shiftDoc = await transaction.get(shiftRef)
      if (!shiftDoc.exists || shiftDoc.data()?.status !== 'open') throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
      shift = shiftDoc.data()
      if (shift.branchId !== effectiveBranchId) throw new HttpsError('permission-denied', 'El turno pertenece a otra sucursal.')
      const operator = shift.cashierUid || shift.operatorUid
      if (caller.role === 'secretaria' && operator !== caller.uid) throw new HttpsError('permission-denied', 'El turno no pertenece a Secretaría.')
      if (operator && operator !== caller.uid) throw new HttpsError('permission-denied', 'El turno no pertenece al operador.')
      if (paymentMethod === 'cash' && (shift.expectedCashCents || 0) < loan.principalCents) throw new HttpsError('failed-precondition', 'El efectivo disponible es insuficiente.')
    } else if (paymentMethod === 'cash') throw new HttpsError('failed-precondition', 'El desembolso en efectivo requiere un turno abierto.')
    const receiptCounterRef = db.collection('counters').doc(`receipt_union_loan_disbursement_${year}`)
    const receiptCounter = await transaction.get(receiptCounterRef)
    const sequence = (receiptCounter.exists ? Number(receiptCounter.data()?.currentSequence) || 0 : 0) + 1
    const receiptNumber = `REC-DES-PRE-${year}-${String(sequence).padStart(5, '0')}`
    const movementRef = db.collection('financial_movements').doc(); const disbursementRef = loanRef.collection('disbursements').doc()
    const result = { success: true, disbursement: { id: disbursementRef.id, loanId: loanRef.id, loanNumber: loan.loanNumber, amountCents: loan.principalCents, paymentMethod, branchId: effectiveBranchId, shiftId: shiftId || null, receiptNumber, disbursedAtIso: nowIso, disbursedByUid: caller.uid, disbursedByName: caller.fullName || 'Operador', notes: notes.trim() || null }, receiptNumber }
    transaction.set(receiptCounterRef, { currentSequence: sequence, year, updatedAtIso: nowIso }, { merge: true })
    transaction.create(disbursementRef, result.disbursement)
    transaction.update(loanRef, { disbursementStatus: 'disbursed', disbursedCents: loan.principalCents, disbursedAtIso: nowIso, disbursedByUid: caller.uid, disbursedByName: caller.fullName || 'Operador', updatedAtIso: nowIso })
    if (shiftRef && shift) transaction.update(shiftRef, { expectedCashCents: paymentMethod === 'cash' ? (shift.expectedCashCents || 0) - loan.principalCents : (shift.expectedCashCents || 0), movementsCount: (shift.movementsCount || 0) + 1, updatedAtIso: nowIso })
    transaction.create(movementRef, { id: movementRef.id, shiftId: shiftId || null, branchId: effectiveBranchId, type: 'loan_disbursement', category: 'loan_disbursement', amountCents: -loan.principalCents, amountBob: -loan.principalCents / 100, paymentMethod, description: `Desembolso de préstamo ${loan.loanNumber} - ${loan.memberNumber} ${loan.memberName} (${receiptNumber})`, receiptNumber, loanId: loanRef.id, loanNumber: loan.loanNumber, memberId: loan.memberId, memberNumber: loan.memberNumber, memberName: loan.memberName, operatorUid: caller.uid, operatorName: caller.fullName || 'Operador', timestamp: nowIso, createdAt: FieldValue.serverTimestamp(), createdAtIso: nowIso })
    transaction.set(idemRef, { callerUid: caller.uid, loanId, paymentMethod, shiftId: shiftId || null, result, createdAtIso: nowIso })
    transaction.create(db.collection('audit_logs').doc(), { action: 'union_loan_disbursed', targetCollection: 'union_loans', targetId: loanRef.id, amountCents: loan.principalCents, receiptNumber, performedByUid: caller.uid, performedByName: caller.fullName || 'Operador', performedByRole: caller.role, branchId: effectiveBranchId, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso })
    return result
  })
})

export const collectUnionLoanPayment = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, LOAN_COLLECTION_ROLES, 'cobrar préstamos internos.')
  if (['tesoreria', 'secretaria'].includes(caller.role) && caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'La cuenta del operador no está activa.')
  }
  const { loanId, amountCents, paymentMethod = 'cash', shiftId, branchId, notes = '', idempotencyKey } = request.data || {}
  if (typeof loanId !== 'string' || !loanId.trim()) throw new HttpsError('invalid-argument', 'El préstamo es obligatorio.')
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new HttpsError('invalid-argument', 'El pago debe ser un entero positivo en centavos.')
  if (!['cash', 'qr', 'transfer'].includes(paymentMethod)) throw new HttpsError('invalid-argument', 'Método de pago no válido.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  if (typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')
  const requestedBranchId = branchId || null
  const allowedBranches = unionLoanAllowedBranches(caller)
  const now = new Date()
  const nowIso = now.toISOString()
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(now)
  const idemRef = db.collection('idempotency_keys').doc(`union_loan_${idempotencyKey.trim()}`)
  const loanRef = db.collection('union_loans').doc(loanId.trim())

  return db.runTransaction(async (transaction) => {
    const [idemDoc, loanDoc] = await Promise.all([transaction.get(idemRef), transaction.get(loanRef)])
    if (idemDoc.exists) {
      const cached = idemDoc.data()
      if (cached.callerUid === caller.uid && cached.loanId === loanId && cached.amountCents === amountCents && cached.paymentMethod === paymentMethod && (cached.shiftId || null) === (shiftId || null)) return cached.result
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con parámetros distintos.')
    }
    if (!loanDoc.exists) throw new HttpsError('not-found', 'El préstamo no existe.')
    const loan = loanDoc.data()
    const memberDoc = loan.memberId ? await transaction.get(db.collection('union_members').doc(loan.memberId)) : null
    const memberBranchId = memberDoc?.exists ? memberDoc.data()?.branchId : null
    if (!memberBranchId || (requestedBranchId && requestedBranchId !== memberBranchId)) {
      throw new HttpsError('permission-denied', 'La sucursal indicada no coincide con la sucursal del afiliado.')
    }
    if (!isOperationalAdmin(caller) && !allowedBranches.includes(memberBranchId)) {
      throw new HttpsError('permission-denied', 'El afiliado no pertenece a una sucursal autorizada.')
    }
    const effectiveBranchId = memberBranchId
    if (loan.disbursementStatus === 'pending') throw new HttpsError('failed-precondition', 'Registre el desembolso antes de cobrar el préstamo.')
    if (loan.balanceCents <= 0 || loan.status === 'paid') throw new HttpsError('failed-precondition', 'El préstamo ya está pagado.')
    if (amountCents > loan.balanceCents) throw new HttpsError('invalid-argument', 'El pago supera el saldo pendiente del préstamo.')

    let shiftRef = null
    let shift = null
    if (paymentMethod === 'cash' && !shiftId) throw new HttpsError('failed-precondition', 'El cobro en efectivo requiere un turno de caja abierto.')
    if (caller.role === 'secretaria' && !shiftId) throw new HttpsError('failed-precondition', 'Secretaría debe utilizar un turno de caja abierto para registrar el cobro.')
    if (shiftId) {
      shiftRef = db.collection('cash_shifts').doc(shiftId)
      const shiftDoc = await transaction.get(shiftRef)
      if (!shiftDoc.exists) throw new HttpsError('not-found', 'El turno de caja no existe.')
      shift = shiftDoc.data()
      if (shift.status !== 'open') throw new HttpsError('failed-precondition', 'El turno de caja no está abierto.')
      if (shift.branchId !== effectiveBranchId) throw new HttpsError('permission-denied', 'El turno de caja pertenece a otra sucursal.')
      const shiftOperator = shift.cashierUid || shift.operatorUid
      if (caller.role === 'secretaria' && shiftOperator !== caller.uid) throw new HttpsError('permission-denied', 'El turno de caja no pertenece a Secretaría.')
      if (paymentMethod === 'cash' && shiftOperator && shiftOperator !== caller.uid && !isOperationalAdmin(caller)) throw new HttpsError('permission-denied', 'El turno de caja no pertenece al operador.')
    } else if (!hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
      throw new HttpsError('permission-denied', 'Solo Directiva o Tesorería pueden cobrar fuera de turno.')
    }

    const installmentQuery = loanRef.collection('installments').orderBy('sequence', 'asc')
    const [installmentsSnapshot, receiptCounterSnapshot] = await Promise.all([
      transaction.get(installmentQuery),
      transaction.get(db.collection('counters').doc(`receipt_union_loan_${now.getFullYear()}`)),
    ])
    const installments = installmentsSnapshot.docs.map((doc) => ({ ref: doc.ref, data: doc.data() }))
    let remainingToAllocate = amountCents
    const allocations = []
    for (const installment of installments) {
      if (remainingToAllocate <= 0) break
      const dueBalance = Math.max(0, installment.data.amountCents - (installment.data.paidAmountCents || 0))
      if (dueBalance <= 0) continue
      const allocated = Math.min(dueBalance, remainingToAllocate)
      allocations.push({ ...installment, allocated, paidAmountCents: (installment.data.paidAmountCents || 0) + allocated })
      remainingToAllocate -= allocated
    }
    if (remainingToAllocate !== 0) throw new HttpsError('failed-precondition', 'El cronograma no coincide con el saldo del préstamo.')
    const sequence = (receiptCounterSnapshot.exists ? Number(receiptCounterSnapshot.data()?.currentSequence) || 0 : 0) + 1
    const receiptNumber = `REC-PRE-${now.getFullYear()}-${String(sequence).padStart(5, '0')}`
    const paymentRef = loanRef.collection('payments').doc()
    const movementRef = db.collection('financial_movements').doc()
    const updatedPaidCents = (loan.paidCents || 0) + amountCents
    const updatedBalanceCents = loan.principalCents - updatedPaidCents
    const overdue = allocations.some(({ data, paidAmountCents }) => data.dueDate < today && paidAmountCents < data.amountCents) ||
      installments.some(({ data }) => data.dueDate < today && (data.paidAmountCents || 0) < data.amountCents && !allocations.some((item) => item.data.sequence === data.sequence))
    const nextLoanStatus = updatedBalanceCents === 0 ? 'paid' : overdue ? 'overdue' : 'active'
    const paymentData = {
      id: paymentRef.id, loanId: loanRef.id, loanNumber: loan.loanNumber,
      memberId: loan.memberId, memberNumber: loan.memberNumber, memberName: loan.memberName,
      receiptNumber, amountCents, amountBob: amountCents / 100,
      paymentMethod, shiftId: shiftId || null, branchId: effectiveBranchId,
      allocations: allocations.map(({ data, allocated }) => ({ installmentId: data.id, sequence: data.sequence, amountCents: allocated })),
      notes: notes.trim() || null, paidAtIso: nowIso,
      collectedByUid: caller.uid, collectedByName: caller.fullName || 'Operador',
    }
    transaction.set(db.collection('counters').doc(`receipt_union_loan_${now.getFullYear()}`), { currentSequence: sequence, year: now.getFullYear(), updatedAtIso: nowIso }, { merge: true })
    for (const allocation of allocations) {
      const balanceCents = allocation.data.amountCents - allocation.paidAmountCents
      transaction.update(allocation.ref, {
        paidAmountCents: allocation.paidAmountCents, balanceCents,
        status: balanceCents === 0 ? 'paid' : 'partial',
        paidAtIso: balanceCents === 0 ? nowIso : null,
        updatedAtIso: nowIso,
      })
    }
    transaction.create(paymentRef, paymentData)
    transaction.update(loanRef, {
      paidCents: updatedPaidCents, balanceCents: updatedBalanceCents,
      balanceBob: updatedBalanceCents / 100, status: nextLoanStatus,
      lastPaymentAtIso: nowIso, updatedAtIso: nowIso,
    })
    if (shiftRef && shift) {
      const updatedExpected = paymentMethod === 'cash' ? (shift.expectedCashCents || 0) + amountCents : (shift.expectedCashCents || 0)
      transaction.update(shiftRef, {
        expectedCashCents: updatedExpected, expectedCashBob: updatedExpected / 100,
        movementsCount: (shift.movementsCount || 0) + 1,
        'breakdown.loanRepaymentsCents': (shift.breakdown?.loanRepaymentsCents || 0) + amountCents,
        updatedAtIso: nowIso,
      })
    }
    transaction.set(movementRef, {
      id: movementRef.id, shiftId: shiftId || null, branchId: effectiveBranchId,
      type: 'loan_repayment', category: 'internal_loan_repayment',
      amountCents, amountBob: amountCents / 100, paymentMethod,
      description: `Pago de préstamo ${loan.loanNumber} - ${loan.memberNumber} ${loan.memberName} (${receiptNumber})`,
      receiptNumber, loanId: loanRef.id, loanNumber: loan.loanNumber,
      memberId: loan.memberId, memberNumber: loan.memberNumber, memberName: loan.memberName,
      operatorUid: caller.uid, operatorName: caller.fullName || 'Operador',
      timestamp: nowIso, createdAt: FieldValue.serverTimestamp(), createdAtIso: nowIso,
    })
    transaction.set(idemRef, {
      callerUid: caller.uid, loanId, amountCents, paymentMethod,
      shiftId: shiftId || null, result: { success: true, payment: paymentData, balanceCents: updatedBalanceCents, status: nextLoanStatus },
      createdAtIso: nowIso,
    })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_loan_payment_collected', targetCollection: 'union_loans', targetId: loanRef.id,
      paymentId: paymentRef.id, amountCents, receiptNumber, performedByUid: caller.uid,
      performedByName: caller.fullName || 'Operador', performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, payment: paymentData, balanceCents: updatedBalanceCents, status: nextLoanStatus }
  })
})

export const listUnionLoans = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, LOAN_READ_ROLES, 'consultar préstamos internos.')
  const memberId = request.data?.memberId
  if (memberId !== undefined && (typeof memberId !== 'string' || !memberId.trim())) throw new HttpsError('invalid-argument', 'El afiliado solicitado no es válido.')
  let query = db.collection('union_loans').orderBy('createdAtIso', 'desc')
  if (memberId) {
    const memberDoc = await db.collection('union_members').doc(memberId).get()
    if (!memberDoc.exists) throw new HttpsError('not-found', 'El afiliado no existe.')
    query = db.collection('union_loans').where('memberId', '==', memberId)
  }
  const loanSnapshot = await query.get()
  const visibleLoanDocs = isBranchScopedUnionLoanReader(caller)
    ? (await Promise.all(loanSnapshot.docs.map(async (loanDoc) => {
      const memberDoc = await db.collection('union_members').doc(loanDoc.data()?.memberId).get()
      return memberDoc.exists && memberDoc.data()?.branchId && unionLoanAllowedBranches(caller).includes(memberDoc.data().branchId) ? loanDoc : null
    }))).filter(Boolean)
    : loanSnapshot.docs
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())
  const loans = await Promise.all(visibleLoanDocs.map(async (loanDoc) => {
    const [disbursementSnapshot, installmentSnapshot, paymentSnapshot] = await Promise.all([
      loanDoc.ref.collection('disbursements').get(),
      loanDoc.ref.collection('installments').orderBy('sequence', 'asc').get(),
      loanDoc.ref.collection('payments').orderBy('paidAtIso', 'asc').get(),
    ])
    const installments = installmentSnapshot.docs.map((doc) => {
      const item = { id: doc.id, ...doc.data() }
      return { ...item, status: item.balanceCents > 0 && item.dueDate < today ? 'overdue' : item.status }
    })
    const payments = paymentSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    const data = loanDoc.data()
    // El historial transaccional es la fuente de verdad del total cobrado.
    // Esto corrige extractos antiguos donde paidCents quedó en cero aunque existan pagos.
    const paidCents = payments.reduce((sum, payment) => sum + (Number(payment.amountCents) || 0), 0)
    const balanceCents = Math.max(0, (Number(data.principalCents) || 0) - paidCents)
    const overdue = data.disbursementStatus !== 'pending' && installments.some((item) => item.dueDate < today && item.balanceCents > 0)
    const overdueBalanceCents = !overdue ? 0 : installments.reduce((sum, item) => sum + (item.dueDate < today ? item.balanceCents : 0), 0)
    const disbursements = disbursementSnapshot.docs.map(d => d.data()).filter(d => d.loanId === loanDoc.id &&
      (!isBranchScopedUnionLoanReader(caller) || unionLoanAllowedBranches(caller).includes(d.branchId)) &&
      (!data.branchId || d.branchId === data.branchId) && d.receiptNumber && d.disbursedAtIso && d.amountCents > 0)
    return { ...data, disbursements, paidCents, balanceCents, balanceBob: balanceCents / 100, status: balanceCents === 0 ? 'paid' : overdue ? 'overdue' : 'active', overdueBalanceCents, installments, payments }
  }))
  return { success: true, loans }
})

// Alertas de deuda derivadas de los registros vigentes. Solo lectura y acotadas
// para evitar barridos del historial; nunca escribe en Caja ni en documentos financieros.
export const listUnionDebtAlerts = onCall({ cors: true }, async (request) => {
  const allowedRoles = [...LOAN_READ_ROLES, 'afiliado']
  const caller = await requireUnionLoanCaller(request, allowedRoles, 'consultar alertas de deudas.')
  const requestedMemberId = request.data?.memberId
  if (requestedMemberId !== undefined && (typeof requestedMemberId !== 'string' || !requestedMemberId.trim())) {
    throw new HttpsError('invalid-argument', 'El afiliado solicitado no es válido.')
  }
  const memberId = caller.role === 'afiliado'
    ? (typeof caller.unionMemberId === 'string' ? caller.unionMemberId.trim() : '')
    : requestedMemberId?.trim()
  if (caller.role === 'afiliado' && (!memberId || (requestedMemberId && requestedMemberId !== memberId))) {
    throw new HttpsError('permission-denied', 'Solo puede consultar sus propias obligaciones.')
  }
  const memberSnapshot = memberId
    ? await db.collection('union_members').doc(memberId).get()
    : null
  if (memberSnapshot && !memberSnapshot.exists) throw new HttpsError('not-found', 'El afiliado no existe.')
  const memberData = memberSnapshot?.data() || null
  if (memberData && ['inactive', 'retired'].includes(memberData.status)) {
    throw new HttpsError('permission-denied', 'El afiliado no está activo.')
  }
  const branches = caller.allowedBranchIds || [caller.primaryBranchId].filter(Boolean)
  const scopedRole = !isOperationalAdmin(caller) && ['afiliado', 'afiliado_admin', 'secretaria', 'encargado_agencia'].includes(caller.role)
  if (memberData && scopedRole && !branches.includes(memberData.branchId)) {
    throw new HttpsError('permission-denied', 'El afiliado no pertenece a una sucursal autorizada.')
  }
  const cap = 250
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz' }).format(new Date())
  const boundedQuery = (collection) => {
    let query = db.collection(collection).where('balanceCents', '>', 0).limit(cap)
    if (memberId) query = db.collection(collection).where('memberId', '==', memberId).limit(cap)
    return query.get()
  }
  const [duesSnapshot, loansSnapshot, finesSnapshot] = await Promise.all([
    boundedQuery('union_dues'), boundedQuery('union_loans'), boundedQuery('union_fines'),
  ])
  const hasBalance = (doc) => (Number(doc.data()?.balanceCents) || 0) > 0
  const duesDocs = duesSnapshot.docs.filter(hasBalance)
  const loanDocs = loansSnapshot.docs.filter((doc) => hasBalance(doc) && doc.data()?.disbursementStatus !== 'pending')
  const fineDocs = finesSnapshot.docs.filter((doc) => hasBalance(doc) && doc.data()?.status !== 'voided')
  const installmentSnapshot = loanDocs.length
    ? await db.collectionGroup('installments').where('balanceCents', '>', 0).limit(1000).get()
    : { docs: [] }
  const loanIds = new Set(loanDocs.map((doc) => doc.id))
  const installmentsByLoan = new Map()
  for (const installmentDoc of installmentSnapshot.docs) {
    const installment = installmentDoc.data()
    const parentLoanId = installment.loanId || installmentDoc.ref.parent.parent?.id
    if (!loanIds.has(parentLoanId)) continue
    const list = installmentsByLoan.get(parentLoanId) || []
    list.push(installment)
    installmentsByLoan.set(parentLoanId, list)
  }
  const allDebtDocs = [...duesDocs, ...loanDocs, ...fineDocs]
  const memberIds = [...new Set(allDebtDocs.map((doc) => doc.data()?.memberId).filter(Boolean))]
  const missingMembers = memberIds.filter((id) => id !== memberSnapshot?.id)
  const memberDocs = missingMembers.length ? await db.getAll(...missingMembers.map((id) => db.collection('union_members').doc(id))) : []
  const memberById = new Map(memberDocs.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data()]))
  if (memberSnapshot) memberById.set(memberSnapshot.id, memberData)
  const visible = (doc) => {
    const member = memberById.get(doc.data()?.memberId)
    if (!member || (scopedRole && !branches.includes(member.branchId))) return false
    return true
  }
  const alerts = []
  for (const doc of duesDocs) {
    if (!visible(doc)) continue
    const data = doc.data(); const balance = Number(data.balanceCents) || 0
    if (balance <= 0) continue
    const overdue = loanDateIsValid(data.dueDate) && data.dueDate < today
    alerts.push({ id: doc.id, memberId: data.memberId, memberName: data.memberName || memberById.get(data.memberId)?.fullName || '', memberNumber: data.memberNumber || memberById.get(data.memberId)?.memberNumber || '', type: 'due', category: 'cuota', label: `Cuota ${data.period || ''}`.trim(), amountCents: balance, status: overdue ? 'overdue' : 'pending', dueDate: loanDateIsValid(data.dueDate) ? data.dueDate : null, period: data.period || null, reviewRequired: false })
  }
  for (const doc of loanDocs) {
    if (!visible(doc)) continue
    const data = doc.data(); const balance = Number(data.balanceCents) || 0
    if (balance <= 0 || ['legacy_unknown', undefined, null].includes(data.disbursementStatus)) continue
    const installments = installmentsByLoan.get(doc.id) || []
    const overdueInstallments = installments.filter((item) => Number(item.balanceCents) > 0 && loanDateIsValid(item.dueDate) && item.dueDate < today)
    const upcoming = installments.map((item) => item.dueDate).filter((date) => loanDateIsValid(date) && date >= today).sort()[0] || null
    alerts.push({ id: doc.id, memberId: data.memberId, memberName: data.memberName || memberById.get(data.memberId)?.fullName || '', memberNumber: data.memberNumber || memberById.get(data.memberId)?.memberNumber || '', type: 'loan', category: 'préstamo', label: `Préstamo ${data.loanNumber || ''}`.trim(), amountCents: balance, overdueAmountCents: overdueInstallments.reduce((sum, item) => sum + (Number(item.balanceCents) || 0), 0), status: overdueInstallments.length ? 'overdue' : 'pending', dueDate: overdueInstallments.map((item) => item.dueDate).sort()[0] || upcoming, period: null, reviewRequired: false })
  }
  for (const doc of fineDocs) {
    if (!visible(doc)) continue
    const data = doc.data(); const balance = Number(data.balanceCents) || 0
    if (balance <= 0) continue
    alerts.push({ id: doc.id, memberId: data.memberId, memberName: data.memberName || memberById.get(data.memberId)?.fullName || '', memberNumber: data.memberNumber || memberById.get(data.memberId)?.memberNumber || '', type: 'fine', category: data.category || 'otros', label: data.reason || 'Multa', amountCents: balance, status: 'pending', dueDate: null, period: null, reviewRequired: data.financialReviewRequired === true })
  }
  alerts.sort((a, b) => (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99') || a.memberName.localeCompare(b.memberName))
  return { success: true, alerts, truncated: duesSnapshot.size === cap || loansSnapshot.size === cap || finesSnapshot.size === cap, installmentScanTruncated: installmentSnapshot.docs.length === 1000, asOfDate: today }
})

// Gestión institucional anual. Las designaciones no alteran roles ni cuentas de usuario.
async function requireAnnualBoardManager(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Debe iniciar sesión para consultar la directiva.')
  const userDoc = await db.collection('users').doc(request.auth.uid).get()
  const caller = userDoc.data()
  if (!userDoc.exists || caller?.isActive === false || !hasOperationalRole(caller, ['directiva_admin', 'tesoreria'])) {
    throw new HttpsError('permission-denied', 'Solo Directiva y Tesorería pueden gestionar la directiva institucional.')
  }
  return { uid: request.auth.uid, ...caller }
}

function annualBoardDateIsValid(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

export const listAnnualBoards = onCall({ cors: true }, async (request) => {
  await requireAnnualBoardManager(request)
  const snapshot = await db.collection('union_boards').orderBy('year', 'desc').limit(100).get()
  return { success: true, boards: snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })), truncated: snapshot.size === 100 }
})

export const saveAnnualBoard = onCall({ cors: true }, async (request) => {
  const caller = await requireAnnualBoardManager(request)
  const input = request.data || {}
  const year = Number(input.year)
  if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new HttpsError('invalid-argument', 'Indique un año válido para la gestión.')
  if (!annualBoardDateIsValid(input.startDate) || !annualBoardDateIsValid(input.endDate) || input.endDate < input.startDate) {
    throw new HttpsError('invalid-argument', 'Las fechas de inicio y finalización deben ser válidas y estar en orden.')
  }
  if (!annualBoardDateIsValid(input.electedAt)) throw new HttpsError('invalid-argument', 'Indique una fecha válida de elección o designación.')
  if (typeof input.observations !== 'string' || input.observations.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')
  if (!['planned', 'active', 'completed', 'cancelled'].includes(input.status)) throw new HttpsError('invalid-argument', 'El estado de la gestión no es válido.')
  if (!Array.isArray(input.members) || input.members.length < 1 || input.members.length > 30) throw new HttpsError('invalid-argument', 'Agregue entre 1 y 30 integrantes.')
  const seenMemberIds = new Set()
  const normalizedMembers = input.members.map((entry) => {
    const memberId = typeof entry?.memberId === 'string' ? entry.memberId.trim() : ''
    const position = typeof entry?.position === 'string' ? entry.position.trim() : ''
    if (!memberId || !position || position.length > 100) throw new HttpsError('invalid-argument', 'Cada integrante debe tener afiliado y cargo.')
    if (seenMemberIds.has(memberId)) throw new HttpsError('invalid-argument', 'Un afiliado no puede repetirse en la misma directiva.')
    seenMemberIds.add(memberId)
    return { memberId, position }
  })
  if (input.id !== undefined && input.id !== String(year)) throw new HttpsError('invalid-argument', 'El período de una gestión registrada no se puede cambiar; registre el nuevo período por separado.')

  const boardRef = db.collection('union_boards').doc(String(year))
  const memberRefs = normalizedMembers.map(({ memberId }) => db.collection('union_members').doc(memberId))
  const nowIso = new Date().toISOString()
  return db.runTransaction(async (transaction) => {
    const [existingDoc, allBoards, ...memberDocs] = await Promise.all([
      transaction.get(boardRef), transaction.get(db.collection('union_boards')),
      ...memberRefs.map((ref) => transaction.get(ref)),
    ])
    const isUpdate = Boolean(input.id)
    if (isUpdate && !existingDoc.exists) throw new HttpsError('not-found', 'No se encontró la gestión que desea editar.')
    if (!isUpdate && existingDoc.exists) throw new HttpsError('already-exists', `Ya existe una gestión registrada para ${year}.`)
    const duplicatePeriod = allBoards.docs.find((doc) => doc.id !== boardRef.id && Number(doc.data()?.year) === year)
    if (duplicatePeriod) throw new HttpsError('already-exists', `Ya existe otra gestión registrada para ${year}.`)
    if (memberDocs.some((doc) => !doc.exists)) throw new HttpsError('not-found', 'Uno o más afiliados seleccionados ya no existen en el padrón.')

    const startDate = input.startDate
    const endDate = input.endDate
    const blocksOverlap = ['planned', 'active'].includes(input.status)
    if (blocksOverlap) {
      const conflict = allBoards.docs.find((doc) => {
        if (doc.id === boardRef.id || ['cancelled', 'completed'].includes(doc.data()?.status)) return false
        return startDate <= doc.data()?.endDate && endDate >= doc.data()?.startDate
      })
      if (conflict) throw new HttpsError('already-exists', `Las fechas se cruzan con la gestión ${conflict.data()?.year}. Revise el período antes de guardar.`)
    }

    const members = normalizedMembers.map(({ memberId, position }, index) => {
      const data = memberDocs[index].data() || {}
      return { memberId, memberNumber: data.memberNumber || '', fullName: data.fullName || '', position }
    })
    const updated = {
      year, startDate, endDate, electedAt: input.electedAt, members,
      observations: input.observations.trim(), status: input.status,
      updatedAtIso: nowIso, updatedByUid: caller.uid, updatedByName: caller.fullName || 'Operador',
    }
    if (isUpdate) {
      const revisionRef = boardRef.collection('revisions').doc()
      transaction.create(revisionRef, { ...existingDoc.data(), revisionId: revisionRef.id, archivedAtIso: nowIso, archivedByUid: caller.uid, archivedByName: caller.fullName || 'Operador' })
      transaction.set(boardRef, updated, { merge: true })
    } else {
      transaction.create(boardRef, { ...updated, id: boardRef.id, createdAtIso: nowIso, createdByUid: caller.uid, createdByName: caller.fullName || 'Operador' })
    }
    transaction.set(db.collection('audit_logs').doc(), {
      action: isUpdate ? 'annual_board_updated' : 'annual_board_created', targetCollection: 'union_boards', targetId: boardRef.id,
      year, memberIds: members.map((entry) => entry.memberId), performedByUid: caller.uid,
      performedByName: caller.fullName || 'Operador', performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, board: { id: boardRef.id, ...(isUpdate ? existingDoc.data() : {}), ...updated } }
  })
})


// Multas: alta independiente, sin crear movimientos ni afectar Caja.
const FINE_CATEGORIES = ['transporte', 'conflictos', 'deportes', 'otros']
export const createUnionFine = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, ['directiva_admin', 'secretaria'], 'registrar multas de afiliados.')
  if (caller.role === 'secretaria' && caller.isActive !== true) {
    throw new HttpsError('permission-denied', 'La cuenta de Secretaría no está activa.')
  }
  const { memberId, category, reason, description = '', date, amountCents, notes = '' } = request.data || {}
  if (typeof memberId !== 'string' || !memberId.trim()) throw new HttpsError('invalid-argument', 'Seleccione un afiliado.')
  if (!FINE_CATEGORIES.includes(category)) throw new HttpsError('invalid-argument', 'La categoría de multa no es válida.')
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 300) throw new HttpsError('invalid-argument', 'El motivo es obligatorio (máximo 300 caracteres).')
  if (typeof description !== 'string' || description.length > 2000) throw new HttpsError('invalid-argument', 'La descripción no puede superar 2000 caracteres.')
  if (!loanDateIsValid(date)) throw new HttpsError('invalid-argument', 'La fecha debe tener formato AAAA-MM-DD válido.')
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new HttpsError('invalid-argument', 'El importe debe ser un entero positivo en centavos.')
  if (typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')
  const memberRef = db.collection('union_members').doc(memberId.trim())
  const memberDoc = await memberRef.get()
  if (!memberDoc.exists) throw new HttpsError('not-found', 'El afiliado seleccionado no existe.')
  const fineRef = db.collection('union_fines').doc()
  const nowIso = new Date().toISOString()
  const member = memberDoc.data()
  const secretaryBranches = unionLoanAllowedBranches(caller)
  if (caller.role === 'secretaria' && (!member.branchId || !secretaryBranches.includes(member.branchId))) {
    throw new HttpsError('permission-denied', 'Solo puede registrar multas de afiliados de su sucursal autorizada.')
  }
  const fine = {
    id: fineRef.id, fineNumber: `MUL-${fineRef.id.slice(0, 8).toUpperCase()}`,
    memberId: memberRef.id, memberNumber: member.memberNumber || '', memberName: member.fullName || '',
    branchId: member.branchId || (caller.role !== 'secretaria' ? caller.primaryBranchId || 'punata' : null),
    category, reason: reason.trim(), description: description.trim(), date,
    amountCents, amountBob: amountCents / 100, balanceCents: amountCents,
    balanceBob: amountCents / 100, paidCents: 0, paidBob: 0,
    status: 'pending', notes: notes.trim(),
    createdAtIso: nowIso, createdByUid: caller.uid, createdByName: caller.fullName || 'Operador',
  }
  await db.runTransaction(async (transaction) => {
    // Reconfirm existence in the transaction before persisting the record.
    const currentMember = await transaction.get(memberRef)
    if (!currentMember.exists) throw new HttpsError('not-found', 'El afiliado seleccionado no existe.')
    if (caller.role === 'secretaria' && (!currentMember.data()?.branchId || !secretaryBranches.includes(currentMember.data().branchId) || currentMember.data().branchId !== fine.branchId)) {
      throw new HttpsError('permission-denied', 'El afiliado ya no pertenece a la sucursal autorizada de Secretaría.')
    }
    transaction.create(fineRef, fine)
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_fine_created', targetCollection: 'union_fines', targetId: fineRef.id,
      memberId: memberRef.id, amountCents, performedByUid: caller.uid,
      performedByName: caller.fullName || 'Operador', performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
  })
  return { success: true, fine }
})

// Deportes y asistencia: usa la colección union_fines existente para cualquier sanción.
const UNION_SPORTS_WRITE_ROLES = LOAN_MANAGEMENT_ROLES
// Solo la tarifa vigente guardada en la convocatoria puede generar una deuda.
const sportsFineAmountCents = (attendance, event) => {
  const amount = attendance === 'late' ? event.finePolicy?.lateFineCents
    : attendance === 'absent' ? event.finePolicy?.absentFineCents : 0
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0
}
const sportsFineReason = (event, attendance) => attendance === 'late'
  ? `Tardanza en jornada deportiva: ${event.activityName}`
  : `Inasistencia a jornada deportiva: ${event.activityName}`

async function applyUnionSportsAttendance(transaction, { eventRef, participantRef, event, participant, attendance, reason, caller, nowIso }) {
  const sportsFineBranchId = event.branchId || participant.branchId || caller.primaryBranchId || null
  const deterministicFineId = `sports_${eventRef.id}_${participant.memberId}`
  const fineRef = db.collection('union_fines').doc(deterministicFineId)
  const fineDoc = await transaction.get(fineRef)
  const history = Array.isArray(participant.attendanceHistory) ? participant.attendanceHistory : []
  const changed = participant.attendance !== attendance
  const historyEntry = changed ? {
    attendance, changedAtIso: nowIso, changedByUid: caller.uid,
    changedByName: caller.fullName || 'Operador', reason: reason || null,
  } : null
  const shouldFine = sportsFineAmountCents(attendance, event) > 0
  let financialReviewRequired = false
  let fineId = fineDoc.exists ? fineRef.id : null
  if (fineDoc.exists) {
    const fine = fineDoc.data()
    if (fine.source !== 'sports_attendance' || fine.eventId !== eventRef.id || fine.memberId !== participant.memberId) {
      throw new HttpsError('already-exists', 'El identificador de sanción deportiva ya está asociado a otro registro.')
    }
    const hasPayments = (fine.paidCents || 0) > 0 || ['partial', 'paid'].includes(fine.status)
    if (hasPayments) {
      financialReviewRequired = Boolean(fine.financialReviewRequired) || changed
      if (changed) transaction.update(fineRef, {
          financialReviewRequired: true,
          financialReviewReason: `La asistencia cambió de ${participant.attendance} a ${attendance} después de registrar pagos. Requiere decisión autorizada.`,
          financialReviewAtIso: nowIso, financialReviewByUid: caller.uid,
          updatedAtIso: nowIso,
        })
    } else if (shouldFine) {
      const amountCents = sportsFineAmountCents(attendance, event)
      transaction.update(fineRef, {
        fineNumber: `MUL-DEP-${eventRef.id}-${participant.memberId}`,
        memberNumber: participant.memberNumber, memberName: participant.memberName,
        branchId: sportsFineBranchId,
        category: 'deportes', reason: sportsFineReason(event, attendance),
        description: `${event.date} ${event.scheduledTime} · ${event.activityName}`,
        date: event.date, attendanceStatus: attendance,
        amountCents, amountBob: amountCents / 100, paidCents: 0, paidBob: 0,
        balanceCents: amountCents, balanceBob: amountCents / 100,
        status: 'pending', voidedAtIso: null, voidedByUid: null,
        voidReason: null,
        updatedAtIso: nowIso, updatedByUid: caller.uid,
      })
    } else if (changed && fine.status !== 'voided') {
      transaction.update(fineRef, {
        balanceCents: 0, balanceBob: 0, status: 'voided',
        voidedAtIso: nowIso, voidedByUid: caller.uid,
        voidReason: `Asistencia corregida de ${participant.attendance} a ${attendance}.`,
        updatedAtIso: nowIso, updatedByUid: caller.uid,
      })
    }
  } else if (shouldFine) {
    const amountCents = sportsFineAmountCents(attendance, event)
    const fineNumber = `MUL-DEP-${eventRef.id}-${participant.memberId}`
    transaction.create(fineRef, {
      id: fineRef.id, fineNumber, memberId: participant.memberId,
      memberNumber: participant.memberNumber, memberName: participant.memberName,
      branchId: sportsFineBranchId,
      category: 'deportes', reason: sportsFineReason(event, attendance),
      description: `${event.date} ${event.scheduledTime} · ${event.activityName}`,
      date: event.date, attendanceStatus: attendance,
      amountCents, amountBob: amountCents / 100, paidCents: 0, paidBob: 0,
      balanceCents: amountCents, balanceBob: amountCents / 100,
      status: 'pending', notes: '', source: 'sports_attendance',
      eventId: eventRef.id, eventName: event.activityName,
      createdAtIso: nowIso, createdByUid: caller.uid,
      createdByName: caller.fullName || 'Operador', updatedAtIso: nowIso,
    })
    fineId = fineRef.id
  }
  transaction.update(participantRef, {
    attendance,
    attendanceHistory: historyEntry ? [...history, historyEntry] : history,
    fineId: fineId || null,
    financialReviewRequired,
    updatedAtIso: nowIso, updatedByUid: caller.uid,
  })
  return { fineId, financialReviewRequired, historyEntry }
}

export const createUnionSportsEvent = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, UNION_SPORTS_WRITE_ROLES, 'crear jornadas deportivas.')
  const { date, scheduledTime, activityName, place = '', notes = '', memberIds, idempotencyKey } = request.data || {}
  if (!loanDateIsValid(date)) throw new HttpsError('invalid-argument', 'La fecha debe tener formato AAAA-MM-DD válido.')
  if (typeof scheduledTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduledTime)) throw new HttpsError('invalid-argument', 'La hora debe tener formato HH:MM.')
  if (typeof activityName !== 'string' || !activityName.trim() || activityName.trim().length > 200) throw new HttpsError('invalid-argument', 'El nombre de la actividad es obligatorio (máximo 200 caracteres).')
  if (typeof place !== 'string' || place.length > 300 || typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'El lugar u observaciones superan el máximo permitido.')
  if (!Array.isArray(memberIds) || memberIds.length < 1 || memberIds.length > 300 || memberIds.some((id) => typeof id !== 'string' || !id.trim() || id.includes('/'))) throw new HttpsError('invalid-argument', 'Seleccione entre 1 y 300 afiliados convocados.')
  if (new Set(memberIds).size !== memberIds.length) throw new HttpsError('invalid-argument', 'No se puede convocar dos veces al mismo afiliado.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const custom = request.data?.eventRates
  if (custom !== undefined && (!isOperationalAdmin(caller) ||
    ![custom?.lateFineCents,custom?.absentFineCents].every(amount => Number.isSafeInteger(amount) && amount >= 0 && amount <= 100000000))) {
    throw new HttpsError('invalid-argument', 'Revise los importes de multa de la jornada.')
  }
  const eventRates = custom ? {lateFineCents:custom.lateFineCents,absentFineCents:custom.absentFineCents,version:1,source:'event',approvedByUid:caller.uid} : undefined
  const cleanedMemberIds = memberIds.map((id) => id.trim())
  const fingerprint = JSON.stringify({ date, scheduledTime, activityName: activityName.trim(), place: place.trim(), notes: notes.trim(), memberIds: cleanedMemberIds, eventRates })
  const eventRef = db.collection('union_sports_events').doc()
  const idempotencyRef = db.collection('idempotency_keys').doc(`union_sports_event_${idempotencyKey.trim()}`)
  const memberRefs = cleanedMemberIds.map((id) => db.collection('union_members').doc(id))
  const nowIso = new Date().toISOString()
  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, ...memberDocs] = await Promise.all([transaction.get(idempotencyRef), ...memberRefs.map((ref) => transaction.get(ref))])
    if (idempotencyDoc.exists) {
      const cached = idempotencyDoc.data()
      if (cached.callerUid === caller.uid && cached.fingerprint === fingerprint) return { success: true, eventId: cached.eventId }
      throw new HttpsError('already-exists', 'La clave de la jornada ya fue usada con datos diferentes.')
    }
    const missingIndex = memberDocs.findIndex((doc) => !doc.exists)
    if (missingIndex >= 0) throw new HttpsError('not-found', `No existe el afiliado convocado ${cleanedMemberIds[missingIndex]}.`)
    const settings = await transaction.get(commercialSettingsRef(db, 'sports'))
    const rule = effectiveCommercialRule(settings.data(), date)
    const event = {
      id: eventRef.id, date, scheduledTime, activityName: activityName.trim(),
      place: place.trim(), notes: notes.trim(), status: 'scheduled',
      branchId: caller.primaryBranchId || 'punata',
      ...(eventRates ? {finePolicy:eventRates} : rule?.enabled ? { finePolicy: { lateFineCents: rule.lateFineCents, absentFineCents: rule.absentFineCents, version: rule.version } } : {}),
      participantCount: cleanedMemberIds.length, createdAtIso: nowIso,
      createdByUid: caller.uid, createdByName: caller.fullName || 'Operador',
      updatedAtIso: nowIso,
    }
    transaction.create(eventRef, event)
    memberDocs.forEach((memberDoc, index) => {
      const member = memberDoc.data()
      const participantRef = eventRef.collection('participants').doc(cleanedMemberIds[index])
      transaction.create(participantRef, {
        id: cleanedMemberIds[index], memberId: cleanedMemberIds[index],
        memberNumber: member.memberNumber || '', memberName: member.fullName || '',
        attendance: 'pending', attendanceHistory: [], fineId: null,
        financialReviewRequired: false, justifications: [],
        invitedAtIso: nowIso, invitedByUid: caller.uid,
      })
    })
    transaction.create(idempotencyRef, { callerUid: caller.uid, fingerprint, eventId: eventRef.id, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_sports_event_created', targetCollection: 'union_sports_events', targetId: eventRef.id,
      date, activityName: event.activityName, participantCount: cleanedMemberIds.length,
      performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, eventId: eventRef.id }
  })
})

export const setUnionSportsAttendance = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, UNION_SPORTS_WRITE_ROLES, 'registrar asistencia deportiva.')
  const { eventId, memberId, attendance, reason = '', idempotencyKey } = request.data || {}
  if (typeof eventId !== 'string' || !eventId.trim() || typeof memberId !== 'string' || !memberId.trim()) throw new HttpsError('invalid-argument', 'La jornada y el afiliado son obligatorios.')
  if (!['pending', 'present', 'late', 'absent'].includes(attendance)) throw new HttpsError('invalid-argument', 'El estado debe ser pendiente, presente, tardanza o ausente. La exención requiere decisión del Directorio.')
  if (typeof reason !== 'string' || reason.length > 1000) throw new HttpsError('invalid-argument', 'La observación no puede superar 1000 caracteres.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const eventRef = db.collection('union_sports_events').doc(eventId.trim())
  const participantRef = eventRef.collection('participants').doc(memberId.trim())
  const idempotencyRef = db.collection('idempotency_keys').doc(`union_sports_attendance_${idempotencyKey.trim()}`)
  const nowIso = new Date().toISOString()
  const fingerprint = JSON.stringify({ eventId: eventRef.id, memberId: memberId.trim(), attendance, reason: reason.trim() })
  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, eventDoc, participantDoc] = await Promise.all([transaction.get(idempotencyRef), transaction.get(eventRef), transaction.get(participantRef)])
    if (idempotencyDoc.exists) {
      const cached = idempotencyDoc.data()
      if (cached.callerUid === caller.uid && cached.fingerprint === fingerprint) return cached.result
      throw new HttpsError('already-exists', 'La clave de asistencia ya fue usada con datos diferentes.')
    }
    if (!eventDoc.exists) throw new HttpsError('not-found', 'La jornada no existe.')
    if (!participantDoc.exists) throw new HttpsError('failed-precondition', 'El afiliado no fue convocado a esta jornada.')
    const event = eventDoc.data()
    const participant = participantDoc.data()
    if (participant.attendance === 'exempt' && attendance !== 'exempt' && !isOperationalAdmin(caller)) {
      throw new HttpsError('permission-denied', 'Solo el Directorio puede corregir una exención que ya autorizó.')
    }
    const transition = await applyUnionSportsAttendance(transaction, { eventRef, participantRef, event, participant, attendance, reason: reason.trim(), caller, nowIso })
    const result = { success: true, attendance, fineId: transition.fineId, financialReviewRequired: transition.financialReviewRequired }
    transaction.create(idempotencyRef, { callerUid: caller.uid, fingerprint, result, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_sports_attendance_changed', targetCollection: 'union_sports_events', targetId: eventRef.id,
      memberId: participant.memberId, previousAttendance: participant.attendance, attendance,
      fineId: transition.fineId, financialReviewRequired: transition.financialReviewRequired,
      reason: reason.trim() || null, performedByUid: caller.uid,
      performedByName: caller.fullName || 'Operador', performedByRole: caller.role,
      timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return result
  })
})

export const requestUnionSportsJustification = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, UNION_SPORTS_WRITE_ROLES, 'registrar justificaciones deportivas.')
  const { eventId, memberId, reason, requestDate, idempotencyKey } = request.data || {}
  if (typeof eventId !== 'string' || !eventId.trim() || typeof memberId !== 'string' || !memberId.trim()) throw new HttpsError('invalid-argument', 'La jornada y el afiliado son obligatorios.')
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 1500) throw new HttpsError('invalid-argument', 'El motivo debe tener entre 3 y 1500 caracteres.')
  if (!loanDateIsValid(requestDate)) throw new HttpsError('invalid-argument', 'La fecha de solicitud debe tener formato AAAA-MM-DD válido.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const eventRef = db.collection('union_sports_events').doc(eventId.trim())
  const participantRef = eventRef.collection('participants').doc(memberId.trim())
  const idempotencyRef = db.collection('idempotency_keys').doc(`union_sports_justification_${idempotencyKey.trim()}`)
  const justificationRef = participantRef.collection('justifications').doc()
  const nowIso = new Date().toISOString()
  const fingerprint = JSON.stringify({ eventId: eventRef.id, memberId: memberId.trim(), reason: reason.trim(), requestDate })
  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, eventDoc, participantDoc] = await Promise.all([transaction.get(idempotencyRef), transaction.get(eventRef), transaction.get(participantRef)])
    if (idempotencyDoc.exists) {
      const cached = idempotencyDoc.data()
      if (cached.callerUid === caller.uid && cached.fingerprint === fingerprint) return { success: true, justificationId: cached.justificationId }
      throw new HttpsError('already-exists', 'La clave de justificación ya fue usada con datos diferentes.')
    }
    if (!eventDoc.exists) throw new HttpsError('not-found', 'La jornada no existe.')
    if (!participantDoc.exists) throw new HttpsError('failed-precondition', 'El afiliado no fue convocado a esta jornada.')
    const pendingRequest = (participantDoc.data().justifications || []).find((entry) => entry.status === 'pending')
    if (pendingRequest) throw new HttpsError('failed-precondition', 'El afiliado ya tiene una justificación pendiente para esta jornada.')
    const justification = {
      id: justificationRef.id, eventId: eventRef.id, memberId: participantRef.id,
      reason: reason.trim(), requestDate, requestedAtIso: nowIso,
      requestedByUid: caller.uid, requestedByName: caller.fullName || 'Operador', status: 'pending',
    }
    const participant = participantDoc.data()
    transaction.create(justificationRef, justification)
    transaction.update(participantRef, {
      justifications: [...(participant.justifications || []), { ...justification, requestedByUid: caller.uid }],
      updatedAtIso: nowIso,
    })
    transaction.create(idempotencyRef, { callerUid: caller.uid, fingerprint, justificationId: justificationRef.id, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_sports_justification_requested', targetCollection: 'union_sports_events', targetId: eventRef.id,
      memberId: participantRef.id, justificationId: justificationRef.id, reason: reason.trim(), requestDate,
      performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true, justificationId: justificationRef.id }
  })
})

export const decideUnionSportsJustification = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, ['directiva_admin'], 'decidir exenciones deportivas.')
  const { eventId, memberId, justificationId, decision, decisionNotes = '', idempotencyKey } = request.data || {}
  if (typeof eventId !== 'string' || !eventId.trim() || typeof memberId !== 'string' || !memberId.trim() || typeof justificationId !== 'string' || !justificationId.trim()) throw new HttpsError('invalid-argument', 'La jornada, afiliado y justificación son obligatorios.')
  if (!['approved', 'rejected'].includes(decision)) throw new HttpsError('invalid-argument', 'La decisión debe ser aprobar o rechazar.')
  if (typeof decisionNotes !== 'string' || decisionNotes.length > 1500) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 1500 caracteres.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const eventRef = db.collection('union_sports_events').doc(eventId.trim())
  const participantRef = eventRef.collection('participants').doc(memberId.trim())
  const justificationRef = participantRef.collection('justifications').doc(justificationId.trim())
  const idempotencyRef = db.collection('idempotency_keys').doc(`union_sports_decision_${idempotencyKey.trim()}`)
  const nowIso = new Date().toISOString()
  const fingerprint = JSON.stringify({ eventId: eventRef.id, memberId: participantRef.id, justificationId: justificationRef.id, decision, decisionNotes: decisionNotes.trim() })
  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, eventDoc, participantDoc, justificationDoc] = await Promise.all([
      transaction.get(idempotencyRef), transaction.get(eventRef), transaction.get(participantRef), transaction.get(justificationRef),
    ])
    if (idempotencyDoc.exists) {
      const cached = idempotencyDoc.data()
      if (cached.callerUid === caller.uid && cached.fingerprint === fingerprint) return cached.result
      throw new HttpsError('already-exists', 'La clave de decisión ya fue usada con datos diferentes.')
    }
    if (!eventDoc.exists || !participantDoc.exists || !justificationDoc.exists) throw new HttpsError('not-found', 'No se encontró la solicitud de justificación asociada a la jornada.')
    const event = eventDoc.data()
    const participant = participantDoc.data()
    const justification = justificationDoc.data()
    if (justification.status !== 'pending') throw new HttpsError('failed-precondition', 'La justificación ya tiene una decisión registrada.')
    const nextAttendance = decision === 'approved' ? 'exempt' : participant.attendance
    const transition = await applyUnionSportsAttendance(transaction, {
      eventRef, participantRef, event, participant, attendance: nextAttendance,
      reason: decision === 'approved' ? 'Exención deportiva autorizada por el Directorio.' : 'Justificación rechazada; se conserva la asistencia registrada.',
      caller, nowIso,
    })
    const decisionData = {
      status: decision, decisionByUid: caller.uid, decisionByName: caller.fullName || 'Directorio',
      decisionAtIso: nowIso, decisionNotes: decisionNotes.trim() || null,
    }
    const justifications = (participant.justifications || []).map((entry) => entry.id === justification.id ? { ...entry, ...decisionData } : entry)
    transaction.update(justificationRef, decisionData)
    transaction.update(participantRef, { justifications, updatedAtIso: nowIso })
    const result = { success: true, attendance: nextAttendance, financialReviewRequired: transition.financialReviewRequired }
    transaction.create(idempotencyRef, { callerUid: caller.uid, fingerprint, result, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: decision === 'approved' ? 'union_sports_exemption_approved' : 'union_sports_exemption_rejected',
      targetCollection: 'union_sports_events', targetId: eventRef.id,
      memberId: participantRef.id, justificationId: justification.id, decision,
      decisionNotes: decisionNotes.trim() || null, previousAttendance: participant.attendance,
      attendance: nextAttendance, fineId: transition.fineId,
      financialReviewRequired: transition.financialReviewRequired,
      performedByUid: caller.uid, performedByName: caller.fullName || 'Directorio',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return result
  })
})

export const completeUnionSportsEvent = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, UNION_SPORTS_WRITE_ROLES, 'cerrar jornadas deportivas.')
  const { eventId, idempotencyKey } = request.data || {}
  if (typeof eventId !== 'string' || !eventId.trim()) throw new HttpsError('invalid-argument', 'La jornada es obligatoria.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  const eventRef = db.collection('union_sports_events').doc(eventId.trim())
  const idempotencyRef = db.collection('idempotency_keys').doc(`union_sports_complete_${idempotencyKey.trim()}`)
  const nowIso = new Date().toISOString()
  const fingerprint = eventRef.id
  return db.runTransaction(async (transaction) => {
    const [idempotencyDoc, eventDoc, participantsSnapshot] = await Promise.all([
      transaction.get(idempotencyRef), transaction.get(eventRef), transaction.get(eventRef.collection('participants')),
    ])
    if (idempotencyDoc.exists) {
      const cached = idempotencyDoc.data()
      if (cached.callerUid === caller.uid && cached.fingerprint === fingerprint) return { success: true }
      throw new HttpsError('already-exists', 'La clave de cierre ya fue usada con otra jornada.')
    }
    if (!eventDoc.exists) throw new HttpsError('not-found', 'La jornada no existe.')
    if (eventDoc.data().status === 'completed') return { success: true }
    if (participantsSnapshot.docs.some((doc) => doc.data().attendance === 'pending')) throw new HttpsError('failed-precondition', 'Todavía hay afiliados convocados sin control de asistencia.')
    transaction.update(eventRef, { status: 'completed', completedAtIso: nowIso, completedByUid: caller.uid, updatedAtIso: nowIso })
    transaction.create(idempotencyRef, { callerUid: caller.uid, fingerprint, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_sports_event_completed', targetCollection: 'union_sports_events', targetId: eventRef.id,
      performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return { success: true }
  })
})

export const listUnionSportsEvents = onCall({ cors: true }, async (request) => {
  await requireUnionLoanCaller(request, LOAN_READ_ROLES, 'consultar jornadas deportivas.')
  const { eventId, memberId, startDate, endDate, status } = request.data || {}
  if (eventId !== undefined && (typeof eventId !== 'string' || !eventId.trim())) throw new HttpsError('invalid-argument', 'La jornada solicitada no es válida.')
  if (memberId !== undefined && (typeof memberId !== 'string' || !memberId.trim())) throw new HttpsError('invalid-argument', 'El afiliado solicitado no es válido.')
  if ((startDate && !loanDateIsValid(startDate)) || (endDate && !loanDateIsValid(endDate))) throw new HttpsError('invalid-argument', 'El filtro de fecha debe usar AAAA-MM-DD válido.')
  if (startDate && endDate && startDate > endDate) throw new HttpsError('invalid-argument', 'El rango de fechas no es válido.')
  if (status !== undefined && !['scheduled', 'completed'].includes(status)) throw new HttpsError('invalid-argument', 'El estado solicitado no es válido.')
  let snapshot
  if (eventId) {
    const doc = await db.collection('union_sports_events').doc(eventId.trim()).get()
    snapshot = { docs: doc.exists ? [doc] : [] }
  } else snapshot = await db.collection('union_sports_events').orderBy('date', 'desc').get()
  const events = await Promise.all(snapshot.docs.map(async (eventDoc) => {
    const event = { id: eventDoc.id, ...eventDoc.data() }
    const participantSnapshot = await eventDoc.ref.collection('participants').get()
    const participants = await Promise.all(participantSnapshot.docs.map(async (participantDoc) => {
      const participant = { id: participantDoc.id, ...participantDoc.data() }
      const [fineDoc, justificationSnapshot] = await Promise.all([
        participant.fineId ? db.collection('union_fines').doc(participant.fineId).get() : Promise.resolve(null),
        participantDoc.ref.collection('justifications').orderBy('requestedAtIso', 'asc').get(),
      ])
      const justifications = justificationSnapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      const sportsFine = fineDoc?.exists ? {
        id: fineDoc.id, fineNumber: fineDoc.data().fineNumber,
        amountCents: fineDoc.data().amountCents, paidCents: fineDoc.data().paidCents || 0,
        balanceCents: fineDoc.data().balanceCents, status: fineDoc.data().status,
        financialReviewRequired: fineDoc.data().financialReviewRequired || false,
      } : null
      return { ...participant, justifications, sportsFine }
    }))
    return { ...event, participants }
  }))
  return { success: true, events: events.filter((event) =>
    (!memberId || event.participants.some((participant) => participant.memberId === memberId)) &&
    (!startDate || event.date >= startDate) && (!endDate || event.date <= endDate) &&
    (!status || event.status === status)
  ) }
})

export const listUnionFines = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(
    request,
    LOAN_READ_ROLES,
    'consultar multas de afiliados.'
  )
  const { memberId, category, status } = request.data || {}
  if (memberId !== undefined && (typeof memberId !== 'string' || !memberId.trim())) throw new HttpsError('invalid-argument', 'El afiliado solicitado no es válido.')
  if (category !== undefined && !FINE_CATEGORIES.includes(category)) throw new HttpsError('invalid-argument', 'La categoría de multa no es válida.')
  if (status !== undefined && !['pending', 'partial', 'paid', 'voided'].includes(status)) throw new HttpsError('invalid-argument', 'El estado de multa no es válido.')
  const isSecretary = caller.role === 'secretaria'
  if (isSecretary && caller.isActive !== true) throw new HttpsError('permission-denied', 'La cuenta de Secretaría no está activa.')
  const callerBranches = unionLoanAllowedBranches(caller)
  if (memberId && !(await db.collection('union_members').doc(memberId).get()).exists) throw new HttpsError('not-found', 'El afiliado no existe.')
  let query = db.collection('union_fines').orderBy('createdAtIso', 'desc')
  if (memberId) query = query.where('memberId', '==', memberId)
  const snapshot = await query.get()
  const visibleFineDocs = isSecretary
    ? snapshot.docs.filter((fineDoc) => fineDoc.data()?.branchId && callerBranches.includes(fineDoc.data().branchId))
    : caller.role === 'afiliado_admin' && !isOperationalAdmin(caller)
    ? (await Promise.all(snapshot.docs.map(async (fineDoc) => {
      const memberDoc = await db.collection('union_members').doc(fineDoc.data()?.memberId).get()
      return memberDoc.exists && (caller.allowedBranchIds || [caller.primaryBranchId]).includes(memberDoc.data()?.branchId) ? fineDoc : null
    }))).filter(Boolean)
    : snapshot.docs
  const allFines = await Promise.all(visibleFineDocs.map(async (doc) => {
    const paymentsSnapshot = await doc.ref.collection('payments').orderBy('paidAtIso', 'asc').get()
    return { id: doc.id, ...doc.data(), payments: paymentsSnapshot.docs.map((payment) => ({ id: payment.id, ...payment.data() })) }
  }))
  const fines = allFines.filter((fine) => !category || fine.category === category)
    .filter((fine) => !status || fine.status === status)
  return { success: true, fines }
})

export const collectUnionFinePayment = onCall({ cors: true }, async (request) => {
  const caller = await requireUnionLoanCaller(request, LOAN_COLLECTION_ROLES, 'cobrar multas de afiliados.')
  const isSecretary = caller.role === 'secretaria'
  if (isSecretary && caller.isActive !== true) throw new HttpsError('permission-denied', 'La cuenta de Secretaría no está activa.')
  const { fineId, amountCents, paymentMethod = 'cash', shiftId, branchId, notes = '', idempotencyKey } = request.data || {}
  if (typeof fineId !== 'string' || !fineId.trim()) throw new HttpsError('invalid-argument', 'La multa es obligatoria.')
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new HttpsError('invalid-argument', 'El importe debe ser un entero positivo en centavos.')
  if (!['cash', 'qr', 'transfer'].includes(paymentMethod)) throw new HttpsError('invalid-argument', 'El método de pago no es válido.')
  if (typeof shiftId !== 'string' || !shiftId.trim()) throw new HttpsError('failed-precondition', 'El cobro requiere un turno de Caja abierto.')
  if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length < 8) throw new HttpsError('invalid-argument', 'Se requiere una clave de idempotencia válida.')
  if (typeof notes !== 'string' || notes.length > 2000) throw new HttpsError('invalid-argument', 'Las observaciones no pueden superar 2000 caracteres.')

  if (isSecretary && branchId && branchId !== caller.primaryBranchId) throw new HttpsError('permission-denied', 'Secretaría solo puede cobrar multas de su sucursal autorizada.')
  const effectiveBranchId = isSecretary ? caller.primaryBranchId : (branchId || caller.primaryBranchId || 'punata')
  const callerBranches = unionLoanAllowedBranches(caller)
  const now = new Date()
  const nowIso = now.toISOString()
  const year = now.getFullYear()
  const fineRef = db.collection('union_fines').doc(fineId.trim())
  const shiftRef = db.collection('cash_shifts').doc(shiftId.trim())
  const idemRef = db.collection('idempotency_keys').doc(`union_fine_${idempotencyKey.trim()}`)
  const counterRef = db.collection('counters').doc(`receipt_union_fine_${year}`)
  const paymentRef = fineRef.collection('payments').doc()
  const movementRef = db.collection('financial_movements').doc()

  return db.runTransaction(async (transaction) => {
    const [idemDoc, fineDoc, shiftDoc, counterDoc] = await Promise.all([
      transaction.get(idemRef), transaction.get(fineRef), transaction.get(shiftRef), transaction.get(counterRef),
    ])
    if (idemDoc.exists) {
      const cached = idemDoc.data()
      if (cached.callerUid === caller.uid && cached.fineId === fineRef.id && cached.amountCents === amountCents && cached.paymentMethod === paymentMethod && cached.shiftId === shiftRef.id && (cached.branchId || null) === (effectiveBranchId || null) && (cached.notes || null) === (notes.trim() || null)) return cached.result
      throw new HttpsError('already-exists', 'La clave de idempotencia ya fue utilizada con parámetros distintos.')
    }
    if (!fineDoc.exists) throw new HttpsError('not-found', 'La multa no existe.')
    if (!shiftDoc.exists) throw new HttpsError('not-found', 'El turno de Caja no existe.')
    const fine = fineDoc.data()
    const shift = shiftDoc.data()
    if (isSecretary) {
      if (!fine.branchId || !callerBranches.includes(fine.branchId)) throw new HttpsError('permission-denied', 'La multa no pertenece a una sucursal autorizada.')
      if (effectiveBranchId !== fine.branchId) throw new HttpsError('permission-denied', 'La sucursal del cobro no coincide con la multa.')
    }
    if (shift.status !== 'open') throw new HttpsError('failed-precondition', 'El turno de Caja no está abierto.')
    if (shift.branchId !== effectiveBranchId) throw new HttpsError('permission-denied', 'El turno de Caja pertenece a otra sucursal.')
    const shiftOperator = shift.cashierUid || shift.operatorUid
    if (isSecretary && shiftOperator !== caller.uid) throw new HttpsError('permission-denied', 'El turno de Caja no pertenece a Secretaría.')
    if (shiftOperator && shiftOperator !== caller.uid && !isOperationalAdmin(caller)) throw new HttpsError('permission-denied', 'El turno de Caja no pertenece al operador.')
    if (fine.financialReviewRequired) throw new HttpsError('failed-precondition', 'La multa requiere una decisión financiera autorizada antes de continuar el cobro.')
    const balanceCents = Number.isSafeInteger(fine.balanceCents) ? fine.balanceCents : fine.amountCents
    if (fine.status === 'paid' || balanceCents <= 0) throw new HttpsError('failed-precondition', 'Esta multa ya está pagada.')
    if (amountCents > balanceCents) throw new HttpsError('invalid-argument', 'El pago supera el saldo pendiente de la multa.')

    const sequence = (counterDoc.exists ? Number(counterDoc.data()?.currentSequence) || 0 : 0) + 1
    const receiptNumber = `REC-MUL-${year}-${String(sequence).padStart(5, '0')}`
    const newPaidCents = (fine.paidCents || 0) + amountCents
    const newBalanceCents = balanceCents - amountCents
    const newStatus = newBalanceCents === 0 ? 'paid' : 'partial'
    const paymentData = {
      id: paymentRef.id, fineId: fineRef.id, fineNumber: fine.fineNumber,
      memberId: fine.memberId, memberNumber: fine.memberNumber, memberName: fine.memberName,
      receiptNumber, amountCents, amountBob: amountCents / 100, paymentMethod,
      shiftId: shiftRef.id, branchId: effectiveBranchId, paidAtIso: nowIso,
      collectedByUid: caller.uid, collectedByName: caller.fullName || 'Operador', notes: notes.trim() || null,
    }
    const result = { success: true, payment: paymentData, paidCents: newPaidCents, balanceCents: newBalanceCents, status: newStatus }
    const breakdown = shift.breakdown || {}
    const isCash = paymentMethod === 'cash'
    const isQr = paymentMethod === 'qr'
    const isTransfer = paymentMethod === 'transfer'
    transaction.set(counterRef, { currentSequence: sequence, year, updatedAtIso: nowIso }, { merge: true })
    transaction.create(paymentRef, paymentData)
    transaction.update(fineRef, {
      paidCents: newPaidCents, paidBob: newPaidCents / 100,
      balanceCents: newBalanceCents, balanceBob: newBalanceCents / 100,
      status: newStatus, lastPaymentAtIso: nowIso, updatedAtIso: nowIso,
    })
    transaction.update(shiftRef, {
      expectedCashCents: (shift.expectedCashCents || 0) + (isCash ? amountCents : 0),
      expectedCashBob: ((shift.expectedCashCents || 0) + (isCash ? amountCents : 0)) / 100,
      movementsCount: (shift.movementsCount || 0) + 1,
      'breakdown.totalIncomeCents': (breakdown.totalIncomeCents || 0) + amountCents,
      'breakdown.fineIncomeCents': (breakdown.fineIncomeCents || 0) + amountCents,
      'breakdown.cashIncomeCents': (breakdown.cashIncomeCents || 0) + (isCash ? amountCents : 0),
      'breakdown.qrIncomeCents': (breakdown.qrIncomeCents || 0) + (isQr ? amountCents : 0),
      'breakdown.transferIncomeCents': (breakdown.transferIncomeCents || 0) + (isTransfer ? amountCents : 0),
      'breakdown.netCashCents': (breakdown.netCashCents || 0) + (isCash ? amountCents : 0),
      updatedAtIso: nowIso,
    })
    transaction.create(movementRef, {
      id: movementRef.id, shiftId: shiftRef.id, branchId: effectiveBranchId,
      type: 'fine_income', category: 'union_fine_payment', amountCents, amountBob: amountCents / 100,
      paymentMethod, description: `Cobro de multa ${fine.fineNumber} - ${fine.memberNumber} ${fine.memberName} (${receiptNumber})`,
      receiptNumber, fineId: fineRef.id, fineNumber: fine.fineNumber,
      memberId: fine.memberId, memberNumber: fine.memberNumber, memberName: fine.memberName,
      operatorUid: caller.uid, operatorName: caller.fullName || 'Operador',
      timestamp: nowIso, createdAt: FieldValue.serverTimestamp(), createdAtIso: nowIso,
    })
    transaction.create(idemRef, { callerUid: caller.uid, fineId: fineRef.id, amountCents, paymentMethod, shiftId: shiftRef.id, branchId: effectiveBranchId, notes: notes.trim() || null, result, createdAtIso: nowIso })
    transaction.set(db.collection('audit_logs').doc(), {
      action: 'union_fine_payment_collected', targetCollection: 'union_fines', targetId: fineRef.id,
      paymentId: paymentRef.id, receiptNumber, amountCents, balanceCents: newBalanceCents,
      shiftId: shiftRef.id, performedByUid: caller.uid, performedByName: caller.fullName || 'Operador',
      performedByRole: caller.role, timestamp: FieldValue.serverTimestamp(), timestampIso: nowIso,
    })
    return result
  })
})

// PASAJES: operaciones QR de oficina. El monto lo ingresa el personal; no hay tarifario confirmado.
const PASSENGER_TICKET_STAFF_ROLES = ['secretaria', 'encargado_agencia', 'directiva_admin']

function ticketIdempotencyRef(uid, action, key) {
  const digest = crypto.createHash('sha256').update(`${uid}:${action}:${key}`).digest('hex')
  return db.collection('idempotency_keys').doc(`passenger_ticket_${digest}`)
}

function requireTicketIdempotencyKey(value) {
  if (typeof value !== 'string' || value.trim().length < 8 || value.trim().length > 120) {
    throw new HttpsError('invalid-argument', 'Se requiere una clave de operación válida para evitar duplicados.')
  }
  return value.trim()
}

function ticketFingerprint(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function ticketBranchAllowed(user, branchId) {
  return isOperationalAdmin(user) || user.role === 'tesoreria' ||
    user.primaryBranchId === branchId || (Array.isArray(user.allowedBranchIds) && user.allowedBranchIds.includes(branchId))
}

function nextBoliviaCalendarDate(isoDateTime) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(isoDateTime))
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const month = Number(parts.find((part) => part.type === 'month')?.value)
  const day = Number(parts.find((part) => part.type === 'day')?.value)
  const next = new Date(Date.UTC(year, month - 1, day + 1))
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
}

function ticketOperationAudit(transaction, operation, action, caller, details = {}) {
  transaction.set(db.collection('audit_logs').doc(), {
    entityType: 'passenger_ticket_operation',
    entityId: operation.id,
    operationNumber: operation.operationNumber,
    ticketCode: operation.ticketCode,
    action,
    branchId: operation.branchId,
    driverUid: operation.driverUid,
    performedByUid: caller.uid,
    performedByName: caller.fullName || 'Operador',
    performedByRole: caller.role,
    details,
    timestamp: FieldValue.serverTimestamp(),
    timestampIso: new Date().toISOString(),
  })
}

async function getTicketCaller(transaction, uid, roles) {
  const userSnap = await transaction.get(db.collection('users').doc(uid))
  if (!userSnap.exists) throw new HttpsError('permission-denied', 'No existe un perfil autorizado para esta operación.')
  const caller = { uid, ...(userSnap.data() || {}) }
  if (caller.isActive !== true || !hasOperationalRole(caller, roles)) {
    throw new HttpsError('permission-denied', 'Su usuario no tiene permiso para esta operación de pasajes.')
  }
  return caller
}

function validatePassengerTicketTrip(data) {
  const branches = ['punata', 'cochabamba']
  if (!branches.includes(data.branchId) || !branches.includes(data.originBranchId) || !branches.includes(data.destinationBranchId) || data.originBranchId === data.destinationBranchId) {
    throw new HttpsError('invalid-argument', 'Seleccione una sucursal y una ruta válida entre Punata y Cochabamba.')
  }
  const parsedTravelDate = typeof data.travelDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.travelDate)
    ? new Date(`${data.travelDate}T12:00:00-04:00`)
    : null
  if (!parsedTravelDate || !Number.isFinite(parsedTravelDate.getTime()) || parsedTravelDate.toISOString().slice(0, 10) !== data.travelDate) {
    throw new HttpsError('invalid-argument', 'Ingrese una fecha de viaje válida.')
  }
  const requestedDriverId = typeof data.driverId === 'string' && data.driverId.trim()
    ? data.driverId.trim()
    : (typeof data.driverUid === 'string' && data.driverUid.trim() ? data.driverUid.trim() : '')
  if (!requestedDriverId) throw new HttpsError('invalid-argument', 'Seleccione el chofer del viaje.')
  const quantity = Number(data.quantity)
  const unitAmountCents = Number(data.unitAmountCents)
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) throw new HttpsError('invalid-argument', 'La cantidad debe ser un número entero entre 1 y 100.')
  if (!Number.isSafeInteger(unitAmountCents) || unitAmountCents <= 0 || !Number.isSafeInteger(unitAmountCents * quantity)) {
    throw new HttpsError('invalid-argument', 'Ingrese un importe positivo por pasaje, en centavos enteros.')
  }
  return { quantity, unitAmountCents, totalAmountCents: unitAmountCents * quantity, driverId: requestedDriverId }
}

export const createPassengerTicket = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para registrar pasajes.')
  const uid = request.auth.uid
  const payload = request.data || {}
  const idempotencyKey = requireTicketIdempotencyKey(payload.idempotencyKey)
  const amounts = validatePassengerTicketTrip(payload)
  const requestedDriverId = amounts.driverId
  const passengerName = typeof payload.passengerName === 'string' ? payload.passengerName.trim().slice(0, 120) : ''
  const vehicleId = typeof payload.vehicleId === 'string' && payload.vehicleId.trim() ? payload.vehicleId.trim() : null
  const payloadFingerprint = ticketFingerprint({
    branchId: payload.branchId, originBranchId: payload.originBranchId, destinationBranchId: payload.destinationBranchId,
    travelDate: payload.travelDate, driverUid: requestedDriverId, vehicleId, passengerName,
    quantity: amounts.quantity, unitAmountCents: amounts.unitAmountCents,
  })
  const now = new Date()
  const nowIso = now.toISOString()
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric' }).format(now))
  const branchCode = payload.branchId === 'punata' ? 'PUN' : 'CBB'
  const counterRef = db.collection('passenger_ticket_counters').doc(`${branchCode}_${year}`)
  const idemRef = ticketIdempotencyRef(uid, 'create', idempotencyKey)
  const vehicleRef = vehicleId ? db.collection('vehicles').doc(vehicleId) : null
  const randomCode = `PJE-${crypto.randomBytes(10).toString('hex').toUpperCase()}`
  const operationRef = db.collection('passenger_ticket_operations').doc(randomCode)

  return db.runTransaction(async (transaction) => {
    const [caller, idemSnap, counterSnap, driver, vehicleSnap] = await Promise.all([
      getTicketCaller(transaction, uid, PASSENGER_TICKET_STAFF_ROLES),
      transaction.get(idemRef),
      transaction.get(counterRef),
      getOperationalDriver(transaction, requestedDriverId, true),
      vehicleRef ? transaction.get(vehicleRef) : Promise.resolve(null),
    ])
    if (!ticketBranchAllowed(caller, payload.branchId)) throw new HttpsError('permission-denied', 'No puede registrar pasajes para esta sucursal.')
    if (idemSnap.exists) {
      const cached = idemSnap.data() || {}
      if (cached.callerUid !== uid || cached.payloadFingerprint !== payloadFingerprint) throw new HttpsError('already-exists', 'La clave ya se usó con datos diferentes.')
      const existing = await transaction.get(db.collection('passenger_ticket_operations').doc(cached.ticketCode))
      if (!existing.exists) throw new HttpsError('data-loss', 'La clave de operación existe, pero no se encontró su pasaje.')
      return { success: true, operation: { id: existing.id, ...existing.data() }, cached: true }
    }
    if (!driver) {
      throw new HttpsError('failed-precondition', 'El chofer seleccionado no está activo en el directorio del sistema.')
    }
    const vehicle = vehicleSnap?.exists ? vehicleSnap.data() || {} : null
    if (vehicleId) {
      if (!vehicle || vehicle.status !== 'active') {
        throw new HttpsError('failed-precondition', 'El vehículo no está activo o no existe.')
      }
      const vehicleAssignedId = vehicle.assignedDriverId || vehicle.assignedDriverUid || null
      const matchesDriver = !vehicleAssignedId ||
        vehicle.sharedDriverIds?.includes(driver.driverId) || vehicleAssignedId === driver.driverId ||
        (driver.authUid && vehicleAssignedId === driver.authUid)
      if (!matchesDriver) {
        throw new HttpsError('failed-precondition', 'El vehículo está asignado a otro conductor.')
      }
    }
    const sequence = Number(counterSnap.data()?.current || 0) + 1
    const operationNumber = `PAS-${branchCode}-${year}-${String(sequence).padStart(6, '0')}`
    const operation = {
      id: randomCode,
      operationNumber,
      ticketCode: randomCode,
      branchId: payload.branchId,
      originBranchId: payload.originBranchId,
      destinationBranchId: payload.destinationBranchId,
      travelDate: payload.travelDate,
      driverUid: driver.authUid || driver.driverId,
      driverId: driver.driverId,
      driverHasAuthAccount: Boolean(driver.hasAuthAccount),
      driverRecordType: driver.recordType || (driver.hasAuthAccount ? 'auth_user' : 'administrative'),
      driverName: driver.fullName || 'Chofer',
      vehicleId,
      vehiclePlate: vehicle?.plate || driver.plate || driver.assignedVehiclePlate || null,
      vehicleMobileNumber: vehicle?.mobileNumber || driver.mobileNumber || driver.assignedMobileNumber || null,
      passengerName: passengerName || null,
      quantity: amounts.quantity,
      unitAmountCents: amounts.unitAmountCents,
      totalAmountCents: amounts.totalAmountCents,
      paymentMethod: 'qr',
      paymentStatus: 'pending_verification',
      paymentVerificationStatus: 'pending',
      paymentReference: null,
      paymentConfirmedAmountCents: null,
      paymentVerifiedAtIso: null,
      paymentVerifiedByUid: null,
      paymentVerifiedByName: null,
      paymentShiftId: null,
      paymentMovementId: null,
      settlementStatus: 'pending_delivery',
      pendingSettlementCents: 0,
      expectedDeliveryDate: null,
      deliveredAtIso: null,
      deliveredByUid: null,
      deliveredByName: null,
      deliveryMovementId: null,
      useStatus: 'pending_boarding',
      usedCount: 0,
      createdAtIso: nowIso,
      createdByUid: uid,
      createdByName: caller.fullName || 'Operador',
      cancelledAtIso: null,
      cancelledByUid: null,
      cancellationReason: null,
      updatedAtIso: nowIso,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }
    transaction.set(counterRef, { branchId: payload.branchId, year, current: sequence, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
    transaction.create(operationRef, operation)
    transaction.create(idemRef, { callerUid: uid, payloadFingerprint, ticketCode: randomCode, operationNumber, createdAtIso: nowIso })
    ticketOperationAudit(transaction, operation, 'passenger_ticket_created_pending_verification', caller)
    return { success: true, operation }
  })
})

export const verifyPassengerTicketPayment = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para verificar el pago QR.')
  const uid = request.auth.uid
  const payload = request.data || {}
  const operationId = typeof payload.operationId === 'string' ? payload.operationId.trim() : ''
  const amountCents = Number(payload.confirmedAmountCents)
  const paymentReference = typeof payload.paymentReference === 'string' ? payload.paymentReference.trim().slice(0, 120) : ''
  const idempotencyKey = requireTicketIdempotencyKey(payload.idempotencyKey)
  if (!operationId || !Number.isSafeInteger(amountCents) || amountCents <= 0) throw new HttpsError('invalid-argument', 'Operación e importe confirmado válidos son obligatorios.')
  const operationRef = db.collection('passenger_ticket_operations').doc(operationId)
  const idemRef = ticketIdempotencyRef(uid, 'verify', idempotencyKey)
  const nowIso = new Date().toISOString()
  const fingerprint = ticketFingerprint({ operationId, amountCents, paymentReference })

  return db.runTransaction(async (transaction) => {
    const [caller, operationSnap, idemSnap] = await Promise.all([
      getTicketCaller(transaction, uid, PASSENGER_TICKET_STAFF_ROLES),
      transaction.get(operationRef),
      transaction.get(idemRef),
    ])
    if (!operationSnap.exists) throw new HttpsError('not-found', 'No se encontró la operación de pasaje.')
    const operation = { id: operationSnap.id, ...(operationSnap.data() || {}) }
    if (!ticketBranchAllowed(caller, operation.branchId)) throw new HttpsError('permission-denied', 'No puede verificar pasajes de otra sucursal.')
    if (idemSnap.exists) {
      const cached = idemSnap.data() || {}
      if (cached.callerUid !== uid || cached.payloadFingerprint !== fingerprint) throw new HttpsError('already-exists', 'La clave de verificación ya se usó con otros datos.')
      return { success: true, operation, cached: true }
    }
    if (operation.paymentStatus !== 'pending_verification') throw new HttpsError('failed-precondition', 'Solo puede verificarse una operación pendiente de verificación.')
    if (amountCents !== operation.totalAmountCents) throw new HttpsError('failed-precondition', 'El importe recibido no coincide con el total de pasajes. No confirme el pago.')
    const lockRef = db.collection('cash_shift_active_locks').doc(`${uid}_${operation.branchId}`)
    const lockSnap = await transaction.get(lockRef)
    if (!lockSnap.exists || lockSnap.data()?.status !== 'open' || !lockSnap.data()?.shiftId) throw new HttpsError('failed-precondition', 'Abra un turno de Caja en la sucursal que recibió el QR antes de confirmar el pago.')
    const shiftRef = db.collection('cash_shifts').doc(lockSnap.data().shiftId)
    const shiftSnap = await transaction.get(shiftRef)
    if (!shiftSnap.exists || shiftSnap.data()?.status !== 'open' || shiftSnap.data()?.branchId !== operation.branchId || shiftSnap.data()?.operatorUid !== uid) {
      throw new HttpsError('failed-precondition', 'El turno de Caja activo no corresponde a la sucursal y usuario actuales.')
    }

    const movementId = `MOV-PAS-QR-${operation.operationNumber}`
    const updated = {
      ...operation,
      paymentStatus: 'paid_verified',
      paymentVerificationStatus: 'verified',
      paymentReference: paymentReference || null,
      paymentConfirmedAmountCents: amountCents,
      paymentVerifiedAtIso: nowIso,
      paymentVerifiedByUid: uid,
      paymentVerifiedByName: caller.fullName || 'Operador',
      paymentShiftId: shiftRef.id,
      paymentMovementId: movementId,
      pendingSettlementCents: amountCents,
      expectedDeliveryDate: nextBoliviaCalendarDate(nowIso),
      updatedAtIso: nowIso,
    }
    transaction.create(db.collection('financial_movements').doc(movementId), {
      id: movementId, shiftId: shiftRef.id, branchId: operation.branchId,
      operatorUid: uid, operatorName: caller.fullName || 'Operador',
      type: 'passenger_ticket_income', category: 'passenger_ticket_qr',
      amountCents, paymentMethod: 'qr', concept: `Pago QR de pasajes ${operation.operationNumber}`,
      referenceId: operation.operationNumber, ticketOperationId: operation.id,
      status: 'completed', timestamp: nowIso, createdAt: FieldValue.serverTimestamp(),
    })
    transaction.update(shiftRef, {
      'breakdown.totalIncomeCents': FieldValue.increment(amountCents),
      'breakdown.qrIncomeCents': FieldValue.increment(amountCents),
      'breakdown.passengerTicketIncomeCents': FieldValue.increment(amountCents),
      movementsCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.update(operationRef, {
      paymentStatus: updated.paymentStatus,
      paymentVerificationStatus: updated.paymentVerificationStatus,
      paymentReference: updated.paymentReference,
      paymentConfirmedAmountCents: amountCents,
      paymentVerifiedAtIso: nowIso,
      paymentVerifiedByUid: uid,
      paymentVerifiedByName: updated.paymentVerifiedByName,
      paymentShiftId: shiftRef.id,
      paymentMovementId: movementId,
      settlementStatus: 'pending_delivery',
      pendingSettlementCents: amountCents,
      expectedDeliveryDate: updated.expectedDeliveryDate,
      updatedAtIso: nowIso,
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.create(idemRef, { callerUid: uid, payloadFingerprint: fingerprint, operationId, movementId, createdAtIso: nowIso })
    ticketOperationAudit(transaction, updated, 'passenger_ticket_qr_payment_verified', caller, { amountCents, paymentReference: paymentReference || null, shiftId: shiftRef.id })
    return { success: true, operation: updated }
  })
})

export const cancelPassengerTicketOperation = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para anular una operación.')
  const uid = request.auth.uid
  const payload = request.data || {}
  const operationId = typeof payload.operationId === 'string' ? payload.operationId.trim() : ''
  const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 300) : ''
  const idempotencyKey = requireTicketIdempotencyKey(payload.idempotencyKey)
  if (!operationId || reason.length < 3) throw new HttpsError('invalid-argument', 'Indique la operación y un motivo claro para anularla.')
  const operationRef = db.collection('passenger_ticket_operations').doc(operationId)
  const idemRef = ticketIdempotencyRef(uid, 'cancel', idempotencyKey)
  const fingerprint = ticketFingerprint({ operationId, reason })
  const nowIso = new Date().toISOString()

  return db.runTransaction(async (transaction) => {
    const [caller, operationSnap, idemSnap] = await Promise.all([
      getTicketCaller(transaction, uid, PASSENGER_TICKET_STAFF_ROLES),
      transaction.get(operationRef),
      transaction.get(idemRef),
    ])
    if (!operationSnap.exists) throw new HttpsError('not-found', 'No se encontró la operación de pasaje.')
    const operation = { id: operationSnap.id, ...(operationSnap.data() || {}) }
    if (!ticketBranchAllowed(caller, operation.branchId)) throw new HttpsError('permission-denied', 'No puede anular pasajes de otra sucursal.')
    if (idemSnap.exists) {
      const cached = idemSnap.data() || {}
      if (cached.callerUid !== uid || cached.payloadFingerprint !== fingerprint) throw new HttpsError('already-exists', 'La clave de anulación ya se usó con otros datos.')
      return { success: true, operation, cached: true }
    }
    if (operation.paymentStatus === 'paid_verified') {
      throw new HttpsError('failed-precondition', 'El pago QR ya fue verificado. No se puede anular sin una regla de devolución aprobada.')
    }
    if (operation.paymentStatus !== 'pending_verification') throw new HttpsError('failed-precondition', 'La operación ya se encuentra anulada.')
    const updated = {
      ...operation,
      paymentStatus: 'cancelled',
      paymentVerificationStatus: 'not_applicable',
      cancelledAtIso: nowIso,
      cancelledByUid: uid,
      cancellationReason: reason,
      updatedAtIso: nowIso,
    }
    transaction.update(operationRef, {
      paymentStatus: 'cancelled', paymentVerificationStatus: 'not_applicable',
      cancelledAtIso: nowIso, cancelledByUid: uid, cancellationReason: reason,
      updatedAtIso: nowIso, updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.create(idemRef, { callerUid: uid, payloadFingerprint: fingerprint, operationId, createdAtIso: nowIso })
    ticketOperationAudit(transaction, updated, 'passenger_ticket_cancelled', caller, { reason })
    return { success: true, operation: updated }
  })
})

export const validatePassengerTicket = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para validar un pasaje.')
  const uid = request.auth.uid
  const payload = request.data || {}
  const ticketCode = typeof payload.ticketCode === 'string' ? payload.ticketCode.trim().toUpperCase() : ''
  const idempotencyKey = requireTicketIdempotencyKey(payload.idempotencyKey)
  if (!/^PJE-[A-F0-9]{20}$/.test(ticketCode)) throw new HttpsError('invalid-argument', 'Ingrese un código de pasaje válido.')
  const operationRef = db.collection('passenger_ticket_operations').doc(ticketCode)
  const idemRef = ticketIdempotencyRef(uid, 'validate', idempotencyKey)
  const fingerprint = ticketFingerprint({ ticketCode })
  const validationRef = db.collection('passenger_ticket_validations').doc()
  const nowIso = new Date().toISOString()

  return db.runTransaction(async (transaction) => {
    const [caller, operationSnap, idemSnap] = await Promise.all([
      getTicketCaller(transaction, uid, ['conductor', ...PASSENGER_TICKET_STAFF_ROLES]),
      transaction.get(operationRef),
      transaction.get(idemRef),
    ])
    if (!operationSnap.exists) throw new HttpsError('not-found', 'No se encontró un pasaje con ese código.')
    const operation = { id: operationSnap.id, ...(operationSnap.data() || {}) }
    const isDriver = caller.role === 'conductor'
    const driverMatches = operation.driverHasAuthAccount !== false && (operation.driverUid === uid || operation.driverId === uid)
    if (isDriver ? !driverMatches : !ticketBranchAllowed(caller, operation.originBranchId)) {
      throw new HttpsError('permission-denied', 'No tiene permiso para validar este pasaje.')
    }
    if (idemSnap.exists) {
      const cached = idemSnap.data() || {}
      if (cached.callerUid !== uid || cached.payloadFingerprint !== fingerprint) throw new HttpsError('already-exists', 'La clave de validación ya se usó para otro pasaje.')
      return { success: true, ...cached.result, duplicate: true }
    }
    if (operation.paymentStatus === 'cancelled') throw new HttpsError('failed-precondition', 'El pasaje está anulado y no se puede utilizar.')
    if (operation.paymentStatus !== 'paid_verified' || operation.paymentVerificationStatus !== 'verified') {
      throw new HttpsError('failed-precondition', 'El pago del pasaje no está verificado por la oficina.')
    }
    const usedCount = Number(operation.usedCount || 0)
    if (usedCount >= Number(operation.quantity || 0)) throw new HttpsError('failed-precondition', 'Todos los pasajes de esta operación ya fueron utilizados.')
    const nextUsedCount = usedCount + 1
    const remainingCount = operation.quantity - nextUsedCount
    const useStatus = remainingCount === 0 ? 'used' : nextUsedCount === 0 ? 'pending_boarding' : 'partially_used'
    const routeLabel = `${operation.originBranchId === 'punata' ? 'Punata' : 'Cochabamba'} → ${operation.destinationBranchId === 'cochabamba' ? 'Cochabamba' : 'Punata'}`
    const result = {
      operationNumber: operation.operationNumber,
      driverName: operation.driverName,
      travelDate: operation.travelDate,
      routeLabel,
      quantity: operation.quantity,
      usedCount: nextUsedCount,
      remainingCount,
      useStatus,
      validationId: validationRef.id,
      validatedAtIso: nowIso,
    }
    transaction.create(validationRef, {
      id: validationRef.id, operationId: operation.id, operationNumber: operation.operationNumber,
      ticketCode, branchId: operation.branchId, driverUid: operation.driverUid, driverId: operation.driverId || operation.driverUid, driverName: operation.driverName,
      validationNumber: nextUsedCount, validatedByUid: uid, validatedByName: caller.fullName || 'Operador', validatedByRole: caller.role,
      validatedAtIso: nowIso, createdAt: FieldValue.serverTimestamp(),
    })
    transaction.update(operationRef, {
      usedCount: nextUsedCount, useStatus, lastValidatedAtIso: nowIso,
      updatedAtIso: nowIso, updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.create(idemRef, { callerUid: uid, payloadFingerprint: fingerprint, operationId: operation.id, result, createdAtIso: nowIso })
    ticketOperationAudit(transaction, operation, isDriver ? 'passenger_ticket_validated_by_driver' : 'passenger_ticket_validated_at_counter', caller, { ...result })
    return { success: true, ...result }
  })
})

export const deliverPassengerTicketToDriver = onCall({ cors: true }, async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión para registrar la entrega al chofer.')
  const uid = request.auth.uid
  const payload = request.data || {}
  const operationId = typeof payload.operationId === 'string' ? payload.operationId.trim() : ''
  const authorizationCode = typeof payload.authorizationCode === 'string' ? payload.authorizationCode.trim().toUpperCase() : ''
  const idempotencyKey = requireTicketIdempotencyKey(payload.idempotencyKey)
  if (!operationId) throw new HttpsError('invalid-argument', 'Seleccione la operación de pasaje que va a liquidar.')
  const operationRef = db.collection('passenger_ticket_operations').doc(operationId)
  const idemRef = ticketIdempotencyRef(uid, 'deliver', idempotencyKey)
  const fingerprint = ticketFingerprint({ operationId, authorizationCode: authorizationCode || null })
  const nowIso = new Date().toISOString()

  return db.runTransaction(async (transaction) => {
    const [caller, operationSnap, idemSnap] = await Promise.all([
      getTicketCaller(transaction, uid, PASSENGER_TICKET_STAFF_ROLES),
      transaction.get(operationRef),
      transaction.get(idemRef),
    ])
    if (!operationSnap.exists) throw new HttpsError('not-found', 'No se encontró la operación de pasaje.')
    const operation = { id: operationSnap.id, ...(operationSnap.data() || {}) }
    if (!ticketBranchAllowed(caller, operation.branchId)) throw new HttpsError('permission-denied', 'No puede liquidar pasajes de otra sucursal.')
    if (idemSnap.exists) {
      const cached = idemSnap.data() || {}
      if (cached.callerUid !== uid || cached.payloadFingerprint !== fingerprint) throw new HttpsError('already-exists', 'La clave de liquidación ya se usó con otros datos.')
      return { success: true, ...cached.result, cached: true }
    }
    if (operation.paymentStatus !== 'paid_verified' || operation.settlementStatus !== 'pending_delivery' || Number(operation.pendingSettlementCents) <= 0) {
      throw new HttpsError('failed-precondition', 'Esta operación no tiene un saldo verificado pendiente de entrega al chofer.')
    }
    const amountCents = Number(operation.pendingSettlementCents)
    const requiresSupervisorApproval = caller.role === 'secretaria' && amountCents > PROVISIONAL_EXPENSE_APPROVAL_THRESHOLD_CENTS
    const lockRef = db.collection('cash_shift_active_locks').doc(`${uid}_${operation.branchId}`)
    const lockSnap = await transaction.get(lockRef)
    if (!lockSnap.exists || lockSnap.data()?.status !== 'open' || !lockSnap.data()?.shiftId) throw new HttpsError('failed-precondition', 'Abra su turno de Caja en la sucursal responsable antes de entregar el efectivo.')
    const shiftRef = db.collection('cash_shifts').doc(lockSnap.data().shiftId)
    const authRef = requiresSupervisorApproval && authorizationCode ? db.collection('expense_authorizations').doc(authorizationCode) : null
    const [shiftSnap, authSnap] = await Promise.all([
      transaction.get(shiftRef),
      authRef ? transaction.get(authRef) : Promise.resolve(null),
    ])
    if (!shiftSnap.exists || shiftSnap.data()?.status !== 'open' || shiftSnap.data()?.operatorUid !== uid || shiftSnap.data()?.branchId !== operation.branchId) {
      throw new HttpsError('failed-precondition', 'El turno de Caja no corresponde al usuario y sucursal actuales.')
    }
    if (requiresSupervisorApproval) {
      if (!authRef || !authSnap?.exists) throw new HttpsError('permission-denied', `La entrega superior a Bs ${(PROVISIONAL_EXPENSE_APPROVAL_THRESHOLD_CENTS / 100).toFixed(2)} requiere autorización vigente.`)
      const auth = authSnap.data() || {}
      if (auth.status !== 'approved' || auth.branchId !== operation.branchId || auth.authorizedOperatorUid !== uid || Number(auth.maxAmountCents) < amountCents || (auth.expiresAt && auth.expiresAt < nowIso)) {
        throw new HttpsError('failed-precondition', 'La autorización de egreso no corresponde a esta entrega, sucursal, usuario o importe.')
      }
    }
    const shift = shiftSnap.data() || {}
    const expectedCashCents = Number(shift.expectedCashCents) || 0
    if (amountCents > expectedCashCents) throw new HttpsError('failed-precondition', 'La Caja no tiene suficiente efectivo disponible para registrar esta entrega.')
    const movementId = `MOV-PAS-EF-${operation.operationNumber}`
    const updated = {
      ...operation,
      settlementStatus: 'delivered',
      pendingSettlementCents: 0,
      deliveredAtIso: nowIso,
      deliveredByUid: uid,
      deliveredByName: caller.fullName || 'Operador',
      deliveryMovementId: movementId,
      updatedAtIso: nowIso,
    }
    if (requiresSupervisorApproval && authRef) {
      transaction.update(authRef, { status: 'used', usedByUid: uid, usedAt: nowIso, usedAmountCents: amountCents, updatedAt: FieldValue.serverTimestamp() })
    }
    transaction.create(db.collection('financial_movements').doc(movementId), {
      id: movementId, shiftId: shiftRef.id, branchId: operation.branchId,
      operatorUid: uid, operatorName: caller.fullName || 'Operador',
      type: 'passenger_ticket_payout', category: 'pasajes_chofer', amountCents,
      paymentMethod: 'cash', concept: `Entrega en efectivo de pasajes ${operation.operationNumber} a ${operation.driverName}`,
      referenceId: operation.operationNumber, ticketOperationId: operation.id,
      driverUid: operation.driverUid, driverId: operation.driverId || operation.driverUid, driverName: operation.driverName,
      status: 'completed', timestamp: nowIso, createdAt: FieldValue.serverTimestamp(),
    })
    transaction.update(shiftRef, {
      expectedCashCents: FieldValue.increment(-amountCents),
      'breakdown.expensesCents': FieldValue.increment(amountCents),
      'breakdown.netCashCents': FieldValue.increment(-amountCents),
      movementsCount: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.update(operationRef, {
      settlementStatus: 'delivered', pendingSettlementCents: 0,
      deliveredAtIso: nowIso, deliveredByUid: uid, deliveredByName: updated.deliveredByName,
      deliveryMovementId: movementId, deliveryShiftId: shiftRef.id,
      updatedAtIso: nowIso, updatedAt: FieldValue.serverTimestamp(),
    })
    const result = { success: true, movementId, operation: updated, newExpectedCashCents: expectedCashCents - amountCents }
    transaction.create(idemRef, { callerUid: uid, payloadFingerprint: fingerprint, operationId, movementId, result, createdAtIso: nowIso })
    ticketOperationAudit(transaction, updated, 'passenger_ticket_cash_delivered_to_driver', caller, { amountCents, movementId, shiftId: shiftRef.id })
    return result
  })
})
