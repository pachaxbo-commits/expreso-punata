import crypto from 'node:crypto'
import { HttpsError, onCall } from 'firebase-functions/v2/https'

export const OPERATIONAL_MAINTENANCE_PATH = 'system_locks/operational_maintenance'
export const OPERATIONAL_WRITE_LEASES = 'operational_write_leases'
export const OPERATIONAL_WRITE_CALLABLE_NAMES = Object.freeze([
  'createShipment', 'markShipmentNotificationRead', 'updateShipment', 'cancelShipment',
  'openCashShift', 'closeCashShift', 'createExpenseAuthorization', 'registerCashExpense', 'collectShipmentPayment',
  'createDispatchManifest', 'driverConfirmCustody', 'receiveDispatchManifest', 'confirmShipmentDeparture',
  'confirmShipmentReception', 'assignShipmentStorage', 'manageVehicle', 'listActiveDrivers', 'manageShelf',
  'deliverShipment', 'settleDriverCash', 'manageUnionMember', 'generateMonthlyDues', 'collectMemberDue',
  'manageWorker', 'registerWorkerPayment', 'registerGeneralExpense', 'manageFixedAsset',
  'managePhysicalInventoryDocument', 'accrueDriverCommission', 'settleDriverCommission', 'manageConsumable',
  'registerShipmentIncident', 'registerShipmentContact', 'createUnionLoan', 'disburseUnionLoan',
  'collectUnionLoanPayment', 'saveAnnualBoard', 'createUnionFine', 'createUnionSportsEvent',
  'setUnionSportsAttendance', 'requestUnionSportsJustification', 'decideUnionSportsJustification',
  'completeUnionSportsEvent', 'collectUnionFinePayment', 'createPassengerTicket',
  'verifyPassengerTicketPayment', 'cancelPassengerTicketOperation', 'validatePassengerTicket',
  'deliverPassengerTicketToDriver',
])
const LEASE_TTL_MS = 12 * 60 * 1000

function requireRecentAdmin(request, profile) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión como administrador institucional.')
  const authTime = request.auth.token?.auth_time
  const now = Date.now() / 1000
  if (!Number.isFinite(authTime) || now - authTime > 300 || authTime > now + 30) throw new HttpsError('failed-precondition', 'Vuelva a autenticarse para administrar el mantenimiento.')
  const affiliateAdmin = profile?.role === 'afiliado_admin'
    && ['punata', 'cochabamba'].every(branch => profile.allowedBranchIds?.includes(branch))
    && ['punata', 'cochabamba'].includes(profile.primaryBranchId)
  if (profile?.isActive !== true || !['directiva_admin'].includes(profile.role) && !affiliateAdmin) {
    throw new HttpsError('permission-denied', 'Solo un administrador institucional activo puede cambiar el mantenimiento global.')
  }
}

async function authorizedAdmin(db, request) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
  const profile = (await db.collection('users').doc(request.auth.uid).get()).data()
  requireRecentAdmin(request, profile)
  return profile
}

async function activeLeases(db) {
  const now = Date.now()
  const [active, expired] = await Promise.all([
    db.collection(OPERATIONAL_WRITE_LEASES).where('expiresAtMs', '>', now).limit(101).get(),
    db.collection(OPERATIONAL_WRITE_LEASES).where('expiresAtMs', '<=', now).limit(400).get(),
  ])
  if (!expired.empty) {
    const batch = db.batch()
    for (const item of expired.docs) batch.delete(item.ref)
    await batch.commit()
  }
  return active.docs.filter(doc => doc.data()?.expiresAtMs > now)
}

export function createOperationalMaintenanceFunctions(db) {
  const getOperationalMaintenanceStatus = onCall({ cors: true }, async request => {
    if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Inicie sesión.')
    const [status, leases] = await Promise.all([
      db.doc(OPERATIONAL_MAINTENANCE_PATH).get(), activeLeases(db),
    ])
    const data = status.data() || { state: 'inactive' }
    return { state: data.state || 'inactive', operationId: data.operationId || null, reason: data.reason || null,
      requestedAtIso: data.requestedAtIso || null, activatedAtIso: data.activatedAtIso || null,
      activeWriters: leases.length, resetStarted: data.resetStarted === true }
  })

  const beginOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    const { reason, confirmation } = request.data || {}
    if (typeof reason !== 'string' || reason.trim().length < 16 || reason.trim().length > 500
      || confirmation !== 'ACTIVAR MANTENIMIENTO') {
      throw new HttpsError('invalid-argument', 'Escriba un motivo de al menos 16 caracteres y confirme ACTIVAR MANTENIMIENTO.')
    }
    const operationId = crypto.randomUUID()
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const now = new Date().toISOString()
    const auditRef = db.collection('audit_logs').doc()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (current.exists && !['inactive', 'aborted', 'restored'].includes(current.data()?.state)) {
        throw new HttpsError('failed-precondition', `Existe mantenimiento ${current.data()?.state || 'activo'} (${current.data()?.operationId || 'sin ID'}).`)
      }
      tx.set(ref, { state: 'draining', operationId, reason: reason.trim(), requestedByUid: request.auth.uid,
        requestedByName: profile.fullName || profile.email || request.auth.uid, requestedAtIso: now,
        activatedAtIso: null, resetStarted: false, updatedAtIso: now })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_DRAINING', uid: request.auth.uid, operationId, reason: reason.trim(), createdAtIso: now })
    })
    const leases = await activeLeases(db)
    return { state: 'draining', operationId, activeWriters: leases.length, message: leases.length
      ? 'Las operaciones nuevas están bloqueadas. Espere a que terminen las operaciones que ya estaban en curso.'
      : 'Las operaciones nuevas están bloqueadas y no quedan escritores en curso; confirme la barrera.' }
  })

  const confirmOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    const { operationId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || confirmation !== `CONFIRMAR MANTENIMIENTO ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme el ID completo de la operación.')
    const leases = await activeLeases(db)
    if (leases.length) return { state: 'draining', operationId, activeWriters: leases.length }
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const auditRef = db.collection('audit_logs').doc()
    const activatedAtIso = new Date().toISOString()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (!current.exists || current.data()?.state !== 'draining' || current.data()?.operationId !== operationId) throw new HttpsError('aborted', 'El estado de mantenimiento cambió; vuelva a consultar antes de confirmar.')
      tx.update(ref, { state: 'active', activatedAtIso, updatedAtIso: activatedAtIso, activatedByUid: request.auth.uid,
        activatedByName: profile.fullName || profile.email || request.auth.uid })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_ACTIVATED', uid: request.auth.uid, operationId, createdAtIso: activatedAtIso })
    })
    return { state: 'active', operationId, activeWriters: 0, activatedAtIso }
  })

  const abortOperationalMaintenance = onCall({ cors: true }, async request => {
    const profile = await authorizedAdmin(db, request)
    const { operationId, confirmation } = request.data || {}
    if (typeof operationId !== 'string' || confirmation !== `ABORTAR MANTENIMIENTO ${operationId}`) throw new HttpsError('invalid-argument', 'Confirme el ID completo para cancelar el mantenimiento.')
    const leases = await activeLeases(db)
    if (leases.length) throw new HttpsError('failed-precondition', `No se puede cancelar mientras hay ${leases.length} operación(es) en curso.`)
    const ref = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const auditRef = db.collection('audit_logs').doc()
    const abortedAtIso = new Date().toISOString()
    await db.runTransaction(async tx => {
      const current = await tx.get(ref)
      if (!current.exists || !['draining', 'active'].includes(current.data()?.state) || current.data()?.operationId !== operationId || current.data()?.resetStarted === true) {
        throw new HttpsError('failed-precondition', 'La operación no puede cancelarse: cambió de ID, ya inició un restablecimiento o debe recuperarse antes.')
      }
      tx.update(ref, { state: 'aborted', abortedAtIso, abortedByUid: request.auth.uid,
        abortedByName: profile.fullName || profile.email || request.auth.uid, updatedAtIso: abortedAtIso })
      tx.create(auditRef, { action: 'OPERATIONAL_MAINTENANCE_ABORTED', uid: request.auth.uid, operationId, createdAtIso: abortedAtIso })
    })
    return { state: 'aborted', operationId }
  })

  return { getOperationalMaintenanceStatus, beginOperationalMaintenance, confirmOperationalMaintenance, abortOperationalMaintenance }
}

export function createOperationalWriteCallable(db, name, options, handler) {
  return onCall(options, async request => {
    const leaseRef = db.collection(OPERATIONAL_WRITE_LEASES).doc(crypto.randomUUID())
    const lockRef = db.doc(OPERATIONAL_MAINTENANCE_PATH)
    const startedAtIso = new Date().toISOString()
    const expiresAtMs = Date.now() + LEASE_TTL_MS
    await db.runTransaction(async tx => {
      const lock = await tx.get(lockRef)
      const state = lock.data()?.state || 'inactive'
      if (['draining', 'active', 'restore_required'].includes(state)) {
        throw new HttpsError('failed-precondition', `El sistema está en mantenimiento (${state}). No se inició ${name}; vuelva a intentarlo cuando se restablezca el servicio.`)
      }
      tx.create(leaseRef, { functionName: name, uid: request.auth?.uid || null, startedAtIso, expiresAtMs })
    })
    try {
      return await handler(request)
    } finally {
      await leaseRef.delete().catch(() => {})
    }
  })
}
